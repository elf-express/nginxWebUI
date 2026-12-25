package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.lang.reflect.Method;
import java.lang.reflect.Parameter;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.ext.GeoipDbInfo;
import com.cym.model.DenyAllow;
import com.cym.service.CertService;
import com.cym.service.DenyAllowService;
import com.cym.service.GeoipService;
import com.cym.sqlhelper.bean.Page;

/** 分流：legacy=1 或帶 certKeywords（空字串也算）回舊頁，其餘回 Vue 殼，而且回殼不查資料。 */
class ProtectionCertControllerIndexTest {
	private static final String SHELL = "/adminPage/protectionCert/spa.html";
	private static final String LEGACY = "/adminPage/protectionCert/index.html";

	private int listCalls;
	private int dbInfoCalls;
	private int pageCalls;
	private ProtectionCertController controller;

	@BeforeEach
	void setUp() {
		controller = new ProtectionCertController();
		controller.denyAllowService = new DenyAllowService() {
			@Override
			public List<DenyAllow> listByType(String type) {
				listCalls++;
				return List.of();
			}
		};
		controller.geoipService = new GeoipService() {
			@Override
			public List<GeoipDbInfo> getDbInfos() {
				dbInfoCalls++;
				return List.of();
			}
		};
		controller.certService = new CertService() {
			@Override
			public Page getPage(String keywords, Page page) {
				pageCalls++;
				return new Page();
			}
		};
	}

	private ModelAndView index(String certKeywords, String legacy) {
		return controller.index(new ModelAndView(), certKeywords, legacy);
	}

	@Test
	void defaultReturnsShell() {
		for (String legacy : new String[] { null, "", "0" }) {
			assertEquals(SHELL, index(null, legacy).view(), "legacy=" + legacy);
		}
	}

	@Test
	void legacyOneReturnsLegacy() {
		ModelAndView result = index(null, "1");
		assertEquals(LEGACY, result.view());
		for (String key : new String[] { "blackList", "whiteList", "geoipDbInfos", "certPage", "asnSourceUrls" }) {
			assertNotNull(result.model().get(key), key);
		}
	}

	@Test
	void certKeywordsReturnsLegacy() {
		ModelAndView result = index("e618", null);
		assertEquals(LEGACY, result.view());
		assertEquals("e618", result.model().get("certKeywords"));
	}

	@Test
	void emptyCertKeywordsReturnsLegacy() {
		ModelAndView result = index("", null);
		assertEquals(LEGACY, result.view());
		assertEquals("", result.model().get("certKeywords"));
	}

	@Test
	void shellBranchDoesNotQuery() {
		assertEquals(SHELL, index(null, null).view());
		assertEquals(0, listCalls);
		assertEquals(0, dbInfoCalls);
		assertEquals(0, pageCalls);
		// 對照組：舊頁分支真的會經過這三個計數
		index(null, "1");
		assertEquals(2, listCalls);
		assertEquals(1, dbInfoCalls);
		assertEquals(1, pageCalls);
	}

	@Test
	void indexHasNoSpaParameter() {
		Method index = Arrays.stream(ProtectionCertController.class.getDeclaredMethods())
				.filter(method -> method.getName().equals("index")).findFirst().orElseThrow();
		Set<String> names = Arrays.stream(index.getParameters()).map(Parameter::getName).collect(Collectors.toSet());
		assertEquals(Set.of("modelAndView", "certKeywords", "legacy"), names);
	}
}
