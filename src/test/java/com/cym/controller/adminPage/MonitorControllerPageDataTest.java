package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import com.cym.ext.DiskInfo;
import com.cym.service.MonitorService;
import com.cym.utils.JsonResult;

/** E-739 Task 2：監控讀取端點 pageData 的形狀。 */
class MonitorControllerPageDataTest {
	final MonitorController controller = new MonitorController();
	final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
	List<DiskInfo> disks = List.of();

	MonitorControllerPageDataTest() {
		controller.settingService = settings;
		controller.monitorService = new MonitorService() {
			@Override public List<DiskInfo> getDiskInfo() { return disks; }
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

	@SuppressWarnings("unchecked")
	Map<String, Object> obj() {
		JsonResult result = controller.pageData();
		assertTrue(result.isSuccess());
		return (Map<String, Object>) result.getObj();
	}

	@Test
	void keysInSpecOrder() {
		settings.values.put("nginxExe", "/usr/sbin/nginx");
		settings.values.put("nginxDir", "/etc/nginx");
		Map<String, Object> obj = obj();
		assertEquals(List.of("disks", "isInit", "nginxExe", "nginxDir"), List.copyOf(obj.keySet()));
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
	void percentValueIsZeroToHundred() {
		assertEquals(0.0d, MonitorService.percentValue(0, 0));
		assertEquals(25.0d, MonitorService.percentValue(1, 4));
		assertEquals(100.0d, MonitorService.percentValue(4, 4));
	}
}
