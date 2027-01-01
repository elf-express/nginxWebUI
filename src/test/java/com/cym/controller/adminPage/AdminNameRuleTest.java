package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestEnv;
import com.cym.testsupport.TestMessages;
import com.cym.utils.EncodePassUtils;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-769：管理員名稱 strip 後 1–64 字、不含控制字元與 HTML、引號、反斜線；只在新增或改名時檢查，舊名稱照用。 */
class AdminNameRuleTest {
	private static final String EMOJI = "\uD83D\uDE00";

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final MessageUtils m = TestMessages.load();
	private final AdminService service = new AdminService();
	private final AdminController controller = new AdminController();

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(m, "settingService", settings);
		CreditService creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		ReflectUtil.setFieldValue(service, "creditService", creditService);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "adminService", service);
		ReflectUtil.setFieldValue(controller, "m", m);
	}

	private Admin insert(String name) {
		Admin admin = new Admin();
		admin.setName(name);
		admin.setType(1);
		admin.setApi(false);
		sql.insert(admin);
		return admin;
	}

	private List<String> names() {
		return sql.findAll(Admin.class).stream().map(Admin::getName).toList();
	}

	private void assertRejected(String messageKey, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertNotNull(m.get(messageKey), messageKey);
		assertEquals(m.get(messageKey), result.getMsg());
	}

	@Test
	void acceptsOneToSixtyFour() {
		assertEquals("a", AdminService.normalizeAdminName("a"));
		assertEquals("a".repeat(64), AdminService.normalizeAdminName("a".repeat(64)));
		assertNull(AdminService.normalizeAdminName(null));
		assertNull(AdminService.normalizeAdminName(""));
		assertNull(AdminService.normalizeAdminName("   "));
		assertNull(AdminService.normalizeAdminName("a".repeat(65)));
	}

	@ParameterizedTest
	@ValueSource(strings = { "<", ">", "\"", "'", "&", "\\" })
	void rejectsHtmlAndQuotes(String symbol) {
		assertNull(AdminService.normalizeAdminName("a" + symbol + "b"));
	}

	@ParameterizedTest
	@ValueSource(strings = { "a\nb", "a\u0000" })
	void rejectsControlCharacters(String name) {
		assertNull(AdminService.normalizeAdminName(name));
	}

	@Test
	void countsCodePointsAndStripsUnicodeSpace() {
		assertEquals(EMOJI.repeat(64), AdminService.normalizeAdminName(EMOJI.repeat(64)));
		assertNull(AdminService.normalizeAdminName(EMOJI.repeat(65)));
		assertEquals("bob", AdminService.normalizeAdminName("\u3000bob\t"));
	}

	@Test
	void addOverRejectsInvalidName() {
		assertRejected("adminStr.nameInvalid", controller.addOver(null, "<img src=x>", false, 1, null, null));

		assertEquals(List.of(), names());
	}

	@Test
	void addOverStoresTrimmedName() {
		assertTrue(controller.addOver(null, "  bob  ", false, 1, null, null).isSuccess());

		assertEquals(List.of("bob"), names());
	}

	/** 重名要用去掉空白後的值比，否則加空白就能建出同名帳號 */
	@Test
	void repetitionIsCheckedOnTheTrimmedName() {
		insert("bob");
		Admin other = insert("carol");

		assertRejected("adminStr.nameRepetition", controller.addOver(null, " bob ", false, 1, null, null));
		assertRejected("adminStr.nameRepetition", controller.addOver(other.getId(), " bob ", false, 1, null, null));

		assertEquals(List.of("bob", "carol"), names());
	}

	@Test
	void renameIsCheckedAndTrimmed() {
		Admin admin = insert("bob");

		assertRejected("adminStr.nameInvalid", controller.addOver(admin.getId(), "bob<b>", false, 1, null, null));
		assertEquals(List.of("bob"), names());

		assertTrue(controller.addOver(admin.getId(), " carol ", false, 1, null, null).isSuccess());
		assertEquals(List.of("carol"), names());
	}

	@Test
	void unchangedLegacyNameStillSaves() {
		Admin legacy = insert("a<b");

		JsonResult<?> result = controller.addOver(legacy.getId(), "a<b", true, 1, null, null);

		assertTrue(result.isSuccess(), result.getMsg());
		Admin stored = sql.findById(legacy.getId(), Admin.class);
		assertEquals("a<b", stored.getName());
		assertEquals(Boolean.TRUE, stored.getApi());
	}

	@Test
	void existingInvalidNameStillLogsIn() {
		String pass = TestEnv.fixturePass("e769-legacy-name");
		Admin legacy = insert("a<b");
		legacy.setPass(EncodePassUtils.encode(pass));
		sql.updateById(legacy);

		assertNotNull(service.login("a<b", pass));
	}
}
