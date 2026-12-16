package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.SettingService;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JarUtil;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;

class MainControllerAutoUpdateTest {
	private final MainController controller = new MainController();
	private final MessageUtils messages = TestMessages.load();
	private final Path jarDir = JarUtil.getCurrentFile().getParentFile().toPath();
	private final AtomicInteger requests = new AtomicInteger();
	private HttpServer stub;
	private String url;

	@BeforeEach
	void startStub() throws IOException {
		messages.setSettingService(new SettingService() {
			@Override
			public String get(String key) {
				return "en_US";
			}
		});
		ReflectUtil.setFieldValue(controller, "m", messages);
		assertFalse(Files.exists(jarDir.resolve("x.jar")));
		stub = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		stub.createContext("/", exchange -> {
			requests.incrementAndGet();
			exchange.sendResponseHeaders(404, -1);
			exchange.close();
		});
		stub.start();
		url = "http://127.0.0.1:" + stub.getAddress().getPort() + "/x.jar";
	}

	@AfterEach
	void stopStub() throws IOException {
		if (stub != null) {
			stub.stop(0);
			Files.deleteIfExists(jarDir.resolve("x.jar"));
		}
	}

	private void assertDisabled(JsonResult<?> result) {
		assertFalse(result.isSuccess());
		assertNotNull(result.getMsg());
		assertNotEquals("confStr.updateDisabled", result.getMsg());
		assertEquals(messages.get("confStr.updateDisabled"), result.getMsg());
	}

	@Test
	void returnsDisabledWithoutFetching() {
		assertDisabled(controller.autoUpdate(url));
		assertEquals(0, requests.get());
	}

	@Test
	void nullUrlIsDisabled() {
		assertDisabled(controller.autoUpdate(null));
	}

	@Test
	void writesNothingToJarDir() {
		Set<String> before = Set.of(jarDir.toFile().list());
		controller.autoUpdate(url);
		assertEquals(before, Set.of(jarDir.toFile().list()));
	}

	@Test
	void noUpdateUtilsDependency() {
		for (var field : MainController.class.getDeclaredFields()) {
			assertNotEquals("com.cym.utils.UpdateUtils", field.getType().getName());
			assertNotEquals("LOG", field.getName());
		}
	}

	@Test
	void updateUtilsClassIsGone() {
		assertThrows(ClassNotFoundException.class, () -> Class.forName("com.cym.utils.UpdateUtils"));
	}
}
