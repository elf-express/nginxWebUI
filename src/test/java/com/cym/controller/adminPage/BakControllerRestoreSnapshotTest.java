package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import cn.hutool.core.io.IORuntimeException;
import cn.hutool.core.util.ReflectUtil;
import com.cym.model.Admin;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.model.OperateLog;
import com.cym.service.BakService;
import com.cym.service.OperateLogService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

class BakControllerRestoreSnapshotTest {
    @TempDir Path tmp;
    Path conf, dir;
    final Bak bak = new Bak();
    final MessageUtils messages = TestMessages.load();
    final BakController controller = new BakController() {
        @Override void writeRestore(File file, Bak backup, List<BakSub> subs) {
            if (failWrite) throw new IORuntimeException("write failure");
            super.writeRestore(file, backup, subs);
        }
    };
    boolean failWrite, failSnapshot;
    ConfControllerPathGuardTest.Settings settings;
    final BakControllerRestoreCheckTest.StubTest stub = new BakControllerRestoreCheckTest.StubTest();
    final InMemorySqlHelper db = new InMemorySqlHelper() {
        @Override public String insert(Object row) {
            if (failSnapshot && row instanceof BakSub sub && sub.getName().equals("manual.conf")) {
                throw new RuntimeException("second child failed");
            }
            return super.insert(row);
        }
    };
    final FakeContext request = new FakeContext("/adminPage/bak/replace").method("POST");

