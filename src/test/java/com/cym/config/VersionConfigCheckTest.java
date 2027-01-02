package com.cym.config;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.lang.reflect.Modifier;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;

import org.junit.jupiter.api.Test;

import com.cym.model.Version;
import com.cym.utils.GithubReleaseFetcher;
import com.sun.net.httpserver.HttpServer;

class VersionConfigCheckTest {
	static final String URL = "https://github.com/elf-express/nginxWebUI/releases/tag/v9.9.9";
	static final String BODY = "{\"tag_name\":\"v9.9.9\",\"html_url\":\"" + URL + "\"}";

	static class FakeConfig extends VersionConfig {
		String body = BODY;
		boolean fail;

		FakeConfig() {
			currentVersion = "5.8.9";
		}

		@Override
		String fetchLatest() {
			if (fail) {
				throw new IllegalStateException();
			}
			return body;
		}

		void checkAgain(String next) {
			checkVersion();
			assertEquals("9.9.9", getNewVersion().getVersion());
			body = next;
			checkVersion();
		}
	}

	private final FakeConfig config = new FakeConfig();

	@Test
	void storesNewRelease() {
		config.checkVersion();
		assertEquals("9.9.9", config.getNewVersion().getVersion());
		assertEquals(URL, config.getNewVersion().getUrl());
	}

	@Test
	void sameVersionClearsPrevious() {
		config.checkAgain(BODY.replace("9.9.9", "5.8.9"));
		assertNull(config.getNewVersion());
	}

	@Test
	void badUrlClears() {
		config.checkAgain(BODY.replace("elf-express", "cym1102"));
		assertNull(config.getNewVersion());
	}

	@Test
	void htmlUrlNumberKeepsPrevious() {
		config.checkAgain("{\"tag_name\":\"v9.9.9\",\"html_url\":590}");
		assertEquals("9.9.9", config.getNewVersion().getVersion());
	}

	@Test
	void fetchFailureKeepsPrevious() {
		config.checkAgain(null);
		assertEquals("9.9.9", config.getNewVersion().getVersion());
	}

	@Test
	void htmlBodyKeepsPrevious() {
		config.checkAgain("<html>");
		assertEquals("9.9.9", config.getNewVersion().getVersion());
	}

	@Test
	void neverSucceededStaysNull() {
		config.body = null;
		config.checkVersion();
		assertNull(config.getNewVersion());
	}

	@Test
	void fetchLatestThrowsIsSafe() {
		config.checkVersion();
		config.fail = true;
		config.checkVersion();
		assertEquals("9.9.9", config.getNewVersion().getVersion());
	}

	@Test
	void endToEndAgainstLocalServer() throws IOException {
		HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", exchange -> {
			try (exchange) {
				String path = exchange.getRequestURI().getPath();
				if (path.equals("/slow")) {
					Thread.sleep(5000);
				}
				exchange.sendResponseHeaders(path.equals("/redirect") ? 301 : 200, 0);
				exchange.getResponseBody().write(path.equals("/large") ? new byte[300000] : BODY.getBytes(StandardCharsets.UTF_8));
			} catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
		});
		server.start();
		try {
			var client = new VersionConfig() {
				String path = "/";
				@Override
				String fetchLatest() {
					return GithubReleaseFetcher.fetch("http://127.0.0.1:" + server.getAddress().getPort() + path);
				}
			};
			client.currentVersion = "5.8.9";
			client.checkVersion();
			Version previous = client.getNewVersion();
			assertEquals("9.9.9", previous.getVersion());
			for (String path : new String[]{"/redirect", "/large", "/slow"}) {
				client.path = path;
				client.checkVersion();
				assertSame(previous, client.getNewVersion());
			}
		} finally {
			server.stop(0);
		}
	}

	/** E-1014：只有換掉網址（測試與試車）時，啟動就先查一次 */
	@Test
	void releaseUrlReplacesTheSourceAndIsCheckedAtStartup() throws IOException {
		HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/latest", exchange -> {
			try (exchange) {
				exchange.sendResponseHeaders(200, 0);
				exchange.getResponseBody().write(BODY.replace("9.9.9", "999.0.0").getBytes(StandardCharsets.UTF_8));
			}
		});
		server.start();
		try {
			VersionConfig replaced = new VersionConfig();
			replaced.releaseUrl = "http://127.0.0.1:" + server.getAddress().getPort() + "/latest";
			replaced.afterInjection();
			assertEquals("999.0.0", replaced.getNewVersion().getVersion());
		} finally {
			server.stop(0);
		}

		int[] fetched = new int[1];
		VersionConfig normal = new VersionConfig() {
			@Override
			String fetchLatest() {
				fetched[0]++;
				return BODY;
			}
		};
		normal.releaseUrl = "";
		normal.afterInjection();
		assertEquals(0, fetched[0]);
		assertNull(normal.getNewVersion());
	}

	@Test
	void latestUrlConstant() {
		assertEquals("https://api.github.com/repos/elf-express/nginxWebUI/releases/latest", VersionConfig.LATEST_URL);
	}

	@Test
	void versionHasOnlyVersionAndUrl() {
		Set<String> names = new HashSet<>();
		for (var field : Version.class.getDeclaredFields()) {
			assertTrue(Modifier.isFinal(field.getModifiers()));
			names.add(field.getName());
		}
		assertEquals(Set.of("version", "url"), names);
	}
}
