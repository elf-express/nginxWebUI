package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.AdminCsrfGuard;
import com.cym.config.AppFilter;
import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.HaPeerService;
import com.cym.service.HaRequestService;
import com.cym.service.SettingService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.util.ReflectUtil;

/** E-1004：request、cancelRequest、confirm、invite、withdraw、accept 六個端點誰能呼叫。請求先過真的 AppFilter，服務只記下被呼叫的參數 */
class HaControllerRequestTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String BASE = "/adminPage/remote/ha/";
	private static final String CSRF = "csrf-1004";
	private static final String CREDIT_KEY = "credit-1004";
	private static final String SOURCE = "192.0.2.12";

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final MessageUtils messages = TestMessages.load();
	private final AppFilter filter = new AppFilter();
	private final HaController controller = new HaController();
	private final Admin superAdmin = new Admin();
	private final Admin limitedAdmin = new Admin();
	private final List<String> calls = new ArrayList<>();
	private HaRequestService.Result result = new HaRequestService.Result(null, null, Map.of());
	private String refusal;
	/** accept 收到的主 IP、備 IP、VIP，照順序 */
	private List<String> acceptedIps;
	private String acceptedKey;
	/** 控制器最近一次的回傳；拒絕時由框架輸出，FakeContext 沒有這一段 */
	private JsonResult<?> returned;
	private final HaRequestService requests = new HaRequestService() {
		@Override
		public Result request(String primaryIp, String standbyIp, String vip, String protocol, int port) {
			calls.add("request " + primaryIp + " " + standbyIp + " " + vip + " " + protocol + " " + port);
			return result;
		}

		@Override
		public Result cancel() {
			calls.add("cancel");
			return result;
		}

		@Override
		public Result confirm(String primaryIp, String standbyIp, String vip) {
			calls.add("confirm " + primaryIp + " " + standbyIp + " " + vip);
			return result;
		}

		@Override
		public Result accept(String id, String primaryIp, String standbyIp, String vip, String key, String sourceIp) {
			calls.add("accept " + id + " " + sourceIp);
			acceptedIps = Arrays.asList(primaryIp, standbyIp, vip);
			acceptedKey = key;
			return result;
		}

		@Override
		public String phase() {
			return "pending";
		}

		@Override
		public InviteReply invite(String id, String version, String protocol, String port, String primaryIp, String standbyIp,
				String vip, String sourceIp) {
			calls.add("invite " + id + " " + sourceIp);
			return new InviteReply(refusal, sourceIp);
		}

		@Override
		public void withdraw(String id, String sourceIp) {
			calls.add("withdraw " + id + " " + sourceIp);
		}
	};

	@BeforeEach
	void setUp() {
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		messages.setSettingService(settings);
		CreditService credits = new CreditService();
		ReflectUtil.setFieldValue(credits, "sqlHelper", sql);
		AdminService admins = new AdminService();
		ReflectUtil.setFieldValue(admins, "sqlHelper", sql);
		ReflectUtil.setFieldValue(admins, "creditService", credits);
		ReflectUtil.setFieldValue(filter, "settingService", settings);
		ReflectUtil.setFieldValue(filter, "m", messages);
		ReflectUtil.setFieldValue(filter, "creditService", credits);
		ReflectUtil.setFieldValue(filter, "adminService", admins);
		ReflectUtil.setFieldValue(filter, "sqlHelper", sql);
		ReflectUtil.setFieldValue(filter, "projectName", "nginxWebUI");
		ReflectUtil.setFieldValue(controller, "adminService", admins);
		ReflectUtil.setFieldValue(controller, "m", messages);
		controller.haRequestService = requests;
		ReflectUtil.setFieldValue(filter, "haPeerService", new HaPeerService());

		superAdmin.setType(0);
		limitedAdmin.setType(1);
		sql.insertOrUpdate(superAdmin);
		sql.insertOrUpdate(limitedAdmin);
		Credit credit = new Credit();
		credit.setKey(CREDIT_KEY);
		credit.setAdminId(superAdmin.getId());
		credit.setExpireTime(Long.MAX_VALUE);
		sql.insertOrUpdate(credit);
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	@Test
	void superAdminSession_sendsAndCancels() throws Throwable {
		FakeContext context = form(loggedIn("request", superAdmin));
		call(context);
		assertEquals(List.of("request 192.0.2.11 192.0.2.12 192.0.2.100 http 8080"), calls);
		assertEquals(JSON.readTree("{\"success\":true,\"status\":\"200\",\"msg\":null,\"obj\":{\"fields\":{},\"phase\":\"pending\"}}"),
				JSON.readTree(context.outputText()));

		context = loggedIn("cancelRequest", superAdmin);
		call(context);
		assertEquals("cancel", calls.get(1));
		assertTrue(JSON.readTree(context.outputText()).path("success").booleanValue());
	}

	@Test
	void protocolAndPort_comeFromThePageAddress() throws Throwable {
		for (Map.Entry<String, String> entry : Map.of("http://192.0.2.11:12300", "http 12300", "http://192.0.2.11", "http 80",
				"https://192.0.2.11", "https 443", "https://my_node:8443", "https 8443").entrySet()) {
			calls.clear();
			call(form(loggedIn("request", superAdmin)).url(entry.getKey() + BASE + "request").header("X-Forwarded-Proto", "ftp")
					.header("X-Forwarded-Port", "1").header("X-Forwarded-Host", "evil:2"));
			assertEquals(List.of("request 192.0.2.11 192.0.2.12 192.0.2.100 " + entry.getValue()), calls, entry.getKey());
		}
	}

	@Test
	void failure_hasMessageFieldsAndPhase() throws Throwable {
		result = new HaRequestService.Result("remoteStr.haUnreachable", "192.0.2.12:8080", Map.of("standbyIp", "x"));
		String msg = messages.get("remoteStr.haUnreachable").replace("{0}", "192.0.2.12:8080");
		for (String action : List.of("request", "cancelRequest", "confirm")) {
			FakeContext context = form(loggedIn(action, superAdmin));
			call(context);
			JsonNode json = JSON.readTree(context.outputText());
			assertFalse(json.path("success").booleanValue());
			assertEquals(msg, json.path("msg").textValue());
			assertEquals(JSON.readTree("{\"fields\":{\"standbyIp\":\"x\"},\"phase\":\"pending\"}"), json.get("obj"));
		}
	}

	@Test
	void onlyASuperAdminSessionMaySendOrCancel() throws Throwable {
		for (String action : List.of("request", "cancelRequest", "confirm")) {
			assertDenied(form(loggedIn(action, limitedAdmin)), "受限帳號");
			assertDenied(form(anonymous(action)).param("creditKey", CREDIT_KEY), "只帶 creditKey");
			assertDenied(form(anonymous(action)).param("creditKey", CREDIT_KEY).session("admin", superAdmin), "沒有登入的 session");
			assertDenied(form(loggedIn(action, limitedAdmin)).param("creditKey", CREDIT_KEY), "受限帳號帶超管的 creditKey");

			FakeContext noToken = form(anonymous(action)).session("isLogin", true).session("admin", superAdmin);
			call(noToken);
			assertEquals(403, noToken.status(), "沒有 CSRF token");

			// 有效的 creditKey 會略過 CSRF 檢查，所以超管的 session 另外帶了它也不收
			assertDenied(form(anonymous(action)).session("isLogin", true).session("admin", superAdmin).param("creditKey", CREDIT_KEY),
					"用 creditKey 略過 CSRF");
			assertDenied(form(loggedIn(action, superAdmin)).param("creditKey", ""), "空的 creditKey");

			FakeContext noLogin = form(anonymous(action));
			call(noLogin);
			assertEquals("/adminPage/login", noLogin.redirectUrl());

			FakeContext get = form(loggedIn(action, superAdmin)).method("GET");
			call(get);
			assertEquals(405, get.status());

			FakeContext pairKey = form(anonymous(action)).param("haKey", "k");
			call(pairKey);
			assertEquals("/adminPage/login", pairKey.redirectUrl(), "主備授權不能代替登入");
			assertEquals(List.of(), calls, action + " 被拒絕時不可以呼叫到服務");
		}
		// 對照：同一組參數換成超管登入就會呼叫到
		call(form(loggedIn("confirm", superAdmin)));
		assertEquals(List.of("confirm 192.0.2.11 192.0.2.12 192.0.2.100"), calls);
	}

	@Test
	void accept_returnsTheReasonAndTheFieldNamesOnly() throws Throwable {
		String key = UUID.randomUUID().toString();
		FakeContext context = form(anonymous("accept")).param("id", "1").param("key", key);
		call(context);
		assertEquals(List.of("accept 1 " + SOURCE), calls);
		assertEquals(List.of("192.0.2.11", "192.0.2.12", "192.0.2.100"), acceptedIps);
		assertTrue(key.equals(acceptedKey));
		assertEquals(JSON.readTree("{\"success\":true,\"status\":\"200\",\"msg\":null,\"obj\":{\"reason\":null,\"fields\":[],"
				+ "\"seenIp\":\"" + SOURCE + "\"}}"), JSON.readTree(context.outputText()));

		// 欄位的訊息是第一台的語言，第二台要自己翻譯，所以只回欄位名稱
		result = new HaRequestService.Result("remoteStr.haMismatchSummary", null, Map.of("vip", "x"));
		context = form(anonymous("accept")).param("id", "1").param("key", key);
		call(context);
		assertEquals(JSON.readTree("{\"success\":false,\"status\":\"500\",\"msg\":null,\"obj\":{\"reason\":"
				+ "\"remoteStr.haMismatchSummary\",\"fields\":[\"vip\"],\"seenIp\":\"" + SOURCE + "\"}}"),
				JSON.readTree(context.outputText()));
	}

	@Test
	void peerEndpoints_needNoLoginButOnlyTakePost() throws Throwable {
		for (String action : List.of("invite", "withdraw", "accept")) {
			calls.clear();
			FakeContext post = anonymous(action).param("id", "1");
			call(post);
			assertEquals(List.of(action + " 1 " + SOURCE), calls);
			assertNull(post.redirectUrl());
			assertTrue(JSON.readTree(post.outputText()).path("success").booleanValue());

			for (String method : List.of("GET", "HEAD", "PUT", "DELETE")) {
				FakeContext other = anonymous(action).param("id", "1").method(method);
				call(other);
				assertEquals(405, other.status(), method);
			}
			assertEquals(1, calls.size());
		}
	}

	@Test
	void otherHaEndpoints_stillNeedLogin() throws Throwable {
		for (String path : List.of("status", "host", "apply", "release", "invite2", "invite/x", "accept2", "request", "cancelRequest",
				"confirm")) {
			FakeContext context = anonymous(path);
			call(context);
			assertEquals("/adminPage/login", context.redirectUrl(), path);
		}
		assertEquals(List.of(), calls);
	}

	@Test
	void peerEndpoints_useTheSocketAddressOnly() throws Throwable {
		for (String action : List.of("invite", "withdraw", "accept")) {
			calls.clear();
			call(anonymous(action).param("id", "1").param("sourceIp", "192.0.2.11").header("X-Forwarded-For", "192.0.2.11")
					.header("X-Real-IP", "192.0.2.11").header("Forwarded", "for=192.0.2.11"));
			assertEquals(List.of(action + " 1 " + SOURCE), calls);
		}
	}

	@Test
	void peerEndpoints_stayLocalWhenViewingARemoteNode() throws Throwable {
		call(loggedIn("invite", superAdmin).param("id", "1").session("localType", "remote"));
		assertEquals(List.of("invite 1 " + SOURCE), calls);
	}

	@Test
	void refusedInvite_onlyReturnsTheReasonAndTheSeenAddress() throws Throwable {
		refusal = "remoteStr.haUsed";
		FakeContext context = anonymous("invite").param("id", "1");
		call(context);
		assertEquals(JSON.readTree("{\"success\":false,\"status\":\"500\",\"msg\":null,\"obj\":{\"reason\":\"remoteStr.haUsed\","
				+ "\"seenIp\":\"" + SOURCE + "\"}}"), JSON.readTree(context.outputText()));
	}

	/** 先過 AppFilter，放行了才到控制器 */
	private void call(FakeContext context) throws Throwable {
		returned = null;
		ContextHolder.currentSet(context);
		filter.doFilter(context, c -> {
			String id = c.param("id");
			String primaryIp = c.param("primaryIp");
			String standbyIp = c.param("standbyIp");
			String vip = c.param("vip");
			returned = switch (c.path().substring(BASE.length())) {
				case "request" -> controller.request(primaryIp, standbyIp, vip);
				case "cancelRequest" -> controller.cancelRequest();
				case "confirm" -> controller.confirm(primaryIp, standbyIp, vip);
				case "accept" -> controller.accept(id, primaryIp, standbyIp, vip, c.param("key"));
				case "invite" -> controller.invite(id, null, null, null, primaryIp, standbyIp, vip);
				case "withdraw" -> controller.withdraw(id);
				default -> throw new AssertionError(c.path());
			};
		});
	}

	private void assertDenied(FakeContext context, String reason) throws Throwable {
		call(context);
		assertFalse(returned.isSuccess(), reason);
		assertEquals(messages.get(context.path().endsWith("/confirm") ? "remoteStr.haConfirmPermission" : "remoteStr.haPermission"),
				returned.getMsg(), reason);
		assertNull(returned.getObj(), reason);
	}

	private static FakeContext anonymous(String action) {
		return new FakeContext(BASE + action) {
			@Override
			public String remoteIp() {
				return SOURCE;
			}
		}.method("POST");
	}

	private static FakeContext loggedIn(String action, Admin admin) {
		return anonymous(action).session("isLogin", true).session("admin", admin).session(AdminCsrfGuard.SESSION_KEY, CSRF)
				.header(AdminCsrfGuard.HEADER, CSRF);
	}

	private static FakeContext form(FakeContext context) {
		return context.param("primaryIp", "192.0.2.11").param("standbyIp", "192.0.2.12").param("vip", "192.0.2.100");
	}
}
