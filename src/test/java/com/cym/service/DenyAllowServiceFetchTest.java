package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.DenyAllow;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.http.HttpResponse;

/**
 * E-616（D-DA05、D-DA06）：來源 URL 抓取自己跟轉址、每一跳都過 OutboundUrlGuard；
 * 排程抓取抓回的 IP 與另一類型名單衝突時保留原 IP。
 */
public class DenyAllowServiceFetchTest {

	/** 假來源：127.0.0.1 上的 HttpServer，path → 回應；記錄實際收到的 path */
	public static class FakeSource implements AutoCloseable {
		public final List<String> hits = new CopyOnWriteArrayList<>();
		private final Map<String, String[]> routes = new ConcurrentHashMap<>();
		private final HttpServer server;

		public FakeSource() throws IOException {
			server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
			server.createContext("/", exchange -> {
				String path = exchange.getRequestURI().getPath();
				hits.add(path);
				String[] route = routes.get(path);
				byte[] body;
				int status;
				if (route == null) {
					status = 404;
					body = new byte[0];
				} else if (route[0].equals("redirect")) {
					status = 302;
					exchange.getResponseHeaders().add("Location", route[1]);
					body = new byte[0];
				} else {
					status = 200;
					body = route[1].getBytes(StandardCharsets.UTF_8);
				}
				exchange.sendResponseHeaders(status, body.length == 0 ? -1 : body.length);
				if (body.length > 0) {
					try (OutputStream out = exchange.getResponseBody()) {
						out.write(body);
					}
				}
				exchange.close();
			});
			server.start();
		}

		public FakeSource body(String path, String text) {
			routes.put(path, new String[] { "body", text });
			return this;
		}

		public FakeSource redirect(String path, String location) {
			routes.put(path, new String[] { "redirect", location });
			return this;
		}

		public String url(String path) {
			return "http://127.0.0.1:" + server.getAddress().getPort() + path;
		}

		@Override
		public void close() {
			server.stop(0);
		}
	}

	/** 覆寫 requestOnce，記錄實際送出的網址 */
	public static class RecordingDenyAllowService extends DenyAllowService {
		public final List<String> requested = new CopyOnWriteArrayList<>();

		public RecordingDenyAllowService(SqlHelper sqlHelper) {
			ReflectUtil.setFieldValue(this, "sqlHelper", sqlHelper);
		}

		@Override
		HttpResponse requestOnce(String url) {
			requested.add(url);
			return super.requestOnce(url);
		}
	}

	/**
	 * E-618：只連本機假來源的替身。網址是 source 的照常送；其他網址只記進 requested 就丟例外、不連線，
	 * 少檢查一跳時看得到多出來的那筆，也不會真的連到外部或 metadata 位址。
	 */
	public static class LocalOnlyDenyAllowService extends RecordingDenyAllowService {
		private final String localPrefix;

		public LocalOnlyDenyAllowService(SqlHelper sqlHelper, FakeSource source) {
			super(sqlHelper);
			localPrefix = source.url("/");
		}

		@Override
		HttpResponse requestOnce(String url) {
			if (url != null && url.startsWith(localPrefix)) {
				return super.requestOnce(url);
			}
			requested.add(url);
			throw new IllegalStateException("test double does not connect: " + url);
		}
	}

	private InMemorySqlHelper sql;
	private RecordingDenyAllowService service;
	private FakeSource source;

	@BeforeEach
	void setUp() throws IOException {
		sql = new InMemorySqlHelper();
		service = new RecordingDenyAllowService(sql);
		source = new FakeSource();
	}

	@AfterEach
	void tearDown() {
		source.close();
	}

	private DenyAllow list(String name, String type, String ip, String sourceUrl) {
		DenyAllow da = new DenyAllow();
		da.setName(name);
		da.setType(type);
		da.setIp(ip);
		da.setSourceUrl(sourceUrl);
		return da;
	}

	private DenyAllow stored(String name, String type, String ip, String sourceUrl) {
		DenyAllow da = list(name, type, ip, sourceUrl);
		sql.insertOrUpdate(da);
		return da;
	}

	private DenyAllow copyOf(DenyAllow da) {
		DenyAllow copy = list(da.getName(), da.getType(), da.getIp(), da.getSourceUrl());
		copy.setId(da.getId());
		copy.setLastFetchAt(da.getLastFetchAt());
		return copy;
	}

	@Test
	void allowedRedirectFollowedManually() {
		source.redirect("/a", source.url("/b")).body("/b", "1.1.1.1\n2.2.2.2\n");
		DenyAllow da = list("e616-a", "deny", "", source.url("/a"));

		assertTrue(service.fetchAndUpdate(da));
		assertEquals(List.of(source.url("/a"), source.url("/b")), service.requested);
		// 自己跟轉址：伺服器收到的請求跟送出的一致（HttpURLConnection 沒有自動再跟）
		assertEquals(List.of("/a", "/b"), source.hits);
		assertEquals("1.1.1.1\n2.2.2.2", da.getIp());
		assertNotNull(da.getLastFetchAt());
	}

