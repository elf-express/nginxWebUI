package com.cym.service;

import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.LongConsumer;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Init;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.DiskInfo;
import com.cym.ext.DiskSummary;
import com.cym.ext.MonitorInfo;
import com.cym.ext.NetworkInfo;
import com.cym.utils.SystemTool;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.thread.ThreadUtil;
import cn.hutool.core.util.NumberUtil;
import cn.hutool.system.oshi.OshiUtil;
import oshi.hardware.NetworkIF;
import oshi.software.os.OSFileStore;
import oshi.util.FormatUtil;
import oshi.util.GlobalConfig;

/**
 * 获取系统信息的业务逻辑实现类.
 * 
 * @author amg * @version 1.0 Creation date: 2008-3-11 - 上午10:06:06
 */
@Component
public class MonitorService {
	Logger logger = LoggerFactory.getLogger(this.getClass());

	/** 網速兩次取樣的最短間隔；不到這個間隔回上次的結果（E-739）。 */
	static final long NET_MIN_INTERVAL_MS = 1000;

	private static final String[] VIRTUAL_PREFIXES = { "veth", "docker", "br-", "virbr" };

	/** 不計入整體用量的檔案系統類型；fuse 開頭的另外判斷（E-835）。 */
	private static final Set<String> EXCLUDED_FS_TYPES = Set.of("overlay", "tmpfs", "devtmpfs", "squashfs", "proc", "sysfs",
			"nfs", "nfs4", "cifs", "smbfs");

	/** CPU 與記憶體的讀取來源，測試可替換（E-739）。 */
	public interface SystemProbe {
		double cpuFree();

		int physicalCores();

		int logicalCores();

		long memTotal();

		long memAvailable();
	}

	/** 一個網路介面在某一刻的累計位元組（E-739）。 */
	public record NetCounter(String name, boolean loopback, long bytesSent, long bytesRecv) {
	}

	/** 一個掛載點的檔案系統，容量單位是位元組（E-835）。 */
	public record FileStore(String mount, String type, String volume, long total, long usable) {
	}

	SystemProbe probe = new OshiProbe();
	Supplier<List<NetCounter>> netCounters = MonitorService::readNetCounters;
	Supplier<List<FileStore>> fileStores = MonitorService::readFileStores;
	LongSupplier clock = System::currentTimeMillis;
	LongConsumer sleeper = ThreadUtil::sleep;

	private Map<String, NetCounter> lastNetSample;
	private long lastNetAt;
	private NetworkInfo lastNetResult;

	@Init
	public void afterInjection() {
		if (SystemTool.isWindows()) {
			// oshi适配windows cpu占用率
			GlobalConfig.set(GlobalConfig.OSHI_OS_WINDOWS_CPU_UTILITY, true);
		}
	}

	/** 讀取失敗時把例外往上丟，由 controller 回 commonStr.errorInfo（E-739）。 */
	public MonitorInfo getMonitorInfoOshi() {
		MonitorInfo infoBean = new MonitorInfo();
		infoBean.setCpuCount(probe.physicalCores());
		infoBean.setThreadCount(probe.logicalCores());

		long total = probe.memTotal();
		long used = total - probe.memAvailable();
		infoBean.setUsedMemory(FormatUtil.formatBytes(used));
		infoBean.setTotalMemorySize(FormatUtil.formatBytes(total));

		infoBean.setCpuRatio(cpuRatio(probe.cpuFree()));
		infoBean.setMemRatio(memRatio(used, total));
		return infoBean;
	}

	/** CPU 使用率：100 減閒置百分比，兩位小數加 %，小於 1 補 0。 */
	static String cpuRatio(double free) {
		return NumberUtil.decimalFormat("0.00", 100d - free) + "%";
	}

