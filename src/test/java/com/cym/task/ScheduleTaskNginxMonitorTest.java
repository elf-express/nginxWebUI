package com.cym.task;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.Test;

import com.cym.model.Remote;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.testsupport.TestMessages;
import com.cym.utils.SendMailUtils;
import com.sun.net.httpserver.HttpServer;

class ScheduleTaskNginxMonitorTest {
	@Test
	void monitorProbeUsesPost() throws IOException {
		record Probe(String method, URI uri, String body) {}
		AtomicReference<Probe> probe = new AtomicReference<>();
		HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/", exchange -> {
			try (exchange) {
				probe.set(new Probe(exchange.getRequestMethod(), exchange.getRequestURI(),
						new String(exchange.getRequestBody().readAllBytes(), UTF_8)));
				byte[] reply = "{\"version\":\"x\",\"nginx\":1}".getBytes(UTF_8);
				exchange.sendResponseHeaders(200, reply.length);
				exchange.getResponseBody().write(reply);
			}
		});
		server.start();
		try {
			Remote node = new Remote();
			node.setProtocol("http");
			node.setIp("127.0.0.1");
			node.setPort(server.getAddress().getPort());
			node.setMonitor(1);
			node.setCreditKey("k1");
			ScheduleTask task = new ScheduleTask();
			task.remoteService = new RemoteService() {
				@Override
				public List<Remote> getMonitorRemoteList() { return List.of(node); }
			};
			task.settingService = new SettingService() {
				@Override
				public String get(String key) {
					return switch (key) {
						case "nginxMonitor" -> "true";
						case "mail" -> "a@b.c";
						default -> null;
					};
				}
			};
			task.m = TestMessages.load();
			task.m.setSettingService(task.settingService);
			task.sendMailUtils = new SendMailUtils() {
				@Override
				public void sendMailSmtp(String to, String title, String msg) {
					fail("Healthy node should not trigger mail");
				}
			};
			task.nginxTasks();
			assertNotNull(probe.get());
			assertEquals("POST", probe.get().method());
			assertEquals("/adminPage/remote/version", probe.get().uri().getPath());
			assertNull(probe.get().uri().getRawQuery());
			assertEquals("creditKey=k1", probe.get().body());
		} finally {
			server.stop(0);
		}
	}

	@Test
	void monitorWaitsForTheUpgrade() {
		AtomicInteger rounds = new AtomicInteger();
		ScheduleTask task = new ScheduleTask();
		task.remoteService = new RemoteService() {
			@Override
			public List<Remote> getMonitorRemoteList() {
				rounds.incrementAndGet();
				return List.of();
			}
		};
		task.settingService = new SettingService() {
			@Override
			public String get(String key) {
				return Map.of("nginxMonitor", "true", "mail", "a@b.c").get(key);
			}
		};
		task.upgradeLock.setRunning(true);
		task.nginxTasks();
		assertEquals(0, rounds.get());

		task.upgradeLock.setRunning(false);
		task.nginxTasks();
		assertEquals(1, rounds.get());
		assertTrue(task.upgradeLock.awaitIdle(Duration.ZERO));
	}
}