	@Test
	void relativeRedirectResolvedAndChecked() {
		source.redirect("/dir/start", "/list.txt").body("/list.txt", "3.3.3.3\n");
		DenyAllow relative = list("e616-rel", "deny", "", source.url("/dir/start"));
		assertTrue(service.fetchAndUpdate(relative));
		assertEquals(List.of(source.url("/dir/start"), source.url("/list.txt")), service.requested);
		assertEquals("3.3.3.3", relative.getIp());

		service.requested.clear();
		source.redirect("/proto", "//169.254.169.254/x");
		DenyAllow protocolRelative = list("e616-proto", "deny", "9.9.9.9", source.url("/proto"));
		assertFalse(service.fetchAndUpdate(protocolRelative));
		assertEquals(List.of(source.url("/proto")), service.requested);
		assertEquals("9.9.9.9", protocolRelative.getIp());
		assertNull(protocolRelative.getLastFetchAt());
	}

	@Test
	void sixthRedirectFails() {
		for (int i = 0; i < 6; i++) {
			source.redirect("/" + i, source.url("/" + (i + 1)));
		}
		source.body("/6", "4.4.4.4\n");
		DenyAllow da = list("e616-six", "deny", "", source.url("/0"));

		assertFalse(service.fetchAndUpdate(da));
		assertEquals(6, service.requested.size());
		assertEquals(source.url("/5"), service.requested.get(5));
		assertFalse(source.hits.contains("/6"));
		assertEquals(DenyAllowService.MAX_REDIRECTS, 5);

		// 剛好 5 次轉址仍可抓到
		service.requested.clear();
		DenyAllow five = list("e616-five", "deny", "", source.url("/1"));
		assertTrue(service.fetchAndUpdate(five));
		assertEquals("4.4.4.4", five.getIp());
	}

	@Test
	void scheduleRefreshConflictKeepsOriginalIp() {
		stored("e616-white", "allow", "10.0.0.1", null);
		source.body("/list", "10.0.0.1\n");
		DenyAllow deny = stored("e616-black", "deny", "1.1.1.1", source.url("/list"));

		try (LogCapture log = LogCapture.attach(DenyAllowService.class)) {
			// 排程從 DB 讀出來的就是這筆物件
			assertFalse(service.refreshForSchedule(deny));
			List<String> mentions = log.messages().stream().filter(msg -> msg.contains("10.0.0.1")).toList();
			assertEquals(1, mentions.size(), log.messages().toString());
		}
		assertEquals(List.of(source.url("/list")), service.requested);
		DenyAllow inDb = sql.findById(deny.getId(), DenyAllow.class);
		assertEquals("1.1.1.1", inDb.getIp());
		assertNull(inDb.getLastFetchAt());
	}

	@Test
	void scheduleRefreshBlockedSourceNotRequested() {
		DenyAllow deny = stored("e616-meta", "deny", "1.1.1.1", "http://169.254.169.254/latest/meta-data/");

		assertFalse(service.refreshForSchedule(copyOf(deny)));
		assertTrue(service.requested.isEmpty());
		DenyAllow inDb = sql.findById(deny.getId(), DenyAllow.class);
		assertEquals("1.1.1.1", inDb.getIp());
		assertNull(inDb.getLastFetchAt());
	}

	@Test
	void scheduleRefreshSavesWhenNoConflict() {
		stored("e616-white", "allow", "10.0.0.1", null);
		source.body("/list", "2.2.2.2\n");
		DenyAllow deny = stored("e616-black", "deny", "1.1.1.1", source.url("/list"));

		// 傳入複本：要真的寫回 DB 才看得到新 IP
		assertTrue(service.refreshForSchedule(copyOf(deny)));
		DenyAllow inDb = sql.findById(deny.getId(), DenyAllow.class);
		assertEquals("2.2.2.2", inDb.getIp());
		assertNotNull(inDb.getLastFetchAt());
	}

	/** E-618：排程抓取時第一跳轉到 metadata 位址，第二跳不送、資料庫那筆不變 */
	@Test
	void scheduleRefreshRedirectToBlockedKeepsOriginalIp() {
		LocalOnlyDenyAllowService localOnly = new LocalOnlyDenyAllowService(sql, source);
		source.redirect("/r", "http://169.254.169.254/");
		DenyAllow deny = list("e618-redirect", "deny", "1.1.1.1", source.url("/r"));
		deny.setLastFetchAt(1700000000000L);
		sql.insertOrUpdate(deny);
		// InMemorySqlHelper 存的是物件參照：先記下值再比
		String ipBefore = deny.getIp();
		Long fetchAtBefore = deny.getLastFetchAt();

		// 排程從 DB 讀出來的就是這筆物件
		boolean refreshed = localOnly.refreshForSchedule(deny);
		assertEquals(List.of(source.url("/r")), localOnly.requested);
		assertEquals(List.of("/r"), source.hits);
		assertFalse(refreshed);
		DenyAllow inDb = sql.findById(deny.getId(), DenyAllow.class);
		assertEquals(ipBefore, inDb.getIp());
		assertEquals(fetchAtBefore, inDb.getLastFetchAt());
	}
}
