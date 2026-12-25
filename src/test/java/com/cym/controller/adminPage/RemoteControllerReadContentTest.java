package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.RemoteService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.NginxPathGuard;
import com.sun.net.httpserver.HttpServer;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

/** E-634：remote/readContent 與主控端「內容」不讀不合格的已存 nginxPath */
class RemoteControllerReadContentTest {
    @TempDir Path tmp;
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final MessageUtils messages = TestMessages.load();
    final RemoteController node = new RemoteController();
    final InMemorySqlHelper db = new InMemorySqlHelper();
    final FakeContext ctx = new FakeContext("/adminPage/remote");
    HttpServer server;

    @BeforeEach void setUp() {
        NginxPathGuard.configure(null, List.of());
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        node.settingService = settings;
        ReflectUtil.setFieldValue(node, "m", messages);
        ContextHolder.currentSet(ctx);
    }

    @AfterEach void tearDown() {
        if (server != null) server.stop(0);
        NginxPathGuard.resetDefaults();
        ContextHolder.currentRemove();
    }

    @Test void readContentRejectsStoredNonConf() throws Exception {
        Path secret = Files.writeString(tmp.resolve("secret.txt"), "S3CRET");
        settings.set("nginxPath", secret.toString());
        assertEquals(messages.get("remoteStr.noFile"), node.readContent());
    }

    @Test void readContentReturnsValidConf() throws Exception {
        Path conf = Files.writeString(tmp.resolve("nginx.conf"), "worker_processes 1;");
        settings.set("nginxPath", conf.toString());
        assertEquals("worker_processes 1;", node.readContent());
    }

    @Test void readContentMissingFile() {
        settings.set("nginxPath", tmp.resolve("none.conf").toString());
        assertEquals(messages.get("remoteStr.noFile"), node.readContent());
    }

    @Test void masterContentShowsNoFile() throws Exception {
        Path secret = Files.writeString(tmp.resolve("secret.txt"), "S3CRET");
        settings.set("nginxPath", secret.toString());
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/adminPage/remote/readContent", exchange -> {
            try (exchange) {
                byte[] body = node.readContent().getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200, body.length);
                exchange.getResponseBody().write(body);
            }
        });
        server.start();

        RemoteController master = new RemoteController();
        ReflectUtil.setFieldValue(master, "sqlHelper", db);
        ReflectUtil.setFieldValue(master, "m", messages);
        master.remoteService = new RemoteService();
        Admin admin = new Admin();
        admin.setType(0);
        ctx.session("admin", admin);
        Remote remote = new Remote();
        remote.setIp("127.0.0.1");
        remote.setProtocol("http");
        remote.setPort(server.getAddress().getPort());
        remote.setPass("stored-pass");
        remote.setCreditKey("stored-credit-key");
        db.insertOrUpdate(remote);

        JsonResult<?> result = master.content(remote.getId());
        assertTrue(result.isSuccess());
        assertEquals(messages.get("remoteStr.noFile"), result.getObj());
        assertFalse(JSONUtil.toJsonStr(result).contains("S3CRET"));
    }
}
