package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import com.cym.config.HomeConfig;
import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.service.ServerCertFiles;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.service.UploadTicketService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.PemFixtures;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-846：後台 addOver 擋下通過格式檢查、但產生設定時會被略過的轉址埠。 */
class ServerControllerRewriteListenTest {
	private static final String KEY = "serverStr.rewriteListenInvalid";

	@TempDir Path tmp;
	private Path home;
	private final UploadTicketService tickets = new UploadTicketService();
	private InMemorySqlHelper sql;
	private MessageUtils m;
	private ServerController controller;
	private int saves;

	@BeforeEach
	void setUp() throws IOException {
		ReflectUtil.setFieldValue(tickets, "tmpRoot", Files.createDirectory(tmp.resolve("up")).toFile());
		home = Files.createDirectory(tmp.resolve("home"));
		HomeConfig config = new HomeConfig();
		config.home = home + "/";
		sql = new InMemorySqlHelper();
		SettingService settings = new SettingService();
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		m = TestMessages.load();
		ReflectUtil.setFieldValue(m, "settingService", settings);
		saves = 0;
		ServerService servers = new ServerService() {
			@Override public void addOver(Server server, String serverParamJson, List<Location> locations) { saves++; }
			@Override public void addOverTcp(Server server, String serverParamJson) { saves++; }
		};
		ReflectUtil.setFieldValue(servers, "sqlHelper", sql);
		ServerCertFiles files = new ServerCertFiles();
		ReflectUtil.setFieldValue(files, "uploadTicketService", tickets);
		ReflectUtil.setFieldValue(files, "homeConfig", config);
		controller = new ServerController();
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "m", m);
		ReflectUtil.setFieldValue(controller, "serverService", servers);
		ReflectUtil.setFieldValue(controller, "serverCertFiles", files);
	}

	private static Stream<Arguments> withBothIpv6(String... values) {
		return Stream.of(values).flatMap(value -> Stream.of(Arguments.of(value, 0), Arguments.of(value, 1)));
	}

	static Stream<Arguments> ungeneratable() {
		return withBothIpv6("80,81", "90-80", "80-90,100", "127.0.0.1:80,81", "[::1]:90-80");
	}

	static Stream<Arguments> generatable() {
		return withBothIpv6("80", "80-90", "80-80", "127.0.0.1:80", "[::1]:80-90");
	}

	@ParameterizedTest
	@MethodSource("ungeneratable")
	void rejectsUngeneratableRewriteListen(String rewriteListen, int ipv6) {
		assertRejected(KEY, save(active(rewriteListen, ipv6)));
	}

	@ParameterizedTest
	@MethodSource("generatable")
	void acceptsGeneratableRewriteListen(String rewriteListen, int ipv6) {
		assertSaved(active(rewriteListen, ipv6));
	}

	@Test
	void unixPrefixNeedsIpv6Off() {
		assertRejected(KEY, save(active("unix:80", 1)));
		assertSaved(active("unix:80", 0));
	}

	@Test
	void formatAndHostErrorsComeFirst() {
		assertRejected("serverStr.listenInvalid", save(active("abc", 0)));
		for (String value : new String[] { "[zz]:80", "[zz]:90-80" }) {
			JsonResult<?> result = save(active(value, 0));
			assertFalse(result.isSuccess(), value);
			assertEquals(m.get("serverStr.invalidField") + " rewriteListen", result.getMsg(), value);
		}
		assertEquals(0, saves);
	}

	@Test
	void inactiveRewriteIsNotChecked() {
		Server noSsl = active("80,81", 0);
		noSsl.setSsl(0);
		assertSaved(noSsl);
		Server noRewrite = active("80,81", 0);
		noRewrite.setRewrite(0);
		assertSaved(noRewrite);
		Server missingRewrite = active("80,81", 0);
		missingRewrite.setRewrite(null);
		assertFalse(JSONUtil.toJsonStr(missingRewrite).contains("\"rewrite\""));
		assertSaved(missingRewrite);
		Upstream upstream = new Upstream();
		upstream.setProxyType(1);
		String upstreamId = sql.insertOrUpdate(upstream);
		for (int proxyType : new int[] { 1, 2 }) {
			Server stream = active("80,81", 0);
			stream.setProxyType(proxyType);
			stream.setProxyUpstreamId(upstreamId);
			assertSaved(stream);
		}
	}

	@Test
	void mainListenRuleIsUnchanged() {
		for (String listen : new String[] { "80,81", "90-80" }) {
			Server server = active("", 0);
			server.setListen(listen);
			assertSaved(server);
		}
	}

	@Test
	void rewriteListenInvalidKeyHasThreeLanguages() throws IOException {
		Map<String, String> expected = Map.of(
				"messages.properties", "跳转监听端口只能填一个端口或由小到大的范围，例如 80、80-90；开启 IPv6 时不能用 unix: 开头。",
				"messages_zh_TW.properties", "轉址監聽埠只能填一個埠或由小到大的範圍，例如 80、80-90；開啟 IPv6 時不能用 unix: 開頭。",
				"messages_en_US.properties", "The redirect listen port must be a single port or an ascending range, "
						+ "for example 80 or 80-90. It cannot start with unix: when IPv6 is on.");
		for (Map.Entry<String, String> entry : expected.entrySet()) {
			Properties properties = new Properties();
			try (InputStream in = getClass().getClassLoader().getResourceAsStream(entry.getKey())) {
				properties.load(in);
			}
			assertEquals(entry.getValue(), properties.getProperty(KEY), entry.getKey());
			if (entry.getKey().equals("messages_en_US.properties")) {
				assertTrue(properties.getProperty(KEY).chars().allMatch(c -> c < 128), entry.getKey());
			}
		}
	}

	@Test
	void blockedSaveInstallsNoCert() throws IOException {
		String pem = ticket("a.pem", PemFixtures.certificatePem());
		String key = ticket("a.key", PemFixtures.privateKeyPem());
		Server server = active("80,81", 0);
		server.setPem(pem);
		server.setKey(key);

		assertRejected(KEY, save(server));

		assertFalse(Files.exists(home.resolve("cert/a.pem")));
		assertFalse(Files.exists(home.resolve("cert/a.key")));
		assertTrue(tickets.isValid(pem));
		assertTrue(tickets.isValid(key));
		assertEquals(PemFixtures.certificatePem(), Files.readString(Path.of(pem)));
		assertEquals(PemFixtures.privateKeyPem(), Files.readString(Path.of(key)));
	}

	@Test
	void invalidPemWinsOverRewriteListen() throws IOException {
		Server server = active("80,81", 0);
		server.setPem(Files.writeString(tmp.resolve("hello.pem"), "hello").toString());

		assertRejected("serverStr.certFileInvalid", save(server));
	}

	private static Server active(String rewriteListen, int ipv6) {
		Server server = new Server();
		server.setProxyType(0);
		server.setListen("443");
		server.setSsl(1);
		server.setRewrite(1);
		server.setRewriteListen(rewriteListen);
		server.setIpv6(ipv6);
		return server;
	}

	private JsonResult<?> save(Server server) {
		return controller.addOver(JSONUtil.toJsonStr(server), "[]", "[]");
	}

	private void assertRejected(String key, JsonResult<?> result) {
		assertFalse(result.isSuccess(), key);
		assertEquals(m.get(key), result.getMsg());
		assertEquals(0, saves);
	}

	private void assertSaved(Server server) {
		int before = saves;
		JsonResult<?> result = save(server);
		assertTrue(result.isSuccess(), JSONUtil.toJsonStr(server) + " -> " + result.getMsg());
		assertEquals(before + 1, saves);
	}

	private String ticket(String name, String content) throws IOException {
		File file = tickets.allocate(name);
		Files.writeString(file.toPath(), content, StandardCharsets.ISO_8859_1);
		String path = file.getPath().replace('\\', '/');
		tickets.issue(path);
		return path;
	}
}
