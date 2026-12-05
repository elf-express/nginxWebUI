package com.cym.service;

import java.io.IOException;
import java.io.InputStream;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;
import java.util.function.LongSupplier;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Init;
import org.noear.solon.annotation.Inject;

import com.cym.model.Basic;
import com.cym.sqlhelper.utils.SqlHelper;

import cn.hutool.core.util.StrUtil;

/**
 * 首頁全站 QPS 的採樣（E-485）。只在 qpsMonitorState 為 applied 時每 5 秒讀一次 stub_status，
 * 記憶體最多保留 180 筆。QPS 以最新樣本 S1 與 60–67.5 秒前最接近 60 秒的 S0 計算，兩者之間不得斷段。
 * 斷段條件：抓取失敗、token 不符、間隔超過 12.5 秒、任一計數器倒退、pid 檔內容改變、單調時鐘不前進。
 * 最新樣本距今超過 12.5 秒時視為斷段。
 * 抓取與讀 pid 檔在樣本鎖之外進行，讀取端只在存取樣本時與採樣端互斥；同一時間只有一個 tick 執行。
 */
@Component
public class DashboardQpsCollector {
	static final int MAX_SAMPLES = 180;
	static final long NANOS = 1_000_000_000L;
	/** 兩筆樣本之間的最大間隔：略過一輪（10 秒）再加 2.5 秒抖動仍視為連續 */
	static final long MAX_INTERVAL = 12 * NANOS + NANOS / 2;
	static final long WINDOW_MIN = 60 * NANOS;
	/** S0 的最大年齡：60 秒加一輪（5 秒）再加 2.5 秒抖動，略過 T−60 那筆時仍找得到 S0 */
	static final long WINDOW_MAX = 67 * NANOS + NANOS / 2;
	/** pid 檔最多讀的位元組數 */
	static final int PID_READ_LIMIT = 64;
	private static final Pattern PID_PATH = Pattern.compile("--pid-path=(\\S+)");

	/** gap 為 true 表示這筆與前一筆之間不連續 */
	record Sample(long mono, long wall, DashboardStatusClient.Counters counters, String error, boolean gap) {
	}

	/** reason 為 null 時 rate、windowSeconds、observedFrom、observedTo 皆有值 */
	public record Result(String reason, Double rate, Double windowSeconds, Long observedFrom, Long observedTo,
			List<Map<String, Object>> series) {
		static Result unavailable(String reason, List<Map<String, Object>> series) {
			return new Result(reason, null, null, null, null, series);
		}

		public boolean available() {
			return reason == null;
		}
	}

	@Inject
	SettingService settingService;
	@Inject
	SqlHelper sqlHelper;
	@Inject
	NginxService nginxService;

	LongSupplier monotonic = System::nanoTime;
	LongSupplier wallClock = System::currentTimeMillis;
	Supplier<QpsMonitorConf.Settings> settings = () -> new QpsMonitorConf.Settings(null, null);
	BiFunction<Integer, String, DashboardStatusClient.Probe> probe = DashboardStatusClient::fetch;
	/** nginx pid 檔內容；讀不到回 null，不視為斷段 */
	Supplier<String> pidContent = () -> null;

	/** 樣本；只在持有 this 的鎖時存取 */
	private final ArrayDeque<Sample> samples = new ArrayDeque<>();
	/** 同一時間只有一個 tick 執行；下列三個欄位只在持有這把鎖時存取 */
	private final ReentrantLock tickLock = new ReentrantLock();
	private String lastPid;
	/** 解析後的 pid 檔路徑；空字串表示找不到 */
	private String pidPath;
	/** 目前樣本所屬的端點；端點改變時清空樣本 */
	private QpsMonitorConf.Endpoint sampledEndpoint;

	@Init
	public void init() {
		settings = () -> QpsMonitorConf.read(settingService);
		pidContent = this::readPid;
	}

	/**
	 * 取樣一次。前一次 tick 還在執行時直接略過。抓取與讀 pid 檔不持有樣本鎖；
	 * 抓取後重讀設定，狀態不再是 applied 或端點改變時丟棄這次結果並清空樣本。
	 */
	public void tick() {
		if (!tickLock.tryLock()) {
			return;
		}
		try {
			QpsMonitorConf.Settings before = settings.get();
			if (!sampling(before)) {
				reset();
				return;
			}
			QpsMonitorConf.Endpoint endpoint = before.endpoint();
			if (!endpoint.equals(sampledEndpoint)) {
				reset();
				sampledEndpoint = endpoint;
			}
			long mono = monotonic.getAsLong();
			long wall = wallClock.getAsLong();
			DashboardStatusClient.Probe result = probe.apply(endpoint.port(), endpoint.token());
			QpsMonitorConf.Settings after = settings.get();
			if (!sampling(after) || !endpoint.equals(after.endpoint())) {
				reset();
				return;
			}
			if (result == null || !result.ok()) {
				Sample failed = new Sample(mono, wall, null, result == null ? DashboardStatusClient.FETCH_FAILED : result.error(), true);
				synchronized (this) {
					add(failed);
				}
				return;
			}
			String pid = pidContent.get();
			boolean pidChanged = pid != null && lastPid != null && !pid.equals(lastPid);
			if (pid != null) {
				lastPid = pid;
			}
			synchronized (this) {
				Sample prev = samples.peekLast();
				boolean gap = prev == null || prev.counters() == null || mono <= prev.mono() || mono - prev.mono() > MAX_INTERVAL
						|| regressed(prev.counters(), result.counters()) || pidChanged;
				add(new Sample(mono, wall, result.counters(), null, gap));
			}
		} finally {
			tickLock.unlock();
		}
	}