    @BeforeEach void setup() throws Exception {
        conf = Files.writeString(tmp.resolve("nginx.conf"), "A");
        dir = Files.createDirectory(tmp.resolve("conf.d"));
        Files.writeString(dir.resolve("manual.conf"), "manual");
        Files.writeString(dir.resolve("a.conf"), "subA");
        settings = new ConfControllerPathGuardTest.Settings();
        settings.set("nginxPath", conf.toString());
        controller.settingService = settings;
        controller.bakService = new BakService();
        ReflectUtil.setFieldValue(controller.bakService, "sqlHelper", db);
        ReflectUtil.setFieldValue(controller, "sqlHelper", db);
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        var logs = new OperateLogService();
        ReflectUtil.setFieldValue(logs, "sqlHelper", db);
        controller.operateLogService = logs;
        ReflectUtil.setFieldValue(controller, "nginxTestService", stub);
        bak.setContent("B");
        bak.setTime(LocalDateTime.now().minusHours(1).format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")));
        db.insert(bak);
        BakSub sub = new BakSub();
        sub.setBakId(bak.getId());
        sub.setName("a.conf");
        sub.setContent("subB");
        db.insert(sub);
        Admin root = new Admin();
        root.setName("root");
        ContextHolder.currentSet(request.session("admin", root));
    }

    @AfterEach void tearDown() { ContextHolder.currentRemove(); }

    JsonResult restore() { return controller.replace(bak.getId()); }

    List<BakSub> snapshot() {
        var backups = db.findAll(Bak.class);
        assertEquals(2, backups.size());
        var current = backups.get(1);
        assertEquals("A", current.getContent());
        assertTrue(current.getTime().compareTo(bak.getTime()) > 0);
        return controller.bakService.getSubList(current.getId());
    }

    void logged(String name) {
        assertTrue(restore().isSuccess());
        var logs = db.findAll(OperateLog.class);
        assertEquals(1, logs.size());
        assertEquals(name, logs.get(0).getAdminName());
        assertEquals("A", logs.get(0).getBeforeConf());
        assertEquals("B", logs.get(0).getAfterConf());
    }

    @Test void snapshotAndLogWithSessionAdmin() throws Exception {
        logged("root");
        var subs = snapshot();
        assertEquals(List.of("a.conf", "manual.conf"), subs.stream().map(BakSub::getName).toList());
        assertEquals(List.of("subA", "manual"), subs.stream().map(BakSub::getContent).toList());
        assertEquals("B", Files.readString(conf));
        assertEquals("subB", Files.readString(dir.resolve("a.conf")));
        assertFalse(Files.exists(dir.resolve("manual.conf")));
    }

    @Test void sessionWinsOverAdminNameParam() {
        request.param("adminName", "spoofed");
        logged("root");
    }

    @Test void creditRequestUsesAdminNameParam() {
        ContextHolder.currentSet(new FakeContext("/adminPage/bak/replace").method("POST").param("adminName", "remote-admin"));
        logged("remote-admin");
    }

    @Test void noContextStillSnapshotsWithoutLog() {
        ContextHolder.currentRemove();
        assertTrue(restore().isSuccess());
        snapshot();
        assertTrue(db.findAll(OperateLog.class).isEmpty());
    }

    @Test void nullLogServiceStillSnapshots() {
        controller.operateLogService = null;
        assertTrue(restore().isSuccess());
        snapshot();
        assertTrue(db.findAll(OperateLog.class).isEmpty());
    }

    void rejected(String key) throws Exception {
        var result = restore();
        assertFalse(result.isSuccess());
        assertNotNull(messages.get(key));
        assertEquals(messages.get(key), result.getMsg());
        assertEquals("A", Files.readString(conf));
        assertEquals(List.of(bak), db.findAll(Bak.class));
        assertEquals(1, db.findAll(BakSub.class).size());
        assertEquals("subB", controller.bakService.getSubList(bak.getId()).get(0).getContent());
        assertTrue(db.findAll(OperateLog.class).isEmpty());
    }

    void rejectedChild() throws Exception {
        rejected("bakStr.restoreConfdUnsupported");
        assertEquals("subA", Files.readString(dir.resolve("a.conf")));
        assertEquals("manual", Files.readString(dir.resolve("manual.conf")));
    }

    @Test void confdSubdirRejected() throws Exception {
        Path file = Files.writeString(Files.createDirectory(dir.resolve("njs")).resolve("main.js"), "keep");
        rejectedChild();
        assertEquals("keep", Files.readString(file));
    }

    @Test @DisabledOnOs(OS.WINDOWS) void confdChildSymlinkRejected() throws Exception {
        Path target = Files.writeString(tmp.resolve("outside"), "keep");
        Path link = Files.createSymbolicLink(dir.resolve("link.conf"), target);
        rejectedChild();
        assertEquals(target, Files.readSymbolicLink(link));
        assertEquals("keep", Files.readString(target));
    }

    @Test @DisabledOnOs(OS.WINDOWS) void confdBadNameRejected() throws Exception {
        Path file = Files.writeString(dir.resolve("bad\\name.conf"), "keep");
        rejectedChild();
        assertEquals("keep", Files.readString(file));
    }

    @Test @DisabledOnOs(OS.WINDOWS) void confdSymlinkToDirRejected() throws Exception {
        Path target = Files.move(dir, tmp.resolve("other"));
        Path file = Files.writeString(target.resolve("x.conf"), "keep");
        Files.createSymbolicLink(dir, target);
        rejectedChild();
        assertEquals(target, Files.readSymbolicLink(dir));
        assertEquals("keep", Files.readString(file));
    }

    @Test void confdIsRegularFileRejected() throws Exception {
        Files.move(dir, tmp.resolve("other"));
        Files.writeString(dir, "keep");
        rejected("bakStr.restoreConfdUnsupported");
        assertEquals("keep", Files.readString(dir));
    }

    @Test void confdMissingRestores() throws Exception {
        Files.move(dir, tmp.resolve("other"));
        assertTrue(restore().isSuccess());
        assertTrue(snapshot().isEmpty());
        assertEquals("subB", Files.readString(dir.resolve("a.conf")));
    }

    @Test void snapshotFailureLeavesNothing() throws Exception {
        failSnapshot = true;
        rejected("commonStr.errorInfo");
        assertEquals("manual", Files.readString(dir.resolve("manual.conf")));
    }

    @Test void writeFailureKeepsSnapshot() {
        failWrite = true;
        var result = restore();
        assertFalse(result.isSuccess());
        assertEquals(messages.get("commonStr.errorInfo"), result.getMsg());
        assertEquals(2, snapshot().size());
        assertTrue(db.findAll(OperateLog.class).isEmpty());
    }

    @Test void skippedRestoreCarriesNotice() {
        var result = restore();
        assertTrue(result.isSuccess());
        assertEquals(messages.get("bakStr.restoreCheckSkipped"), result.getObj());
        assertEquals(0, stub.calls);
    }

    @Test void failedCheckHasNoSideEffect() throws Exception {
        settings.set("nginxExe", "nginx");
        stub.reply = p -> new com.cym.ext.NginxTestResult(false, "c", "", false);
        rejected("bakStr.restoreCheckFail");
        assertEquals("subA", Files.readString(dir.resolve("a.conf")));
        assertEquals("manual", Files.readString(dir.resolve("manual.conf")));
    }
}
