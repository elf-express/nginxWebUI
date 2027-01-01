package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.util.Base64;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

import javax.imageio.ImageIO;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.model.AdminGroup;
import com.cym.model.Credit;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.SettingService;
import com.cym.service.TotpSetupStore;
import com.cym.service.WafDatabaseFixture;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.TestMessages;
import com.cym.utils.AuthUtils;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.client.j2se.BufferedImageLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.warrenstrange.googleauth.GoogleAuthenticator;

import cn.hutool.core.codec.Base32;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.crypto.digest.DigestUtil;

/**
 * 設定、開啟、關閉兩步驗證的三個端點。
 * 用真的 SQLite：記憶體版更新時整列覆寫，看不到「其他欄位不變」。
 * 金鑰一律比布林值，失敗訊息才不會印出金鑰。
 */
class AdminControllerTotpTest {
	private static final long STEP = 30_000L;
	/** 由一段普通文字推導，每次都相同；驗證碼在 ZERO_WINDOW 這一窗剛好是 000000，前後 3 窗都不是。改了文字就要重算時間窗 */
	private static final String ZERO_KEY = Base32
			.encode(DigestUtil.sha1("AdminControllerTotpTest.zeroCodeFollowsTheWindow"));
	private static final long ZERO_WINDOW = 60_061_100L;

	private final AdminController controller = new AdminController();
	private final CreditService credits = new CreditService();
	private final TotpSetupStore setups = new TotpSetupStore();
	private final MessageUtils messages = TestMessages.load();
	private final AtomicLong now = new AtomicLong(1_800_000_000_000L);
	private final Map<String, String> headers = new HashMap<>();
	private WafDatabaseFixture db;
	private Admin self;
	private Admin other;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.tableUtils.initTable(Admin.class);
		db.tableUtils.initTable(AdminGroup.class);
		db.tableUtils.initTable(Credit.class);
		ReflectUtil.setFieldValue(credits, "sqlHelper", db.sqlHelper);

		AdminService admins = new AdminService() {
			@Override
			public void enableTotp(String id, String key) {
				assertTrue(Thread.holdsLock(this), "Enabling must hold the admin mutation lock");
				super.enableTotp(id, key);
			}

			@Override
			public void disableTotp(String id) {
				assertTrue(Thread.holdsLock(this), "Disabling must hold the admin mutation lock");
				super.disableTotp(id);
			}
		};
		ReflectUtil.setFieldValue(admins, "sqlHelper", db.sqlHelper);
		ReflectUtil.setFieldValue(admins, "creditService", credits);

		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		messages.setSettingService(settings);

		LongSupplier clock = now::get;
		ReflectUtil.setFieldValue(setups, "clock", clock);
		ReflectUtil.setFieldValue(controller, "clock", clock);
		ReflectUtil.setFieldValue(controller, "sqlHelper", db.sqlHelper);
		ReflectUtil.setFieldValue(controller, "m", messages);
		// getAdmin() 用的是父類別自己的那個欄位
		ReflectUtil.setFieldValue(controller, ReflectUtil.getField(BaseController.class, "adminService"), admins);
		controller.adminService = admins;
		controller.creditService = credits;
		controller.authUtils = new AuthUtils();
		controller.totpSetupStore = setups;

