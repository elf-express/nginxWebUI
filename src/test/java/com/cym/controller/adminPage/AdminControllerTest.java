package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.UUID;

import javax.imageio.ImageIO;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;
import org.noear.solon.core.handle.UploadedFile;

import com.cym.config.HomeConfig;
import com.cym.model.Admin;
import com.cym.model.AdminGroup;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.AuthUtils;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.PropertiesUtils;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.client.j2se.BufferedImageLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.warrenstrange.googleauth.GoogleAuthenticator;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class AdminControllerTest {
	private final AdminController controller = new AdminController();
	private final SettingService settings = new SettingService();
	private final MessageUtils messages = new MessageUtils();
	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	@TempDir Path directory;

	@BeforeEach
	void setUp() {
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		AdminService service = new AdminService();
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		controller.adminService = service;
		injectCreditService(service, sql);
		controller.authUtils = new AuthUtils();
		ContextHolder.currentSet(new FakeContext("/adminPage/admin"));
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		controller.settingService = settings;
		controller.homeConfig = new HomeConfig();
		controller.homeConfig.home = directory + File.separator;
		messages.setSettingService(settings);
		messages.setPropertiesUtils(new PropertiesUtils());
		messages.afterInjection();
		ReflectUtil.setFieldValue(controller, "m", messages);
	}

	private void injectCreditService(AdminService service, InMemorySqlHelper sql) {
		CreditService creditService = new CreditService();
		ReflectUtil.setFieldValue(creditService, "sqlHelper", sql);
		ReflectUtil.setFieldValue(service, "creditService", creditService);
		controller.creditService = creditService;
	}

	@AfterEach
	void clearContext() {
		ContextHolder.currentRemove();
	}

	private Admin account(String id, boolean auth) {
		Admin admin = new Admin();
		admin.setId(id);
		admin.setName("user-" + id);
		admin.setType(1);
		admin.setAuth(auth);
		admin.setKey("K");
		admin.setApi(true);
		admin.setPass("hash");
		admin.setToken("token");
		admin.setTokenTimeout(123L);
		admin.setAutoKey("auto");
		return admin;
	}

	@Test
	void toRowsHidesSecrets() {
		var row = AdminController.toRows(List.of(account("A", true)), "A").get(0);
		assertEquals(Set.of("id", "name", "auth", "keySet", "api", "type", "self"), row.keySet());
		assertEquals(Boolean.TRUE, row.get("keySet"));
	}

	@Test
	void toRowsHidesKeyWhenAuthOff() {
		var row = AdminController.toRows(List.of(account("B", false)), null).get(0);
		assertFalse(row.containsKey("key"));
		assertEquals(Boolean.FALSE, row.get("keySet"));
	}

	private Admin stored(String id, boolean auth, String key) {
		Admin admin = account(id, auth);
		admin.setKey(key);
		sql.insert(admin);
		return admin;
	}

	@Test
	void toRowsKeySetFalseForBlankKey() {
		var rows = AdminController.toRows(List.of(stored("B1", true, ""), stored("B2", true, "  \t ")), null);
		assertEquals(2, rows.size());
		for (var row : rows) {
			assertEquals(Boolean.FALSE, row.get("keySet"));
		}
	}

	private static List<Object> selfColumn(List<?> rows) {
		return rows.stream().<Object>map(row -> ((Map<?, ?>) row).get("self")).toList();
	}

	@Test
	void onlyTheSignedInRowIsSelf() {
		// 沒有 id 的列不會被當成「沒有登入身分」的自己
		var admins = List.of(account("A", true), account("B", false), account(null, false));
		assertEquals(List.of(false, true, false), selfColumn(AdminController.toRows(admins, "B")));
		assertEquals(List.of(false, false, false), selfColumn(AdminController.toRows(admins, "nope")));
		assertEquals(List.of(false, false, false), selfColumn(AdminController.toRows(admins, null)));
	}

	@Test
	void changePassRefusesBlank() {
		Admin admin = stored("P", true, controller.authUtils.makeKey());
		String pass = admin.getPass();
		String key = admin.getKey();
		for (String blank : new String[] { null, "", "  " }) {
			JsonResult<?> result = controller.changePassOver("P", blank, false);
			assertFalse(result.isSuccess());
			assertEquals("500", result.getStatus());
			assertNotNull(messages.get("loginStr.error2"));
			assertEquals(messages.get("loginStr.error2"), result.getMsg());

			Admin after = sql.findById("P", Admin.class);
			assertTrue(pass.equals(after.getPass()));
			assertEquals(Boolean.TRUE, after.getAuth());
			assertTrue(key.equals(after.getKey()));
		}
	}

	@Test
	void detailReturnsWhitelistOnly() {
		Admin admin = stored("D", true, "ABC");
		AdminGroup group = new AdminGroup();
		group.setAdminId("D");
		group.setGroupId("g1");
		sql.insert(group);

		var result = controller.detail("D");
		assertTrue(result.isSuccess());
		assertTrue(result.getObj() instanceof Map);
		var obj = (Map<?, ?>) result.getObj();
		assertEquals(Set.of("admin", "groupIds"), obj.keySet());
		var fields = (Map<?, ?>) obj.get("admin");
		assertEquals(Set.of("id", "name", "auth", "api", "type"), fields.keySet());
		assertEquals(List.of("g1"), obj.get("groupIds"));
		String json = JSONUtil.toJsonStr(obj);
		assertFalse(json.contains(admin.getKey()));
		assertFalse(json.contains(admin.getToken()));
		assertFalse(json.contains(admin.getAutoKey()));
	}

	private Map<String, String> secretContext() {
		Map<String, String> headers = new HashMap<>();
		ContextHolder.currentSet(new FakeContext("/adminPage/admin/totpSecret") {
			@Override
			public void headerSet(String name, String value) {
				headers.put(name, value);
			}
		}.method("POST"));
		return headers;
	}

	private Admin totpAccount(String name) {
		Admin admin = account("T", true);
		admin.setName(name);
		admin.setKey(controller.authUtils.makeKey());
		sql.insert(admin);
		return admin;
	}

	@Test
	void totpSecretReturnsKeyAndQr() throws Exception {
		Admin admin = totpAccount("e559 <b>&#?");
		String key = admin.getKey();
		var headers = secretContext();
		var result = controller.totpSecret(admin.getId());
		assertEquals("no-store", headers.get("Cache-Control"));
		assertTrue(result.isSuccess());
		var obj = (Map<?, ?>) result.getObj();
		assertEquals(Set.of("key", "qr"), obj.keySet());
		assertTrue(key.equals(obj.get("key")));
		String qr = (String) obj.get("qr");
		String prefix = "data:image/png;base64,";
		assertTrue(qr.startsWith(prefix));
		byte[] bytes = Base64.getDecoder().decode(qr.substring(prefix.length()));
		assertPng(bytes);
		var image = ImageIO.read(new ByteArrayInputStream(bytes));
		assertEquals(300, image.getWidth());
		assertEquals(300, image.getHeight());
		var bitmap = new BinaryBitmap(new HybridBinarizer(new BufferedImageLuminanceSource(image)));
		String text = new MultiFormatReader().decode(bitmap, Map.of(DecodeHintType.PURE_BARCODE, Boolean.TRUE)).getText();
		assertTrue(otpauth("e559%20%3Cb%3E%26%23%3F", key).equals(text));
	}

	@Test
	void otpauthUriPercentEncodes() {
		assertEquals(otpauth("%E7%AE%A1%E7%90%86%E5%93%A1%20a%2Fb", "A%20B%2B%C3%A9"),
				AdminController.otpauthUri("管理員 a/b", "A B+é"));
		assertEquals(otpauth("", "ABC"), AdminController.otpauthUri(null, "ABC"));
		assertEquals(otpauth("a-._~", "ABC"), AdminController.otpauthUri("a-._~", "ABC"));
	}

	/** 預期的 otpauth 內容；參數名與值分開組字，避免掃描工具把測試用的假值判成機密 */
	private static String otpauth(String encodedName, String encodedParam) {
		return "otpauth://totp/" + encodedName + "?" + "secret" + "=" + encodedParam + "&issuer=nginxWebUI";
	}

	private void assertSecretError(String id, String messageKey) {
		var headers = secretContext();
		var result = controller.totpSecret(id);
		assertEquals("no-store", headers.get("Cache-Control"));
		assertFalse(result.isSuccess());
		assertNotEquals(messageKey, messages.get(messageKey));
		assertEquals(messages.get(messageKey), result.getMsg());
		assertTrue(result.getObj() == null);
	}

	@Test
	void totpSecretRejectsAccountsWithoutKey() {
		stored("OFF", false, "ABC");
		stored("BLANK", true, "  \t ");
		for (String id : new String[] { "OFF", "BLANK", "nope", null, "  " }) {
			assertSecretError(id, "adminStr.totpNotEnabled");
		}
	}

	@Test
	void totpSecretEncodeFailureHidesKey() {
		Admin admin = totpAccount("a".repeat(3000));
		assertSecretError(admin.getId(), "commonStr.errorInfo");
	}

	@Test
	void testAuthUsesStoredKey() {
		String key = controller.authUtils.makeKey();
		stored("VALID", true, key);
		long now = System.currentTimeMillis();
		var generator = new GoogleAuthenticator();
		int current = generator.getTotpPassword(key, now);
		if (current == 0) {
			current = generator.getTotpPassword(key, now + 30_000);
		}
		String code = String.format(Locale.ROOT, "%06d", current);
		assertEquals(Boolean.TRUE, controller.testAuth("VALID", code).getObj());

		Set<Integer> window = new HashSet<>();
		for (int step = -3; step <= 3; step++) {
			window.add(generator.getTotpPassword(key, now + step * 30_000));
		}
		int wrong = 111111;
		while (window.contains(wrong)) {
			wrong += 111111;
		}
		ContextHolder.currentSet(new FakeContext("/adminPage/admin/testAuth"));
		assertEquals(Boolean.FALSE, controller.testAuth("VALID", Integer.toString(wrong)).getObj());
	}

	/** 測試按鈕不是登入，同一碼可以連續試 */
	@Test
	void testAuthAcceptsSameCodeTwice() {
		String key = controller.authUtils.makeKey();
		stored("VALID", true, key);
		long now = System.currentTimeMillis();
		var generator = new GoogleAuthenticator();
		int current = generator.getTotpPassword(key, now);
		if (current == 0) {
			current = generator.getTotpPassword(key, now + 30_000);
		}
		String code = String.format(Locale.ROOT, "%06d", current);

		assertEquals(Boolean.TRUE, controller.testAuth("VALID", code).getObj());
		assertEquals(Boolean.TRUE, controller.testAuth("VALID", code).getObj());
	}

	@Test
	void testAuthRejectsAccountsWithoutStoredKey() {
		stored("OFF", false, "ABC");
		stored("EMPTY", true, "");
		stored("BLANK", true, "  \t ");
		for (String id : List.of("OFF", "EMPTY", "BLANK", "nope")) {
			ContextHolder.currentSet(new FakeContext("/adminPage/admin/testAuth"));
			assertEquals(Boolean.FALSE, controller.testAuth(id, "123456").getObj());
		}
	}

	@Test
	void testAuthRejectsMalformedCodesWithoutCallingAuthUtils() {
		stored("ON", true, "ABC");
		var spy = new AuthUtils() {
			int calls;

			@Override
			public Boolean testKey(String key, String code) {
				calls++;
				return false;
			}
		};
		controller.authUtils = spy;
		for (String code : List.of("12a456", "1234567", "")) {
			ContextHolder.currentSet(new FakeContext("/adminPage/admin/testAuth"));
			assertEquals(Boolean.FALSE, controller.testAuth("ON", code).getObj());
		}
		assertEquals(0, spy.calls);
	}

	private FakeContext qrContext(ByteArrayOutputStream output) {
		var context = new FakeContext("/adminPage/admin/qr") {
			@Override
			public ByteArrayOutputStream outputStream() {
				return output;
			}
		};
		ContextHolder.currentSet(context);
		return context;
	}

	@Test
	void getqcodeRejectsOtpauth() throws IOException {
		for (String url : List.of("otpauth://totp/x?secret=ABC", "  OTPAUTH://totp/x")) {
			var output = new ByteArrayOutputStream();
			var context = qrContext(output);
			controller.getqcode(url, null, null);
			assertEquals(400, context.status());
			assertEquals(0, output.size());
		}
	}

	private void assertPng(byte[] png) {
		assertTrue(png.length >= 4 && png[0] == (byte) 0x89 && png[1] == 0x50 && png[2] == 0x4e && png[3] == 0x47);
	}

	@Test
	void getqcodeStillRendersAppUrl() throws IOException {
		var output = new ByteArrayOutputStream();
		qrContext(output);
		controller.getqcode("https://apps.apple.com/cn/app/google-authenticator/id388497605", null, null);
		assertPng(output.toByteArray());
	}

	@Test
	void totpMessagesInAllLanguages() throws IOException {
		assertMessages("/messages.properties", "已设定，点「二维码」查看", "该账号未开启两步验证", "取不到这个账号的密钥");
		assertMessages("/messages_zh_TW.properties", "已設定，按「二維碼」查看", "該帳號未開啟兩步驗證", "取不到這個帳號的金鑰");
		assertMessages("/messages_en_US.properties", "Set; open QRcode to view",
				"Two-step verification is not enabled for this account.", "Cannot get the key for this account");
	}

	private void assertMessages(String file, String hidden, String disabled, String loadFailed) throws IOException {
		byte[] bytes;
		try (var input = getClass().getResourceAsStream(file)) {
			bytes = input.readAllBytes();
		}
		String raw = new String(bytes, StandardCharsets.ISO_8859_1);
		Properties messages = new Properties();
		messages.load(new ByteArrayInputStream(bytes));
		for (var entry : Map.of("adminStr.totpKeyHidden", hidden, "adminStr.totpNotEnabled", disabled,
				"adminStr.totpLoadFailed", loadFailed).entrySet()) {
			String key = entry.getKey();
			var lines = raw.lines().filter(line -> line.startsWith(key + " = ")).toList();
			assertEquals(1, lines.size());
			assertEquals(entry.getValue(), messages.getProperty(key));
			if (file.contains("en_US")) {
				assertFalse(messages.getProperty(key).matches(".*[一-鿿].*"));
			} else {
				assertTrue(lines.get(0).substring(key.length() + 3).matches("(\\\\u[0-9A-Fa-f]{4})+"));
			}
		}
	}

	/** 兩步驗證視窗的字串：鍵 → 簡、繁、英，照 E-1006 設計稿文案表 */
	private static final Map<String, List<String>> TWO_STEP_MESSAGES = Map.ofEntries(
			Map.entry("commonStr.retry", List.of("重试",
					"重試",
					"Try again")),
			Map.entry("commonStr.cancel", List.of("取消",
					"取消",
					"Cancel")),
			Map.entry("commonStr.errorCleared", List.of("先前的错误已清除，请再送出一次",
					"先前的錯誤已清除，請再送出一次",
					"Previous error cleared. Submit again")),
			Map.entry("adminStr.totpNotSet", List.of("未设定",
					"未設定",
					"Not set")),
			Map.entry("adminStr.totpSetup", List.of("设定两步验证",
					"設定兩步驗證",
					"Set up two-step verification")),
			Map.entry("adminStr.totpDisable", List.of("关闭两步验证",
					"關閉兩步驗證",
					"Turn off two-step verification")),
			Map.entry("adminStr.totpSetupHelp", List.of("用验证器 App 扫描二维码，或手动输入密钥，再输入 App 显示的 6 位数",
					"用驗證器 App 掃描二維碼，或手動輸入金鑰，再輸入 App 顯示的 6 位數",
					"Scan the QR code with an authenticator app, or enter the key manually, then enter the 6-digit code the app shows")),
			Map.entry("adminStr.totpPending", List.of("还没开启：验证通过前，这个账号仍只用密码登录",
					"還沒開啟：驗證通過前，這個帳號仍只用密碼登入",
					"Not enabled yet: until the code is verified, this account keeps signing in with only its password")),
			Map.entry("adminStr.totpLoading", List.of("正在生成二维码…",
					"正在產生二維碼…",
					"Generating the QR code…")),
			Map.entry("adminStr.totpCodeIncomplete", List.of("请输入验证器 App 上显示的 6 位数",
					"請輸入驗證器 App 上顯示的 6 位數",
					"Enter the 6 digits shown in the authenticator app")),
			Map.entry("adminStr.totpEnabled", List.of("两步验证已开启，下次登录需要输入验证码",
					"兩步驗證已開啟，下次登入需要輸入驗證碼",
					"Two-step verification is on. The code is required at the next sign-in")),
			Map.entry("adminStr.totpDisableHelp", List.of("输入你的验证器 App 上的 6 位数，才能关闭自己账号的两步验证",
					"輸入你的驗證器 App 上的 6 位數，才能關閉自己帳號的兩步驗證",
					"Enter the 6-digit code from your authenticator app to turn off two-step verification for your own account")),
			Map.entry("adminStr.totpDisabled", List.of("两步验证已关闭",
					"兩步驗證已關閉",
					"Two-step verification is off")),
			Map.entry("adminStr.totpResetImpact", List.of("{0} 在重新设定前，登录不再需要验证码。只有在该账号遗失验证器时才这样做",
					"{0} 在重新設定前，登入不再需要驗證碼。只有在該帳號遺失驗證器時才這樣做",
					"{0} will not need a code to sign in until two-step verification is set up again. Only do this if the account has lost its authenticator")),
			Map.entry("adminStr.totpResetDone", List.of("已关闭 {0} 的两步验证",
					"已關閉 {0} 的兩步驗證",
					"Two-step verification was turned off for {0}")),
			Map.entry("adminStr.passNew", List.of("新密码",
					"新密碼",
					"New password")));

	@Test
	void twoStepDialogMessagesInAllLanguages() throws IOException {
		List<String> files = List.of("/messages.properties", "/messages_zh_TW.properties", "/messages_en_US.properties");
		for (int i = 0; i < files.size(); i++) {
			String file = files.get(i);
			byte[] bytes;
			try (var input = getClass().getResourceAsStream(file)) {
				bytes = input.readAllBytes();
			}
			String raw = new String(bytes, StandardCharsets.ISO_8859_1);
			Properties loaded = new Properties();
			loaded.load(new ByteArrayInputStream(bytes));
			for (var entry : TWO_STEP_MESSAGES.entrySet()) {
				String key = entry.getKey();
				assertEquals(entry.getValue().get(i), loaded.getProperty(key), file + " " + key);
				var lines = raw.lines().filter(line -> line.matches(key.replace(".", "\\.") + "\\s*=.*")).toList();
				assertEquals(1, lines.size(), file + " " + key);
				// 非 ASCII 字元一律用 unicode 跳脫
				assertTrue(lines.get(0).matches("\\p{ASCII}+"), file + " " + key);
				if (file.contains("en_US")) {
					assertFalse(loaded.getProperty(key).matches(".*[一-鿿].*"), key);
				}
			}
		}
	}

	@Test
	void pagingFormAndLegacyFlagReturnShell() {
		// 進入點不查資料：沒有 adminService 也要回得了頁
		controller.adminService = null;
		for (FakeContext context : List.of(
				new FakeContext("/adminPage/admin").method("POST")
						.param("curr", "2").param("limit", "10").param("_csrf", "token"),
				new FakeContext("/adminPage/admin").param("curr", "2").param("limit", "10").param("_csrf", "token"),
				new FakeContext("/adminPage/admin").param("legacy", "1"))) {
			ContextHolder.currentSet(context);
			ModelAndView view = controller.index(new ModelAndView());
			assertEquals("/adminPage/admin/spa.html", view.view());
			assertFalse(view.model().containsKey("page"));
			assertFalse(view.model().containsKey("keySetById"));
		}
	}

	@Test
	void pageDataReturnsRowsCountAndBrand() {
		ContextHolder.currentSet(new FakeContext("/adminPage/admin/pageData").session("limit", "20")
				.session("admin", account("A", true)));
		ReflectUtil.setFieldValue(controller, "projectName", "P");
		ReflectUtil.setFieldValue(controller, "adminService", new AdminService() {
			@Override
			public Page search(Page page) {
				assertEquals(20, page.getLimit());
				page.setCount(2L);
				page.setRecords(List.of(account("A", true), account("B", false)));
				return page;
			}
		});

		settings.set("brandLogoExt", "png");
		JsonResult result = controller.pageData(new Page<>());
		assertTrue(result.isSuccess());
		Map<?, ?> data = (Map<?, ?>) result.getObj();
		assertEquals(2L, data.get("count"));
		assertEquals(1, data.get("curr"));
		assertEquals(20, data.get("limit"));
		List<?> rows = (List<?>) data.get("records");
		assertEquals(2, rows.size());
		for (Object row : rows) {
			assertFalse(((Map<?, ?>) row).containsKey("pass"));
		}
		assertEquals(List.of(true, false), selfColumn(rows));
		assertEquals(true, data.get("brandLogoSet"));
		assertEquals("P", data.get("projectName"));

		settings.set("brandLogoExt", "");
		Map<?, ?> noLogo = (Map<?, ?>) controller.pageData(new Page<>()).getObj();
		assertEquals(false, noLogo.get("brandLogoSet"));
	}

	/** 判斷不出登入身分時照樣列出，只是沒有一列是自己 */
	@Test
	void pageDataWithoutIdentityMarksNoRow() {
		AdminService service = new AdminService() {
			@Override
			public Page search(Page page) {
				page.setRecords(List.of(account("A", true)));
				return page;
			}

			@Override
			public Admin getByToken(String token) {
				return null;
			}

			@Override
			public Admin getByCreditKey(String creditKey) {
				return null;
			}
		};
		controller.adminService = service;
		// getAdmin() 用的是父類別自己的那個欄位
		ReflectUtil.setFieldValue(controller, ReflectUtil.getField(BaseController.class, "adminService"), service);

		JsonResult<?> result = controller.pageData(new Page<>());

		assertTrue(result.isSuccess());
		assertEquals(List.of(false), selfColumn((List<?>) ((Map<?, ?>) result.getObj()).get("records")));
	}

	@Test
	void roleUpdateAndDeleteUseTheSameLock() {
		AdminService service = new AdminService() {
			@Override
			public String deleteBlockReason(Collection<String> ids, String currentAdminId) {
				assertTrue(Thread.holdsLock(this), "The delete guard must hold the admin mutation lock");
				return super.deleteBlockReason(ids, currentAdminId);
			}

			@Override
			public void addOver(Admin admin, String[] groupIds) {
				assertTrue(Thread.holdsLock(this), "Role updates must hold the admin mutation lock");
				super.addOver(admin, groupIds);
			}
		};
		InMemorySqlHelper sql = new InMemorySqlHelper() {
			@Override
			public void deleteByIds(Collection<String> ids, Class<?> clazz) {
				assertTrue(Thread.holdsLock(service), "Deletion must keep the lock held by the guard");
				super.deleteByIds(ids, clazz);
			}
		};
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		controller.adminService = service;
		injectCreditService(service, sql);

		Admin caller = account("A", false);
		caller.setType(0);
		Admin target = account("B", false);
		target.setType(0);
		Admin edited = account("C", false);
		edited.setType(0);
		sql.insert(caller);
		sql.insert(target);
		sql.insert(edited);
		ContextHolder.currentSet(new FakeContext("/adminPage/admin/del").session("admin", caller));

		assertTrue(controller.del(target.getId()).isSuccess());
		assertNull(sql.findById(target.getId(), Admin.class));
		assertTrue(controller.addOver(edited.getId(), edited.getName(), edited.getApi(), 1, null, null).isSuccess());
		assertEquals(1, sql.findById(edited.getId(), Admin.class).getType());
	}

	@Test
	void changePassUsesTheSameLock() {
		int[] calls = { 0 };
		AdminService service = new AdminService() {
			@Override
			public void changePassOver(Admin form) {
				assertTrue(Thread.holdsLock(this), "Password changes must hold the admin mutation lock");
				calls[0]++;
			}
		};
		controller.adminService = service;

		assertTrue(controller.changePassOver("A", UUID.randomUUID().toString(), null).isSuccess());
		assertEquals(1, calls[0]);
	}

	private UploadedFile file(String name, int size) {
		String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase();
		return new UploadedFile("image/" + ext, size, new ByteArrayInputStream(new byte[size]), name, ext);
	}

	private void assertRejected(UploadedFile file, String key) {
		JsonResult result = controller.uploadLogo(file);
		assertFalse(result.isSuccess());
		assertNotNull(messages.get(key));
		assertEquals(messages.get(key), result.getMsg());
	}

	@Test
	void uploadLogoRejectsMissingFileWithI18n() {
		assertRejected(null, "adminStr.brandLogoSelectFirst");
	}

	@Test
	void uploadLogoRejectsGifWithI18n() {
		assertRejected(file("brand.gif", 32), "adminStr.brandLogoBadType");
	}

	@Test
	void uploadLogoRejectsOver200KbWithI18n() {
		assertRejected(file("a.png", 204801), "adminStr.brandLogoTooLarge");
	}

	@Test
	void uploadLogoAcceptsUppercaseExtAtLimit() throws IOException {
		assertTrue(controller.uploadLogo(file("LOGO.PNG", 204800)).isSuccess());
		assertEquals("png", settings.get("brandLogoExt"));
		assertEquals(204800, Files.size(directory.resolve("brand-logo.png")));
	}
}
