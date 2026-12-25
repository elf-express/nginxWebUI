package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.snack4.ONode;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.ext.CertView;
import com.cym.ext.GeoipDbInfo;
import com.cym.model.Cert;
import com.cym.model.DenyAllow;
import com.cym.service.CertService;
import com.cym.service.DenyAllowService;
import com.cym.service.GeoipService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.AsnSourceUrls;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class ProtectionCertControllerPageDataTest {
	/** 計算寫入次數的 SqlHelper：讀取端點不得寫入 */
	static class CountingSqlHelper extends InMemorySqlHelper {
		int writes;

		void reset() {
			writes = 0;
		}

		@Override
		public String insert(Object object) {
			writes++;
			return super.insert(object);
		}

		@Override
		public String insertOrUpdate(Object object) {
			writes++;
			return super.insertOrUpdate(object);
		}

		@Override
		public void updateById(Object object) {
			writes++;
			super.updateById(object);
		}

		@Override
		public void deleteById(String id, Class<?> type) {
			writes++;
			super.deleteById(id, type);
		}
	}

	private CountingSqlHelper sql;
	private ProtectionCertController controller;

	@BeforeEach
	void setUp() {
		ContextHolder.currentSet(new FakeContext("/adminPage/protectionCert/pageData"));
		sql = new CountingSqlHelper();
		controller = new ProtectionCertController();
		controller.denyAllowService = new DenyAllowService();
		ReflectUtil.setFieldValue(controller.denyAllowService, "sqlHelper", sql);
		controller.certService = new CertService();
		ReflectUtil.setFieldValue(controller.certService, "sqlHelper", sql);
		controller.geoipService = new GeoipService() {
			@Override
			public List<GeoipDbInfo> getDbInfos() {
				List<GeoipDbInfo> list = new ArrayList<>();
				for (String key : List.of("country", "city", "asn", "cloudflare")) {
					GeoipDbInfo info = new GeoipDbInfo();
					info.setKey(key);
					list.add(info);
				}
				return list;
			}
		};
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private DenyAllow list(String type, String name, String ip) {
		DenyAllow da = new DenyAllow();
		da.setType(type);
		da.setName(name);
		da.setIp(ip);
		sql.insert(da);
		return da;
	}

	private Cert cert(String domain, Integer type, Long makeTime) {
		Cert cert = new Cert();
		cert.setDomain(domain);
		cert.setType(type);
		cert.setMakeTime(makeTime);
		sql.insert(cert);
		return cert;
	}

	@SuppressWarnings("unchecked")
	private Map<String, Object> pageData() {
		return (Map<String, Object>) controller.pageData().getObj();
	}

	@SuppressWarnings("unchecked")
	private List<Map<String, Object>> rows(String key) {
		return (List<Map<String, Object>>) pageData().get(key);
	}

	@SuppressWarnings("unchecked")
	private Map<String, Object> certPage(int curr, int limit, String keywords) {
		Page page = new Page();
		page.setCurr(curr);
		page.setLimit(limit);
		return (Map<String, Object>) controller.certPage(page, keywords).getObj();
	}

	@SuppressWarnings("unchecked")
	private List<CertView> records(Map<String, Object> data) {
		return (List<CertView>) data.get("records");
	}

	@Test
	void pageDataHasExactlyFourKeys() {
		assertEquals(List.of("geoipDbInfos", "blackList", "whiteList", "asnSourceUrls"), List.copyOf(pageData().keySet()));
	}

	@Test
	void listRowsHaveFourKeysAndNoIp() {
		DenyAllow da = list("deny", "b1", "1.1.1.1\n2.2.2.2\n3.3.3.3");
		da.setSourceUrl("http://e553.test/x");
		da.setFetchTime("03:00");
		sql.insertOrUpdate(da);
		Map<String, Object> data = pageData();
		Map<String, Object> row = rows("blackList").get(0);
		assertEquals(List.of("id", "name", "ipCount", "lastFetchAtStr"), List.copyOf(row.keySet()));
		String json = JSONUtil.toJsonStr(data);
		assertFalse(json.contains("1.1.1.1"));
		assertFalse(json.contains("e553.test"));
		assertFalse(json.contains("03:00"));
	}

	@Test
	void ipCountAndLastFetchAtStr() {
		long ms = 1766000000000L;
		DenyAllow black = list("deny", "b1", "1.1.1.1\n2.2.2.2\n3.3.3.3");
		black.setLastFetchAt(ms);
		sql.insertOrUpdate(black);
		list("allow", "w1", "");

		Map<String, Object> blackRow = rows("blackList").get(0);
		assertEquals(3, blackRow.get("ipCount"));
		assertEquals(DateUtil.format(new Date(ms), "yyyy-MM-dd HH:mm"), blackRow.get("lastFetchAtStr"));

		Map<String, Object> whiteRow = rows("whiteList").get(0);
		assertEquals(0, whiteRow.get("ipCount"));
		assertTrue(whiteRow.containsKey("lastFetchAtStr"));
		assertNull(whiteRow.get("lastFetchAtStr"));
	}

	@Test
	void listsFollowListByTypeOrder() {
		list("deny", "b1", "1.1.1.1");
		list("allow", "w1", "2.2.2.2");
		list("deny", "b2", "3.3.3.3");
		assertEquals(List.of("b1", "b2"), rows("blackList").stream().map(r -> r.get("name")).toList());
		assertEquals(List.of("w1"), rows("whiteList").stream().map(r -> r.get("name")).toList());
	}

	@Test
	void geoipDbInfosComeFromService() {
		@SuppressWarnings("unchecked")
		List<GeoipDbInfo> infos = (List<GeoipDbInfo>) pageData().get("geoipDbInfos");
		assertEquals(List.of("country", "city", "asn", "cloudflare"), infos.stream().map(GeoipDbInfo::getKey).toList());
	}

	@Test
	@SuppressWarnings("unchecked")
	void asnSourceUrlsHasFourKeys() {
		Map<String, String> urls = (Map<String, String>) pageData().get("asnSourceUrls");
		assertEquals(List.of("lens", "meta", "blocks", "tools"), List.copyOf(urls.keySet()));
		assertEquals(AsnSourceUrls.LENS_HOME, urls.get("lens"));
		assertEquals(AsnSourceUrls.REPO_AS_METADATA, urls.get("meta"));
		assertEquals(AsnSourceUrls.REPO_AS_IP_BLOCKS, urls.get("blocks"));
		assertEquals(AsnSourceUrls.REPO_TOOLS, urls.get("tools"));
	}

	@Test
	void certPagePaging() {
		cert("a.e553.test", 0, null);
		cert("b.e553.test", 0, null);
		cert("c.e553.test", 0, null);
		Map<String, Object> data = certPage(2, 2, null);
		assertEquals(List.of("records", "count", "curr", "limit"), List.copyOf(data.keySet()));
		assertEquals(3L, data.get("count"));
		assertEquals(2, data.get("curr"));
		assertEquals(2, data.get("limit"));
		assertEquals(1, records(data).size());
	}

	@Test
	void certPageKeywords() {
		cert("a.e553.test", 0, null);
		cert("b.e553.test", 0, null);
		cert("c.other.test", 0, null);
		assertEquals(2, records(certPage(1, 10, "e553")).size());
	}

	@Test
	void certPageEndTimeFromMakeTime() {
		long make = 1700000000000L;
		cert("t0.e553.test", 0, make);
		cert("t2.e553.test", 2, make);
		Cert uploaded = cert("t1.e553.test", 1, make);
		uploaded.setEndTime(123L);
		sql.insertOrUpdate(uploaded);
		List<CertView> views = records(certPage(1, 10, null));
		assertEquals(3, views.size());
		for (CertView view : views) {
			if (view.getType() == 1) {
				assertEquals(123L, view.getEndTime());
			} else {
				assertEquals(make + 7776000000L, view.getEndTime());
			}
		}
	}

	@Test
	void certPageHasNoSecrets() {
		Cert cert = cert("s.e553.test", 0, null);
		for (String field : CertView.SECRET_FIELDS) {
			ReflectUtil.setFieldValue(cert, field, "e576-secret-" + field);
		}
		sql.insertOrUpdate(cert);
		Map<String, Object> data = certPage(1, 10, null);
		assertFalse(ONode.serialize(data).contains("e576-secret"));
		assertTrue(records(data).get(0).getAliSecretSet());
	}

	@Test
	void certPageDomainHasNoEncryption() {
		Cert cert = cert("e.e553.test", 0, null);
		cert.setEncryption("ECC");
		sql.insertOrUpdate(cert);
		String domain = records(certPage(1, 10, null)).get(0).getDomain();
		assertFalse(domain.contains("(ECC)"));
		assertEquals("e.e553.test", domain);
	}

	@Test
	void readEndpointsDoNotWrite() {
		list("deny", "b1", "1.1.1.1");
		cert("w.e553.test", 0, 1L);
		sql.reset();
		controller.pageData();
		certPage(1, 10, null);
		assertEquals(0, sql.writes);
	}
}