		self = account("self", null);
		other = account("other", null);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
		db.close();
	}

	/** 每個欄位都有值的帳號，密碼雜湊與憑證欄位每次隨機產生；key 是 null 代表沒開兩步驗證 */
	private Admin account(String name, String key) {
		Admin admin = new Admin();
		admin.setName(name);
		admin.setPass(UUID.randomUUID().toString());
		admin.setKey(key == null ? "" : key);
		admin.setAuth(key != null);
		admin.setApi(true);
		admin.setToken(UUID.randomUUID().toString());
		admin.setTokenTimeout(123L);
		admin.setAutoKey(UUID.randomUUID().toString());
		admin.setAutoKeyTime(456L);
		admin.setType(0);
		db.sqlHelper.insertOrUpdate(admin);
		return admin;
	}

	private Admin stored(Admin admin) {
		return db.sqlHelper.findById(admin.getId(), Admin.class);
	}

	private Map<String, Object> row(Admin admin) throws Exception {
		return db.rows("SELECT * FROM admin WHERE id = ?", admin.getId()).get(0);
	}

	/** 除了兩步驗證的兩欄與更新時間，整列都和之前相同 */
	private void assertOtherFieldsKept(Map<String, Object> before, Admin admin) throws Exception {
		Map<String, Object> expected = new HashMap<>(before);
		Map<String, Object> actual = new HashMap<>(row(admin));
		for (String changed : new String[] { "auth", "key", "update_time" }) {
			assertTrue(expected.containsKey(changed), changed);
			expected.remove(changed);
			actual.remove(changed);
		}
		for (String column : expected.keySet()) {
			assertNotNull(expected.get(column), column);
			assertTrue(expected.get(column).equals(actual.get(column)), column);
		}
	}

	/** 以 caller 登入送出請求；caller 是 null 代表判斷不出身分 */
	private JsonResult<?> call(Admin caller, Supplier<JsonResult<?>> action) {
		headers.clear();
		FakeContext context = new FakeContext("/adminPage/admin") {
			@Override
			public void headerSet(String name, String value) {
				headers.put(name, value);
			}
		}.method("POST");
		if (caller != null) {
			context.session("admin", caller);
		}
		ContextHolder.currentSet(context);
		JsonResult<?> result = action.get();
		assertEquals("no-store", headers.get("Cache-Control"));
		return result;
	}

	private JsonResult<?> setup(String id) {
		return call(self, () -> controller.totpSetup(id));
	}

	private JsonResult<?> enable(String id, String setupId, String code) {
		return call(self, () -> controller.totpEnable(id, setupId, code));
	}

	private JsonResult<?> disable(String id, String code) {
		return call(self, () -> controller.totpDisable(id, code));
	}

	/** 成功開一批，回傳 setupId、key、qr */
	@SuppressWarnings("unchecked")
	private Map<String, String> opened(Admin admin) {
		JsonResult<?> result = setup(admin.getId());
		assertSuccess(result);
		return (Map<String, String>) result.getObj();
	}

	private void assertSuccess(JsonResult<?> result) {
		assertTrue(result.isSuccess());
		assertEquals("200", result.getStatus());
	}

	private void assertRejected(String status, String messageKey, JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertEquals(status, result.getStatus());
		assertNotNull(messages.get(messageKey), messageKey);
		assertEquals(messages.get(messageKey), result.getMsg());
		assertTrue(result.getObj() == null);
	}

	/** 被拒絕，而且帳號整列不變 */
	private void assertRejectedUnchanged(String status, String messageKey, Admin admin, Supplier<JsonResult<?>> action)
			throws Exception {
		Map<String, Object> before = row(admin);
		assertRejected(status, messageKey, action.get());
		assertTrue(before.equals(row(admin)), "帳號不應改變");
	}

	private String code(String key) {
		return format(new GoogleAuthenticator().getTotpPassword(key, now.get()));
	}

	/** 前後幾窗都不會出現的 6 位數 */
	private String wrongCode(String key) {
		int wrong = 111111;
		for (long step = -2; step <= 2; step++) {
			if (new GoogleAuthenticator().getTotpPassword(key, now.get() + step * STEP) == wrong) {
				wrong += 111111;
				step = -3;
			}
		}
		return format(wrong);
	}

	private static String format(int code) {
		return String.format(Locale.ROOT, "%06d", code);
	}

	private static final String[] MALFORMED_CODES = { null, "", " ", "12345", "1234567", "12345a", "-12345" };

	// ───────────── totpSetup ─────────────

	@Test
	void setupReturnsAPendingKeyAndLeavesTheAccountAlone() throws Exception {
		Admin admin = account("a b+管理員", null);
		Map<String, Object> before = row(admin);

		Map<String, String> setup = opened(admin);

		assertEquals(Set.of("setupId", "key", "qr"), setup.keySet());
		assertTrue(before.equals(row(admin)), "帳號不應改變");
		String prefix = "data:image/png;base64,";
		assertTrue(setup.get("qr").startsWith(prefix));
		var image = ImageIO.read(new ByteArrayInputStream(Base64.getDecoder().decode(setup.get("qr").substring(prefix.length()))));
		assertEquals(300, image.getWidth());
		assertEquals(300, image.getHeight());
		var bitmap = new BinaryBitmap(new HybridBinarizer(new BufferedImageLuminanceSource(image)));
		String text = new MultiFormatReader().decode(bitmap, Map.of(DecodeHintType.PURE_BARCODE, Boolean.TRUE)).getText();
		assertTrue(AdminController.otpauthUri(admin.getName(), setup.get("key")).equals(text));
	}

	@Test
	void setupRejectsMissingOrEnabledAccounts() throws Exception {
		for (String id : new String[] { null, "", " ", "nope" }) {
			assertRejected("500", "commonStr.requestFailed", setup(id));
		}
		// 已開啟只看 auth，金鑰是空的也算已開啟
		for (Admin enabled : new Admin[] { account("on", controller.authUtils.makeKey()), account("on-blank", "") }) {
			assertRejectedUnchanged("500", "commonStr.requestFailed", enabled, () -> setup(enabled.getId()));
		}
	}

	@Test
	void setupQrFailureKeepsTheOlderSetupAndHidesTheKey() throws Exception {
		Map<String, String> older = opened(other);
		Admin longName = new Admin();
		longName.setId(other.getId());
		longName.setName("a".repeat(3000));
		db.sqlHelper.updateById(longName);
		controller.authUtils = fixedKey();

		try (LogCapture log = LogCapture.attach(AdminController.class)) {
			assertRejectedUnchanged("500", "commonStr.errorInfo", other, () -> setup(other.getId()));
			assertFalse(log.messages().isEmpty());
			assertTrue(log.messages().stream().noneMatch(line -> line.contains(ZERO_KEY)), "日誌不應有金鑰");
		}

		assertSuccess(enable(other.getId(), older.get("setupId"), code(older.get("key"))));
	}

	// ───────────── totpEnable ─────────────

	@Test
	void enableKeepsOtherFields() throws Exception {
		Map<String, Object> before = row(other);
		Map<String, String> setup = opened(other);

		assertSuccess(enable(other.getId(), setup.get("setupId"), code(setup.get("key"))));

		assertEquals(Boolean.TRUE, stored(other).getAuth());
		assertTrue(setup.get("key").equals(stored(other).getKey()));
		assertOtherFieldsKept(before, other);
	}

	@Test
	void enableRejectsMissingOrEnabledAccounts() throws Exception {
		for (String id : new String[] { null, "", " ", "nope" }) {
			assertRejected("500", "commonStr.requestFailed", enable(id, "any", "123456"));
		}
		String pending = controller.authUtils.makeKey();
		Admin enabled = account("on", controller.authUtils.makeKey());
		String setupId = setups.open(enabled.getId(), pending);
		assertRejectedUnchanged("500", "commonStr.requestFailed", enabled,
				() -> enable(enabled.getId(), setupId, code(pending)));
	}

	@Test
	void enableRejectsUnusableSetups() throws Exception {
		Map<String, String> foreign = opened(self);
		Map<String, String> older = opened(other);
		Map<String, String> newer = opened(other);

		for (String setupId : new String[] { null, "", "nope", foreign.get("setupId"), older.get("setupId") }) {
			// 先看批次再看碼：碼對不對都是同一個結果
			for (String code : new String[] { code(newer.get("key")), code(older.get("key")), null }) {
				assertRejectedUnchanged("410", "adminStr.totpLoadFailed", other, () -> enable(other.getId(), setupId, code));
			}
		}

		now.addAndGet(600_001L);
		assertRejectedUnchanged("410", "adminStr.totpLoadFailed", other,
				() -> enable(other.getId(), newer.get("setupId"), code(newer.get("key"))));
	}

	@Test
	void wrongCodeKeepsTheSetupUntilItIsUsed() throws Exception {
		Map<String, String> setup = opened(other);
		String setupId = setup.get("setupId");
		String key = setup.get("key");

		for (String malformed : MALFORMED_CODES) {
			assertRejectedUnchanged("500", "loginStr.backError6", other, () -> enable(other.getId(), setupId, malformed));
		}
		assertRejectedUnchanged("500", "loginStr.backError6", other, () -> enable(other.getId(), setupId, wrongCode(key)));

		assertSuccess(enable(other.getId(), setupId, code(key)));

		// 同一批只能用一次：開啟中被擋，關閉之後也不能再拿來開
		assertRejectedUnchanged("500", "commonStr.requestFailed", other, () -> enable(other.getId(), setupId, code(key)));
		assertSuccess(disable(other.getId(), null));
		assertRejectedUnchanged("410", "adminStr.totpLoadFailed", other, () -> enable(other.getId(), setupId, code(key)));
	}

	@Test
	void enableDoesNotRecreateADeletedAccount() {
		Map<String, String> setup = opened(other);
		db.sqlHelper.deleteById(other.getId(), Admin.class);

		assertRejected("500", "commonStr.requestFailed",
				enable(other.getId(), setup.get("setupId"), code(setup.get("key"))));

		// 新增的那一列會換新 id，所以看總數
		assertEquals(1L, db.sqlHelper.findAllCount(Admin.class));
	}

	// ───────────── totpDisable ─────────────

	@Test
	void disableOwnAccountNeedsTheCode() throws Exception {
		String key = controller.authUtils.makeKey();
		Admin me = account("me", key);

		for (String malformed : MALFORMED_CODES) {
			assertRejectedUnchanged("500", "loginStr.backError6", me,
					() -> call(me, () -> controller.totpDisable(me.getId(), malformed)));
		}
		assertRejectedUnchanged("500", "loginStr.backError6", me,
				() -> call(me, () -> controller.totpDisable(me.getId(), wrongCode(key))));

		Map<String, Object> before = row(me);
		assertSuccess(call(me, () -> controller.totpDisable(me.getId(), code(key))));
		assertEquals(Boolean.FALSE, stored(me).getAuth());
		assertTrue("".equals(stored(me).getKey()));
		assertOtherFieldsKept(before, me);
	}

	@Test
	void disableOtherAccountNeedsNoCode() throws Exception {
		for (String code : new String[] { null, "", "abc" }) {
			Admin target = account("target-" + code, controller.authUtils.makeKey());
			Map<String, Object> before = row(target);

			assertSuccess(disable(target.getId(), code));

			assertEquals(Boolean.FALSE, stored(target).getAuth());
			assertTrue("".equals(stored(target).getKey()));
			assertOtherFieldsKept(before, target);
		}
	}

	/** 開啟了卻沒有金鑰的自己：任何碼都不對，也不拿空白金鑰去比對（比對會記一行 ERROR） */
	@Test
	void disableOwnAccountWithABlankKeyIsRejectedQuietly() throws Exception {
		Admin me = account("me", "");

		try (LogCapture log = LogCapture.attach(AuthUtils.class)) {
			for (String blank : new String[] { null, "", "  " }) {
				me.setKey(blank);
				// updateById 會略過 null，要寫進 null 只能整列更新
				db.sqlHelper.updateAllColumnById(me);
				assertEquals(Boolean.TRUE, stored(me).getAuth());

				assertRejectedUnchanged("500", "loginStr.backError6", me,
						() -> call(me, () -> controller.totpDisable(me.getId(), "123456")));
			}
			assertEquals(0, log.messages().size());
		}
	}

	/** 判斷不出是誰送的就當成自己，寧可多要一次碼 */
	@Test
	void disableWithoutIdentityNeedsTheCode() throws Exception {
		String key = controller.authUtils.makeKey();
		Admin target = account("target", key);

		for (Admin unknown : new Admin[] { null, new Admin() }) {
			assertRejectedUnchanged("500", "loginStr.backError6", target,
					() -> call(unknown, () -> controller.totpDisable(target.getId(), null)));
		}
		assertSuccess(call(null, () -> controller.totpDisable(target.getId(), code(key))));
	}

	@Test
	void disableDropsALeftoverSetup() throws Exception {
		Admin target = account("target", controller.authUtils.makeKey());
		String pending = controller.authUtils.makeKey();
		String setupId = setups.open(target.getId(), pending);

		assertSuccess(disable(target.getId(), null));

		assertTrue(setups.key(target.getId(), setupId) == null);
		assertRejectedUnchanged("410", "adminStr.totpLoadFailed", target,
				() -> enable(target.getId(), setupId, code(pending)));
	}

	@Test
	void disableRejectsMissingOrClosedAccounts() throws Exception {
		for (String id : new String[] { null, "", " ", "nope" }) {
			assertRejected("500", "adminStr.totpNotEnabled", disable(id, "123456"));
		}
		// 沒開啟的先擋下，不管是不是自己
		for (Admin closed : new Admin[] { self, other }) {
			assertRejectedUnchanged("500", "adminStr.totpNotEnabled", closed, () -> disable(closed.getId(), null));
		}
		assertEquals(2L, db.sqlHelper.findAllCount(Admin.class));
	}

	// ───────────── 跨端點 ─────────────

	private static AuthUtils fixedKey() {
		return new AuthUtils() {
			@Override
			public String makeKey() {
				return ZERO_KEY;
			}
		};
	}

	@Test
	void zeroCodeFollowsTheWindowWhenEnabling() throws Exception {
		assertEquals(0, new GoogleAuthenticator().getTotpPassword(ZERO_KEY, ZERO_WINDOW * STEP));
		controller.authUtils = fixedKey();
		now.set((ZERO_WINDOW + 2) * STEP);
		String setupId = opened(other).get("setupId");

		assertRejectedUnchanged("500", "loginStr.backError6", other, () -> enable(other.getId(), setupId, "000000"));

		now.set((ZERO_WINDOW + 1) * STEP);
		assertSuccess(enable(other.getId(), setupId, "000000"));
		assertEquals(Boolean.TRUE, stored(other).getAuth());
	}

	@Test
	void zeroCodeFollowsTheWindowWhenDisabling() throws Exception {
		Admin me = account("me", ZERO_KEY);

		for (long window : new long[] { ZERO_WINDOW - 2, ZERO_WINDOW + 2 }) {
			now.set(window * STEP);
			assertRejectedUnchanged("500", "loginStr.backError6", me,
					() -> call(me, () -> controller.totpDisable(me.getId(), "000000")));
		}

		now.set(ZERO_WINDOW * STEP);
		assertSuccess(call(me, () -> controller.totpDisable(me.getId(), "000000")));
		assertEquals(Boolean.FALSE, stored(me).getAuth());
	}

	@Test
	void setupAfterDisableUsesANewKey() {
		Map<String, String> first = opened(other);
		assertSuccess(enable(other.getId(), first.get("setupId"), code(first.get("key"))));
		assertSuccess(disable(other.getId(), null));

		Map<String, String> second = opened(other);
		assertFalse(first.get("key").equals(second.get("key")));
		assertSuccess(enable(other.getId(), second.get("setupId"), code(second.get("key"))));

		assertTrue(second.get("key").equals(stored(other).getKey()));
	}

	// ───────────── 密碼與兩步驗證互不影響 ─────────────

	/** 每次隨機的密碼 */
	private static String newPass() {
		return "Aa1" + UUID.randomUUID();
	}

	private Admin login(String name, String pass) {
		return controller.adminService.login(name, pass);
	}

	@Test
	void changePassIgnoresAuth() throws Exception {
		Admin on = account("on", controller.authUtils.makeKey());
		for (Admin admin : new Admin[] { on, other }) {
			for (Boolean auth : new Boolean[] { false, true, null }) {
				Map<String, Object> before = new HashMap<>(row(admin));
				String pass = newPass();

				assertSuccess(controller.changePassOver(admin.getId(), pass, auth));

				assertNotNull(login(admin.getName(), pass), "新密碼應該可以登入");
				Map<String, Object> after = new HashMap<>(row(admin));
				for (String changed : new String[] { "pass", "update_time" }) {
					assertTrue(before.containsKey(changed), changed);
					before.remove(changed);
					after.remove(changed);
				}
				assertTrue(before.equals(after), admin.getName() + " auth=" + auth + "：只有密碼該變");
			}
		}
	}

	@Test
	void changePassOfAMissingAccountWritesNothing() {
		for (boolean auth : new boolean[] { true, false }) {
			assertSuccess(controller.changePassOver("nope", newPass(), auth));

			assertEquals(2L, db.sqlHelper.findAllCount(Admin.class), "auth=" + auth);
		}
	}

	@Test
	void addOverStoresPasswordOnlyWhenCreating() throws Exception {
		String pass = newPass();
		assertSuccess(controller.addOver(null, "with-pass", false, 0, null, pass));
		assertNotNull(login("with-pass", pass), "新帳號應該可以用這個密碼登入");

		// 空白當作沒帶：建得起來，但不能登入
		for (String blank : new String[] { null, "", "  " }) {
			String name = "no-pass-" + (blank == null ? "null" : blank.length());
			assertSuccess(controller.addOver(null, name, false, 0, null, blank));
			assertEquals(1L, controller.adminService.getCountByName(name));
			assertTrue(login(name, blank) == null, name);
		}

		Object before = row(other).get("pass");
		assertSuccess(controller.addOver(other.getId(), "renamed", false, 0, null, pass));
		assertEquals("renamed", stored(other).getName());
		assertTrue(before.equals(row(other).get("pass")), "編輯不應改到密碼");
	}

	/** 帶了資料庫沒有的 id 時，實際上會新增一列（換新 id），所以密碼要存 */
	@Test
	void addOverWithAnUnknownIdCreatesTheAccountWithItsPassword() {
		String pass = newPass();

		assertSuccess(controller.addOver("nope", "unknown-id", false, 0, null, pass));

		assertTrue(db.sqlHelper.findById("nope", Admin.class) == null);
		assertEquals(3L, db.sqlHelper.findAllCount(Admin.class));
		assertNotNull(login("unknown-id", pass), "新帳號應該可以用這個密碼登入");
	}

	/** 設定時用過的碼不記錄，同一窗內可以馬上拿來關閉；開關都不作廢 creditKey */
	@Test
	void togglingKeepsTheCreditKeyAndDoesNotConsumeTheCode() {
		String creditKey = credits.make(self.getId());
		Map<String, String> setup = opened(self);
		String code = code(setup.get("key"));

		assertSuccess(enable(self.getId(), setup.get("setupId"), code));
		assertTrue(credits.check(creditKey));
		assertSuccess(disable(self.getId(), code));
		assertTrue(credits.check(creditKey));
		assertEquals(Boolean.FALSE, stored(self).getAuth());
	}
}