	/** 記憶體使用率：已用 ÷ 總量，兩位小數加 %，總量 0 為 0.00%。 */
	static String memRatio(long used, long total) {
		double ratio = total == 0 ? 0d : (double) used / (double) total;
		return NumberUtil.decimalFormat("0.00%", ratio);
	}

	public List<DiskInfo> getDiskInfo() {
		List<DiskInfo> list = new ArrayList<>();

		try {
			for (OSFileStore fs : OshiUtil.getOs().getFileSystem().getFileStores()) {
				DiskInfo diskInfo = new DiskInfo();

				diskInfo.setPath(fs.getMount());
				diskInfo.setUseSpace(FormatUtil.formatBytes(fs.getTotalSpace() - fs.getUsableSpace()));
				diskInfo.setTotalSpace(FormatUtil.formatBytes(fs.getTotalSpace()));
				diskInfo.setPercentValue(percentValue(fs.getTotalSpace() - fs.getUsableSpace(), fs.getTotalSpace()));
				if (fs.getTotalSpace() != 0) {
					diskInfo.setPercent(NumberUtil.decimalFormat("#.##%", NumberUtil.div(fs.getTotalSpace() - fs.getUsableSpace(), fs.getTotalSpace())));
				} else {
					diskInfo.setPercent(NumberUtil.decimalFormat("#.##%", 0));
				}

				list.add(diskInfo);
			}
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
		}

		return list;
	}

	/**
	 * 硬碟整體用量：排除網路與虛擬檔案系統，同一個裝置只算一次；全被排除時用掛載點 / 那筆，算不出來回 null（E-835）。
	 */
	public DiskSummary getDiskSummary() {
		List<FileStore> all;
		try {
			all = fileStores.get();
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			return null;
		}

		List<FileStore> counted = new ArrayList<>();
		Set<String> seen = new HashSet<>();
		for (FileStore store : all) {
			if (!excludedType(store.type()) && seen.add(volumeKey(store))) {
				counted.add(store);
			}
		}
		if (counted.isEmpty()) {
			all.stream().filter(store -> "/".equals(store.mount())).findFirst().ifPresent(counted::add);
		}

		long total = 0;
		long used = 0;
		for (FileStore store : counted) {
			total += store.total();
			used += store.total() - store.usable();
		}
		if (total == 0) {
			return null;
		}

		DiskSummary summary = new DiskSummary();
		summary.setUsed(FormatUtil.formatBytes(used));
		summary.setTotal(FormatUtil.formatBytes(total));
		summary.setPercent(percentValue(used, total));
		return summary;
	}

	private static boolean excludedType(String type) {
		String name = type == null ? "" : type.toLowerCase(Locale.ROOT);
		return name.startsWith("fuse") || EXCLUDED_FS_TYPES.contains(name);
	}

	/** 去重用的識別：volume，空的就用掛載點。 */
	private static String volumeKey(FileStore store) {
		return store.volume() == null || store.volume().isBlank() ? store.mount() : store.volume();
	}

	/** 只列本機的檔案系統。 */
	private static List<FileStore> readFileStores() {
		List<FileStore> list = new ArrayList<>();
		for (OSFileStore fs : OshiUtil.getOs().getFileSystem().getFileStores(true)) {
			list.add(new FileStore(fs.getMount(), fs.getType(), fs.getVolume(), fs.getTotalSpace(), fs.getUsableSpace()));
		}
		return list;
	}

	/** 已用佔總量的百分比（0–100，取 2 位），總量 0 為 0（E-739）。 */
	public static double percentValue(long used, long total) {
		if (total <= 0) {
			return 0d;
		}
		return NumberUtil.round(Math.max(0d, Math.min(100d, used * 100d / total)), 2).doubleValue();
	}

