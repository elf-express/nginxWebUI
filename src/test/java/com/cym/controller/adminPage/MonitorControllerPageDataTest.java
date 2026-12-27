package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import com.cym.ext.DiskInfo;
import com.cym.ext.DiskSummary;
import com.cym.service.MonitorService;

/** E-739 Task 2：監控讀取端點 pageData 的形狀。 */
class MonitorControllerPageDataTest {
	final MonitorController controller = new MonitorController();
	final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
	List<DiskInfo> disks = List.of();
	DiskSummary diskSummary;

	MonitorControllerPageDataTest() {
		controller.settingService = settings;
		controller.monitorService = new MonitorService() {
			@Override public List<DiskInfo> getDiskInfo() { return disks; }
			@Override public DiskSummary getDiskSummary() { return diskSummary; }
		};
	}

	static DiskInfo disk(String path, String used, String total, Double percent) {
		DiskInfo disk = new DiskInfo();
		disk.setPath(path);
		disk.setUseSpace(used);
		disk.setTotalSpace(total);
		disk.setPercentValue(percent);
		return disk;
	}

	Map<String, Object> obj() {
		return controller.pageDataMap();
	}

	@Test
	void keysInSpecOrder() {
		settings.values.put("nginxExe", "/usr/sbin/nginx");
		settings.values.put("nginxDir", "/etc/nginx");
		Map<String, Object> obj = obj();
		assertEquals(List.of("disks", "diskSummary", "isInit", "nginxExe", "nginxDir"), List.copyOf(obj.keySet()));
		assertEquals(Boolean.TRUE, obj.get("isInit"));
		assertEquals("/usr/sbin/nginx", obj.get("nginxExe"));
		assertEquals("/etc/nginx", obj.get("nginxDir"));
	}

	@Test
	void nullPathsBecomeEmptyStrings() {
		Map<String, Object> obj = obj();
		assertEquals(Boolean.FALSE, obj.get("isInit"));
		assertEquals("", obj.get("nginxExe"));
		assertEquals("", obj.get("nginxDir"));
		assertEquals(List.of(), obj.get("disks"));
	}

	@Test
	void diskRowsHaveExactlyFourKeys() {
		disks = List.of(disk("/", "1 GiB", "4 GiB", 25.0d), disk("/data", "0 B", "0 B", 0.0d));
		List<?> rows = (List<?>) obj().get("disks");
		assertEquals(2, rows.size());
		Map<?, ?> first = (Map<?, ?>) rows.get(0);
		assertEquals(List.of("path", "used", "total", "percent"), List.copyOf(first.keySet()));
		assertEquals("/", first.get("path"));
		assertEquals("1 GiB", first.get("used"));
		assertEquals("4 GiB", first.get("total"));
		assertInstanceOf(Number.class, first.get("percent"));
		assertEquals(25.0d, ((Number) first.get("percent")).doubleValue());
		assertEquals(0.0d, ((Number) ((Map<?, ?>) rows.get(1)).get("percent")).doubleValue());
	}

	@Test
	void diskSummaryHasExactlyThreeKeys() {
		diskSummary = new DiskSummary();
		diskSummary.setUsed("5 GiB");
		diskSummary.setTotal("20 GiB");
		diskSummary.setPercent(25.0d);
		Map<?, ?> summary = assertInstanceOf(Map.class, obj().get("diskSummary"));
		assertEquals(List.of("used", "total", "percent"), List.copyOf(summary.keySet()));
		assertEquals("5 GiB", summary.get("used"));
		assertEquals("20 GiB", summary.get("total"));
		assertEquals(25.0d, summary.get("percent"));
	}

	/** 框架預設會丟掉值為 null 的鍵，這裡看實際輸出的 JSON。 */
	@Test
	void nullDiskSummaryIsWrittenAsJsonNull() {
		diskSummary = null;
		String json = controller.pageDataJson();
		assertTrue(json.contains("\"diskSummary\":null"), json);
		assertTrue(json.contains("\"success\":true"), json);
	}

	@Test
	void percentValueIsZeroToHundred() {
		assertEquals(0.0d, MonitorService.percentValue(0, 0));
		assertEquals(25.0d, MonitorService.percentValue(1, 4));
		assertEquals(100.0d, MonitorService.percentValue(4, 4));
	}
}
