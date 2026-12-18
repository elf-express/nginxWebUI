package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.ext.GeoipDbInfo;
import com.cym.model.DenyAllow;
import com.cym.service.CertService;
import com.cym.service.DenyAllowService;
import com.cym.service.GeoipService;
import com.cym.sqlhelper.bean.Page;

/** E-554 中間階段分流：只有 spa=1、沒有 legacy=1、沒有 certKeywords 時回 Vue 殼，而且回殼不查資料。 */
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

	private ModelAndView index(String certKeywords, String spa, String legacy) {
		return controller.index(new ModelAndView(), certKeywords, spa, legacy);
	}

	@Test
	void spaOneReturnsShell() {
		for (String legacy : new String[] { null, "", "0" }) {
			assertEquals(SHELL, index(null, "1", legacy).view(), "legacy=" + legacy);
		}
	}

	@Test
	void withoutSpaReturnsLegacy() {
		for (String spa : new String[] { null, "", "0", "true" }) {
			ModelAndView result = index(null, spa, null);
			assertEquals(LEGACY, result.view(), "spa=" + spa);
			assertTrue(result.model().containsKey("geoipDbInfos"), "spa=" + spa);
		}
	}

	@Test
	void legacyWinsOverSpa() {
		ModelAndView result = index(null, "1", "1");
		assertEquals(LEGACY, result.view());
		assertTrue(result.model().containsKey("geoipDbInfos"));
	}

	@Test
	void certKeywordsReturnsLegacy() {
		for (String keywords : new String[] { "", "a" }) {
			ModelAndView result = index(keywords, "1", null);
			assertEquals(LEGACY, result.view(), "certKeywords=" + keywords);
			assertEquals(keywords, result.model().get("certKeywords"));
		}
	}

	@Test
	void shellBranchDoesNotQuery() {
		assertEquals(SHELL, index(null, "1", null).view());
		assertEquals(0, listCalls);
		assertEquals(0, dbInfoCalls);
		assertEquals(0, pageCalls);
	}
}