	/**
	 * 網速（kB/s）：第一次取樣後等 1 秒再取一次；之後距上次不到 1 秒回上次的結果，否則與上次比（E-739）。
	 */
	public synchronized NetworkInfo getNetworkInfo() {
		if (lastNetSample == null) {
			Map<String, NetCounter> before = sampleNet();
			long start = clock.getAsLong();
			sleeper.accept(NET_MIN_INTERVAL_MS);
			return recordNet(before, start);
		}
		long now = clock.getAsLong();
		if (now - lastNetAt < NET_MIN_INTERVAL_MS) {
			return copyOf(lastNetResult);
		}
		return recordNet(lastNetSample, lastNetAt);
	}

	private NetworkInfo recordNet(Map<String, NetCounter> before, long start) {
		Map<String, NetCounter> after = sampleNet();
		long end = clock.getAsLong();
		double seconds = (end - start) / 1000d;
		long sent = 0;
		long recv = 0;
		for (Map.Entry<String, NetCounter> entry : after.entrySet()) {
			NetCounter old = before.get(entry.getKey());
			if (old == null) {
				continue;
			}
			sent += Math.max(0, entry.getValue().bytesSent() - old.bytesSent());
			recv += Math.max(0, entry.getValue().bytesRecv() - old.bytesRecv());
		}
		NetworkInfo info = new NetworkInfo();
		info.setSend(kbPerSecond(sent, seconds));
		info.setReceive(kbPerSecond(recv, seconds));
		info.setTime(DateUtil.format(new Date(end), "HH:mm:ss"));

		lastNetSample = after;
		lastNetAt = end;
		lastNetResult = info;
		return copyOf(info);
	}

	private static double kbPerSecond(long bytes, double seconds) {
		if (seconds <= 0) {
			return 0d;
		}
		return NumberUtil.round(bytes / seconds / 1024d, 2).doubleValue();
	}

	private static NetworkInfo copyOf(NetworkInfo info) {
		NetworkInfo copy = new NetworkInfo();
		copy.setSend(info.getSend());
		copy.setReceive(info.getReceive());
		copy.setTime(info.getTime());
		return copy;
	}

	private Map<String, NetCounter> sampleNet() {
		Map<String, NetCounter> map = new HashMap<>();
		for (NetCounter counter : netCounters.get()) {
			if (counted(counter)) {
				map.put(counter.name(), counter);
			}
		}
		return map;
	}

	/** 計入網速的介面：不是 loopback，名稱不以 veth、docker、br-、virbr 開頭。 */
	static boolean counted(NetCounter c) {
		if (c.loopback()) {
			return false;
		}
		String name = c.name() == null ? "" : c.name();
		for (String prefix : VIRTUAL_PREFIXES) {
			if (name.startsWith(prefix)) {
				return false;
			}
		}
		return true;
	}

	private static List<NetCounter> readNetCounters() {
		List<NetCounter> list = new ArrayList<>();
		for (NetworkIF net : OshiUtil.getHardware().getNetworkIFs(true)) {
			list.add(new NetCounter(net.getName(), isLoopback(net), net.getBytesSent(), net.getBytesRecv()));
		}
		return list;
	}

	private static boolean isLoopback(NetworkIF net) {
		try {
			java.net.NetworkInterface nif = net.queryNetworkInterface();
			if (nif != null) {
				return nif.isLoopback();
			}
		} catch (Exception e) {
			// 取不到時看名稱
		}
		return "lo".equals(net.getName());
	}

	/** 預設的讀取來源：hutool 包的 oshi。 */
	static class OshiProbe implements SystemProbe {
		@Override
		public double cpuFree() {
			return OshiUtil.getCpuInfo().getFree();
		}

		@Override
		public int physicalCores() {
			return OshiUtil.getProcessor().getPhysicalProcessorCount();
		}

		@Override
		public int logicalCores() {
			return OshiUtil.getProcessor().getLogicalProcessorCount();
		}

		@Override
		public long memTotal() {
			return OshiUtil.getMemory().getTotal();
		}

		@Override
		public long memAvailable() {
			return OshiUtil.getMemory().getAvailable();
		}
	}
}
