package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.HashMap;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import cn.hutool.core.util.ReflectUtil;

class LoginControllerLangTest {
	private final LoginController controller = new LoginController();
	private final Map<String, String> settings = new HashMap<>();
	private final MessageUtils m = TestMessages.load();

	@BeforeEach
	void setUp() {
		InMemorySqlHelper sql = new InMemorySqlHelper();
		Admin root = admin(0);
		sql.insertOrUpdate(root);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		SettingService settingService = new SettingService() {
			@Override
			public void set(String key, String value) {
				settings.put(key, value);
			}

			@Override
			public String get(String key) {
				return settings.get(key);
			}
		};
		ReflectUtil.setFieldValue(controller, "settingService", settingService);
		ReflectUtil.setFieldValue(m, "settingService", settingService);
		ReflectUtil.setFieldValue(controller, "m", m);
		useSession(root);
	}

	private static Admin admin(int type) {
		Admin admin = new Admin();
		admin.setType(type);
		return admin;
	}

	/** 換一個請求；admin 為 null 時是未登入。token 由 AppFilter 檢查，這裡照真實 session 帶著 */
	private void useSession(Admin admin) {
		FakeContext ctx = new FakeContext("/adminPage/login/changeLang").method("POST");
		if (admin != null) {
			ctx.session("isLogin", true).session("admin", admin).session("csrfToken", "tok-1").header("X-CSRF-Token", "tok-1");
		}
		ContextHolder.currentSet(ctx);
	}

	private void assertNotPermission(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(m.get("loginStr.notPermission"), result.getMsg());
		assertFalse(settings.containsKey("lang"));
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	@Test
	void changeLangRejectsUnknown() {
		for (String lang : new String[]{"xx", "en_us", "../x"}) {
			assertTrue(controller.changeLang(lang).isSuccess());
			assertFalse(settings.containsKey("lang"));
		}
	}

	@Test
	void changeLangAcceptsKnown() {
		for (String lang : new String[]{"en_US", "zh", "zh_TW", ""}) {
			assertTrue(controller.changeLang(lang).isSuccess());
			String expected = "zh".equals(lang) ? "" : lang;
			assertEquals(expected, settings.get("lang"));
		}
	}

	@Test
	void changeLangNullIsIgnored() {
		assertTrue(controller.changeLang(null).isSuccess());
		assertFalse(settings.containsKey("lang"));
	}

	@Test
	void restrictedAdminCannotChangeLang() {
		useSession(admin(1));
		assertNotPermission(controller.changeLang("en_US"));
	}

	@Test
	void anonymousCannotChangeLangOnceInitialized() {
		useSession(null);
		assertNotPermission(controller.changeLang("en_US"));
	}

	@Test
	void anyoneCanChangeLangBeforeInit() {
		ReflectUtil.setFieldValue(controller, "sqlHelper", new InMemorySqlHelper());
		useSession(null);
		assertTrue(controller.changeLang("en_US").isSuccess());
		assertEquals("en_US", settings.get("lang"));
	}
}
