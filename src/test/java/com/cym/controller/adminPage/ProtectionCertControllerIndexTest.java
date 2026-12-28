package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.lang.reflect.Method;
import java.lang.reflect.Parameter;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.ext.GeoipDbInfo;
import com.cym.model.DenyAllow;
import com.cym.service.CertService;
import com.cym.service.DenyAllowService;
import com.cym.service.GeoipService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;

/** 一律回 Vue 殼且不查資料；legacy、certKeywords 不起作用。 */
class ProtectionCertControllerIndexTest {
	private static final String SHELL = "/adminPage/protectionCert/spa.html";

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

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private ModelAndView index() {
		return controller.index(new ModelAndView());
	}

	private void assertNoQuery() {
		assertEquals(0, listCalls);
		assertEquals(0, dbInfoCalls);
		assertEquals(0, pageCalls);
	}

	@Test
	void defaultReturnsShell() {
		assertEquals(SHELL, index().view());
	}

	@Test
	void legacyFlagAndCertKeywordsReturnShell() {
		String[][] params = { { "legacy", "1" }, { "certKeywords", "e618" }, { "certKeywords", "" } };
		for (String[] param : params) {
			ContextHolder.currentSet(new FakeContext("/adminPage/protectionCert").param(param[0], param[1]));
			assertEquals(SHELL, index().view(), param[0] + "=" + param[1]);
		}
		assertNoQuery();
	}

	@Test
	void shellBranchDoesNotQuery() {
		assertEquals(SHELL, index().view());
		assertNoQuery();
	}

	@Test
	void indexHasNoSpaParameter() {
		Method index = Arrays.stream(ProtectionCertController.class.getDeclaredMethods())
				.filter(method -> method.getName().equals("index")).findFirst().orElseThrow();
		Set<String> names = Arrays.stream(index.getParameters()).map(Parameter::getName).collect(Collectors.toSet());
		assertEquals(Set.of("modelAndView"), names);
	}
}
