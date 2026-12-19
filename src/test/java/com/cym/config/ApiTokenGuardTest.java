package com.cym.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Method;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.util.PathUtil;

import com.cym.controller.api.BasicApiController;
import com.cym.controller.api.CertApiController;
import com.cym.controller.api.DenyAllowApiController;
import com.cym.controller.api.NginxApiController;
import com.cym.controller.api.ParamApiController;
import com.cym.controller.api.PasswordApiController;
import com.cym.controller.api.ServerApiController;
import com.cym.controller.api.TokenController;
import com.cym.controller.api.UploadController;
import com.cym.controller.api.UpstreamApiController;
import com.cym.controller.api.WwwApiController;
import com.cym.ext.GeoipDbInfo;
import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.GeoipService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ClassUtil;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * E-651：掃描 com.cym.controller.api 的每個端點，確認都在 /api/ 底下並擋下無效 token。
 * TokenController 是用帳密換 token 的入口，本來就不需要 token，所以除外。
 */
class ApiTokenGuardTest {
	private static final long HOUR = 60 * 60 * 1000L;

	private InMemorySqlHelper sqlHelper;
	private MessageUtils m;
	private AppFilter filter;
	private String savedLang;

	@BeforeEach
	void setUp() {
		savedLang = ViewConfig.lang;
		ViewConfig.lang = null;

		sqlHelper = new InMemorySqlHelper();
		SettingService settingService = new SettingService();
		ReflectUtil.setFieldValue(settingService, "sqlHelper", sqlHelper);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settingService);

		AdminService adminService = new AdminService();
		ReflectUtil.setFieldValue(adminService, "sqlHelper", sqlHelper);
		CreditService creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sqlHelper);

		VersionConfig versionConfig = new VersionConfig();
		versionConfig.currentVersion = "0.0.0";

		filter = new AppFilter();
		filter.adminService = adminService;
		filter.m = m;
		filter.creditService = creditService;
		filter.projectName = "nginxWebUI";
		filter.versionConfig = versionConfig;
		filter.settingService = settingService;
		filter.geoipService = new GeoipService() {
			@Override
			public List<GeoipDbInfo> getDbInfos() {
				return List.of();
			}
		};
	}

	@AfterEach
	void restoreLang() {
		ViewConfig.lang = savedLang;
	}

	@Test
	void scanFindsEveryApiController() {
		Set<Class<?>> expected = Set.of(BasicApiController.class, CertApiController.class, DenyAllowApiController.class,
				NginxApiController.class, ParamApiController.class, PasswordApiController.class, ServerApiController.class,
				UploadController.class, UpstreamApiController.class, WwwApiController.class);
		Set<Class<?>> found = controllers();

		assertTrue(found.containsAll(expected), "掃到的 controller：" + found);
		for (Class<?> controller : expected) {
			assertFalse(endpointsOf(controller).isEmpty(), controller.getName() + " 沒有掃到任何端點");
		}
	}

	@Test
	void everyEndpointIsUnderApi() {
		List<String> outside = endpoints().stream().filter(url -> !url.startsWith("/api/")).toList();
		assertEquals(List.of(), outside, "不在 /api/ 底下的端點不會經過 token 檢查");
	}

	@Test
	void everyEndpointRejectsInvalidTokens() throws Throwable {
		long now = System.currentTimeMillis();
		apiAdmin("good", now + HOUR, true);
		apiAdmin("old", now - 1000, true);
		apiAdmin("noapi", now + HOUR, false);
		Map<String, String> tokens = new LinkedHashMap<>();
		tokens.put("沒帶 token", null);
		tokens.put("空字串", "");
		tokens.put("不存在的 token", "guess");
		tokens.put("過期的 token", "old");
		tokens.put("帳號沒有接口權限的 token", "noapi");

		for (String url : endpoints()) {
			for (Map.Entry<String, String> token : tokens.entrySet()) {
				String label = url + "（" + token.getKey() + "）";
				FakeContext ctx = new FakeContext(url);
				if (token.getValue() != null) {
					ctx.header("token", token.getValue());
				}

				assertEquals(0, run(ctx), label + "：請求不應送到 API handler");
				assertTrue(ctx.getHandled(), label);
				JSONObject body = JSONUtil.parseObj(ctx.outputText());
				assertEquals(Boolean.FALSE, body.getBool("success"), label);
				assertEquals("401", body.getStr("status"), label);
				assertEquals(m.get("apiStr.wrongToken"), body.getStr("msg"), label);
			}
		}
	}

	@Test
	void validTokenReachesEveryEndpoint() throws Throwable {
		apiAdmin("good", System.currentTimeMillis() + HOUR, true);
		for (String url : endpoints()) {
			assertEquals(1, run(new FakeContext(url).header("token", "good")), url + "：有效 token 應送到 API handler");
		}
	}

	private void apiAdmin(String token, long tokenTimeout, boolean api) {
		Admin admin = new Admin();
		admin.setName("api-" + token);
		admin.setType(0);
		admin.setApi(api);
		admin.setToken(token);
		admin.setTokenTimeout(tokenTimeout);
		sqlHelper.insertOrUpdate(admin);
	}

	/** 跑一次過濾器，回傳後面的 handler 被呼叫幾次 */
	private int run(FakeContext ctx) throws Throwable {
		AtomicInteger calls = new AtomicInteger();
		filter.doFilter(ctx, c -> calls.incrementAndGet());
		return calls.get();
	}

	private static Set<Class<?>> controllers() {
		return ClassUtil.scanPackage("com.cym.controller.api").stream()
				.filter(type -> type.isAnnotationPresent(Controller.class) && type != TokenController.class)
				.collect(Collectors.toSet());
	}

	private static Set<String> endpoints() {
		Set<String> urls = new TreeSet<>();
		for (Class<?> controller : controllers()) {
			urls.addAll(endpointsOf(controller));
		}
		assertFalse(urls.isEmpty(), "沒有掃到任何端點");
		return urls;
	}

	/** 以類別與方法的 @Mapping 組成網址；合併方式與 Solon 註冊路由時相同 */
	private static Set<String> endpointsOf(Class<?> controller) {
		Mapping base = controller.getAnnotation(Mapping.class);
		Set<String> urls = new TreeSet<>();
		for (Method method : controller.getMethods()) {
			Mapping mapping = method.getAnnotation(Mapping.class);
			if (mapping != null) {
				urls.add(PathUtil.mergePath(base == null ? "" : pathOf(base), pathOf(mapping)));
			}
		}
		return urls;
	}

	/** @Mapping 的 value 與 path 互為別名 */
	private static String pathOf(Mapping mapping) {
		return mapping.value().isEmpty() ? mapping.path() : mapping.value();
	}
}
