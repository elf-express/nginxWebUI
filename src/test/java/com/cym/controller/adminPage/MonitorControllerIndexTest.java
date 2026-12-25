package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.lang.reflect.Method;
import java.lang.reflect.Parameter;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.ext.DiskInfo;
import com.cym.service.MonitorService;
import com.cym.service.SettingService;

/** E-739 Task 2：監控首頁預設回 Vue 殼，?legacy=1 才走舊頁。 */
class MonitorControllerIndexTest {
	static class CountingService extends MonitorService {
		int diskCalls;
		@Override public List<DiskInfo> getDiskInfo() { diskCalls++; return List.of(); }
	}

	static class CountingSettings extends SettingService {
		int gets;
		@Override public String get(String key) { gets++; return null; }
	}

	final MonitorController controller = new MonitorController();
	final CountingService service = new CountingService();
	final CountingSettings settings = new CountingSettings();

	MonitorControllerIndexTest() {
		controller.monitorService = service;
		controller.settingService = settings;
	}

	@Test
	void defaultReturnsShell() {
		for (String legacy : new String[] { null, "", "0" }) {
			assertEquals("/adminPage/monitor/spa.html", controller.index(new ModelAndView(), legacy).view());
		}
	}

	@Test
	void legacyOneReturnsLegacy() {
		ModelAndView result = controller.index(new ModelAndView(), "1");
		assertEquals("/adminPage/monitor/index.html", result.view());
		assertEquals("false", result.model().get("isInit"));
		assertEquals(1, service.diskCalls);
	}

	@Test
	void shellBranchDoesNotQuery() {
		controller.index(new ModelAndView(), null);
		assertEquals(0, service.diskCalls);
		assertEquals(0, settings.gets);
	}

	@Test
	void indexHasNoSpaParameter() {
		Method index = Arrays.stream(MonitorController.class.getDeclaredMethods())
				.filter(method -> method.getName().equals("index")).findFirst().orElseThrow();
		Set<String> names = Arrays.stream(index.getParameters()).map(Parameter::getName).collect(Collectors.toSet());
		assertEquals(Set.of("modelAndView", "legacy"), names);
	}
}