	private static boolean sampling(QpsMonitorConf.Settings settings) {
		return settings != null && QpsMonitorConf.APPLIED.equals(settings.state()) && settings.endpoint() != null;
	}

	/** 清空樣本與採樣端狀態。呼叫端須持有 tickLock */
	private void reset() {
		lastPid = null;
		pidPath = null;
		sampledEndpoint = null;
		synchronized (this) {
			samples.clear();
		}
	}

	public synchronized Result current() {
		List<Map<String, Object>> series = series();
		Sample last = samples.peekLast();
		if (last == null) {
			return Result.unavailable(QpsMonitorConf.WARMING_UP, series);
		}
		// 最新樣本超過 MAX_INTERVAL 沒有更新（tick 停止或卡住）時不回舊的 QPS
		if (monotonic.getAsLong() - last.mono() > MAX_INTERVAL) {
			return Result.unavailable(QpsMonitorConf.SAMPLE_GAP, series);
		}
		if (last.counters() == null) {
			return Result.unavailable(
					QpsMonitorConf.TOKEN_MISMATCH.equals(last.error()) ? QpsMonitorConf.TOKEN_MISMATCH : QpsMonitorConf.SAMPLE_GAP, series);
		}
		Iterator<Sample> it = samples.descendingIterator();
		Sample cur = it.next();
		Sample s0 = null;
		String reason = QpsMonitorConf.WARMING_UP;
		while (!cur.gap() && it.hasNext()) {
			Sample prev = it.next();
			long age = last.mono() - prev.mono();
			if (age >= WINDOW_MIN) {
				if (age <= WINDOW_MAX) {
					s0 = prev;
				} else {
					reason = QpsMonitorConf.SAMPLE_GAP;
				}
				break;
			}
			cur = prev;
		}
		if (s0 == null) {
			return Result.unavailable(reason, series);
		}
		double seconds = (last.mono() - s0.mono()) / (double) NANOS;
		double rate = (last.counters().requests() - s0.counters().requests()) / seconds;
		return new Result(null, round2(rate), round2(seconds), s0.wall(), last.wall(), series);
	}

	/** 每筆一個點；與前一筆連續時帶該 5 秒區間的 rate，斷段點不帶 rate。呼叫端須持有 this 的鎖 */
	private List<Map<String, Object>> series() {
		List<Map<String, Object>> out = new ArrayList<>(samples.size());
		Sample prev = null;
		for (Sample s : samples) {
			Map<String, Object> point = new LinkedHashMap<>();
			point.put("at", s.wall());
			if (!s.gap() && prev != null && prev.counters() != null && s.counters() != null) {
				double seconds = (s.mono() - prev.mono()) / (double) NANOS;
				point.put("rate", round2((s.counters().requests() - prev.counters().requests()) / seconds));
			}
			out.add(point);
			prev = s;
		}
		return out;
	}

	/** 加入一筆並保留最新 MAX_SAMPLES 筆。呼叫端須持有 this 的鎖 */
	private void add(Sample sample) {
		samples.addLast(sample);
		while (samples.size() > MAX_SAMPLES) {
			samples.removeFirst();
		}
	}

	private static boolean regressed(DashboardStatusClient.Counters before, DashboardStatusClient.Counters after) {
		return after.accepts() < before.accepts() || after.handled() < before.handled() || after.requests() < before.requests();
	}

	private static double round2(double value) {
		return BigDecimal.valueOf(value).setScale(2, RoundingMode.HALF_UP).doubleValue();
	}

	/** 讀 nginx pid 檔；路徑第一次讀時解析並快取，reset 後重新解析。只在 tick 內（持有 tickLock）呼叫 */
	String readPid() {
		if (pidPath == null) {
			pidPath = resolvePidPath();
		}
		if (pidPath.isEmpty()) {
			return null;
		}
		try {
			return readPidFile(Path.of(pidPath));
		} catch (RuntimeException e) {
			return null;
		}
	}

	/** 只讀 pid 檔前 PID_READ_LIMIT 個位元組並去掉前後空白；檔案不存在或讀取失敗回 null */
	static String readPidFile(Path file) {
		try (InputStream in = Files.newInputStream(file)) {
			return new String(in.readNBytes(PID_READ_LIMIT), StandardCharsets.US_ASCII).trim();
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	private String resolvePidPath() {
		String basic = null;
		try {
			for (Basic row : sqlHelper.findAll(Basic.class)) {
				if ("pid".equals(row.getName())) {
					basic = row.getValue();
					break;
				}
			}
		} catch (RuntimeException e) {
			basic = null;
		}
		String configureArgs = null;
		if (StrUtil.isBlank(basic)) {
			try {
				configureArgs = nginxService.getNginxConfigureArgs();
			} catch (RuntimeException e) {
				configureArgs = null;
			}
		}
		String path = pidPath(basic, configureArgs);
		return path == null ? "" : path;
	}

	/** 基本參數 pid 優先，其次 nginx -V 的 --pid-path；只接受絕對路徑 */
	static String pidPath(String basicValue, String nginxV) {
		if (StrUtil.isNotBlank(basicValue)) {
			String value = StrUtil.removeSuffix(basicValue.trim(), ";").trim();
			return value.startsWith("/") ? value : null;
		}
		if (nginxV != null) {
			Matcher m = PID_PATH.matcher(nginxV);
			if (m.find()) {
				String value = m.group(1);
				return value.startsWith("/") ? value : null;
			}
		}
		return null;
	}
}
