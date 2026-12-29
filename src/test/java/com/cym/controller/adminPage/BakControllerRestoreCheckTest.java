package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.function.Function;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import com.cym.config.HomeConfig;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.model.Admin;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.model.OperateLog;
import com.cym.service.BakService;
import com.cym.service.ConfService;
import com.cym.service.NginxTestService;
import com.cym.service.OperateLogService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.NginxPathGuard;

import cn.hutool.core.io.IORuntimeException;
import cn.hutool.core.util.ReflectUtil;

class BakControllerRestoreCheckTest {
    static class StubTest extends NginxTestService {
        int calls;
        String exe, dir;
        ConfPayload payload;
        Function<ConfPayload, NginxTestResult> reply = p -> new NginxTestResult(true, "c", "ok", false);
        RuntimeException failure;

        @Override public NginxTestResult testRestore(String nginxExe, String nginxDir, ConfPayload p) {
            return test(nginxExe, nginxDir, p);
        }

        @Override public NginxTestResult test(String nginxExe, String nginxDir, ConfPayload p) {
            calls++;
            exe = nginxExe;
            dir = nginxDir;
            payload = p;
            if (failure != null) throw failure;
            return reply.apply(p);
        }
    }

    @TempDir Path tmp;
    Path conf, sub;
    final InMemorySqlHelper db = new InMemorySqlHelper();
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final MessageUtils messages = TestMessages.load();
    final BakController controller = new BakController();
    final StubTest stub = new StubTest();
    final Bak bak = new Bak();
    BakSub bakSub;

    @BeforeEach void setup() throws Exception {
        conf = Files.writeString(tmp.resolve("nginx.conf"), "A");
        sub = Files.writeString(Files.createDirectory(tmp.resolve("conf.d")).resolve("a.conf"), "subA");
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
        bak.setId("bak-e599");
        bak.setContent("GOOD-main");
        bak.setTime("2020-01-01 00:00:00");
        db.insert(bak);
        bakSub = new BakSub();
        bakSub.setBakId(bak.getId());
        bakSub.setName("a.conf");
        bakSub.setContent("GOOD-sub");
        db.insert(bakSub);
        Admin root = new Admin();
        root.setName("root");
        ContextHolder.currentSet(new FakeContext("/adminPage/bak/replace").method("POST").session("admin", root));
    }

    @AfterEach void tearDown() {
        ContextHolder.currentRemove();
        NginxPathGuard.resetDefaults();
    }

    String msg(String key) {
        String value = messages.get(key);
        assertNotNull(value, key);
        return value;
    }

    void nothingChanged() throws Exception {
        assertEquals("A", Files.readString(conf));
        assertEquals("subA", Files.readString(sub));
        assertEquals(1, db.findAll(Bak.class).size());
        assertEquals(1, db.findAll(BakSub.class).size());
        assertTrue(db.findAll(OperateLog.class).isEmpty());
    }

    JsonResult failed(String expectedMsg) throws Exception {
        JsonResult result = controller.replace(bak.getId());
        assertFalse(result.isSuccess());
        assertEquals(expectedMsg, result.getMsg());
        nothingChanged();
        return result;
    }

    void withExe() {
        settings.set("nginxExe", "nginx");
        settings.set("nginxDir", "/opt/n");
    }

    @Test void passedCheckRestoresWithoutObj() throws Exception {
        withExe();
        JsonResult result = controller.replace(bak.getId());
        assertTrue(result.isSuccess());
        assertNull(result.getObj());
        assertEquals(1, stub.calls);
        assertEquals("nginx", stub.exe);
        assertEquals("/opt/n", stub.dir);
        assertEquals("GOOD-main", stub.payload.nginxContent());
        assertEquals(List.of("GOOD-sub"), stub.payload.subContent());
        assertEquals(List.of("a.conf"), stub.payload.subName());
        assertEquals("GOOD-main", Files.readString(conf));
        assertEquals(2, db.findAll(Bak.class).size());
        var logs = db.findAll(OperateLog.class);
        assertEquals(1, logs.size());
        assertEquals("root", logs.get(0).getAdminName());
        assertEquals("A", logs.get(0).getBeforeConf());
        assertEquals("GOOD-main", logs.get(0).getAfterConf());
    }

    @Test void mainFileFailureLeavesNothing() throws Exception {
        withExe();
        stub.reply = p -> new NginxTestResult(false, "c", "nginx: [emerg] <b>bad</b>\nx test failed", false);
        failed(msg("bakStr.restoreCheckFail") + "<br>nginx: [emerg] &lt;b&gt;bad&lt;/b&gt;<br>x test failed");
    }

    @Test void subFileFailureLeavesNothing() throws Exception {
        withExe();
        bakSub.setContent("BAD");
        stub.reply = p -> p.subContent().contains("BAD")
                ? new NginxTestResult(false, "c", "nginx: [emerg] bad sub", false)
                : new NginxTestResult(true, "c", "ok", false);
        JsonResult result = controller.replace(bak.getId());
        assertFalse(result.isSuccess());
        assertTrue(result.getMsg().startsWith(msg("bakStr.restoreCheckFail")));
        nothingChanged();
    }

    @Test void timeoutWithPartialOutput() throws Exception {
        withExe();
        stub.reply = p -> new NginxTestResult(false, "c", "part <i>", true);
        failed(msg("confStr.verifyTimeout") + "<br>part &lt;i&gt;");
    }

    @Test void timeoutWithoutOutputIsExactMessage() throws Exception {
        withExe();
        stub.reply = p -> new NginxTestResult(false, "c", "", true);
        failed(msg("confStr.verifyTimeout"));
    }

    @Test void cannotStartIsCheckFailure() throws Exception {
        withExe();
        stub.reply = p -> new NginxTestResult(false, "nginx -t -c x", "Cannot run program \"nginx\"", false);
        JsonResult result = controller.replace(bak.getId());
        assertFalse(result.isSuccess());
        assertTrue(result.getMsg().startsWith(msg("bakStr.restoreCheckFail")));
        assertTrue(result.getMsg().contains("&quot;nginx&quot;"));
        nothingChanged();
    }

    @Test void failedCheckWithoutOutputHasNoTrailingBreak() throws Exception {
        withExe();
        stub.reply = p -> new NginxTestResult(false, "c", "", false);
        failed(msg("bakStr.restoreCheckFail"));
    }

    @Test void emptyExeSkipsAndWarns() throws Exception {
        settings.set("nginxDir", "/no/such dir$");
        try (LogCapture logs = LogCapture.attach(BakController.class)) {
            JsonResult result = controller.replace(bak.getId());
            assertTrue(result.isSuccess());
            assertEquals(msg("bakStr.restoreCheckSkipped"), result.getObj());
            assertEquals(0, stub.calls);
            assertEquals("GOOD-main", Files.readString(conf));
            assertEquals(2, db.findAll(Bak.class).size());
            assertEquals(1, db.findAll(OperateLog.class).size());
            assertEquals(1, logs.messages().size());
            String line = logs.messages().get(0);
            assertTrue(line.contains("bak-e599"), line);
            assertTrue(line.contains("root"), line);
            assertTrue(logs.messages().stream().noneMatch(l -> l.contains("GOOD-main")));
        }
        settings.set("nginxExe", "");
        Files.writeString(conf, "A");
        JsonResult again = controller.replace(bak.getId());
        assertTrue(again.isSuccess());
        assertEquals(msg("bakStr.restoreCheckSkipped"), again.getObj());
        assertEquals(0, stub.calls);
    }

    @Test void emptyCmdIsPathInvalid() throws Exception {
        withExe();
        stub.reply = p -> new NginxTestResult(false, "", "x", false);
        failed(msg("confStr.nginxPathInvalid"));
    }

    NginxTestService realService() {
        NginxTestService real = new NginxTestService();
        HomeConfig home = new HomeConfig();
        home.home = tmp.toString().replace('\\', '/') + "/";
        ReflectUtil.setFieldValue(real, "confService", new ConfService());
        ReflectUtil.setFieldValue(real, "homeConfig", home);
        ReflectUtil.setFieldValue(real, "m", messages);
        ReflectUtil.setFieldValue(controller, "nginxTestService", real);
        return real;
    }

    /** 真的 NginxTestService 配假執行：暫存校驗照原樣寫到 {home}temp/，執行時只看那裡的檔案 */
    NginxTestService realServiceWithExec(Function<Path, String> exec) throws Exception {
        NginxTestService real = realService();
        NginxPathGuard.configure(null, List.of());
        Path exe = Files.writeString(Files.createDirectory(tmp.resolve("bin")).resolve("nginx"), "#!/bin/sh\n");
        assertTrue(exe.toFile().setExecutable(true));
        settings.set("nginxExe", exe.toString());
        Function<String, String> fake = cmd -> exec.apply(tmp.resolve("temp/conf.d"));
        ReflectUtil.setFieldValue(real, "exec", fake);
        return real;
    }

    static List<String> fileNames(Path dir) {
        String[] names = dir.toFile().list();
        assertNotNull(names, dir.toString());
        return java.util.Arrays.stream(names).sorted().toList();
    }

    BakSub addSub(String name, String content) {
        BakSub extra = new BakSub();
        extra.setBakId(bak.getId());
        extra.setName(name);
        extra.setContent(content);
        db.insert(extra);
        return extra;
    }

    @Test void restoreCheckWritesTempUnderBackupNames() throws Exception {
        addSub("my site.conf", "S1");
        List<List<String>> checked = new java.util.ArrayList<>();
        realServiceWithExec(dir -> {
            checked.add(fileNames(dir));
            return "nginx: configuration file test is successful";
        });

        JsonResult result = controller.replace(bak.getId());

        assertTrue(result.isSuccess(), result.getMsg());
        assertEquals(List.of(List.of("a.conf", "my site.conf")), checked);
        assertEquals(List.of("a.conf", "my site.conf"), fileNames(tmp.resolve("conf.d")));
    }

    @Test void spacedNameFailsWhenMainIncludesUnderscore() throws Exception {
        bak.setContent("include conf.d/my_site.conf;");
        bakSub.setName("my site.conf");
        realServiceWithExec(dir -> Files.exists(dir.resolve("my_site.conf"))
                ? "nginx: configuration file test is successful"
                : "nginx: [emerg] open() \"conf.d/my_site.conf\" failed (2: No such file or directory)");

        JsonResult result = controller.replace(bak.getId());

        assertFalse(result.isSuccess());
        assertTrue(result.getMsg().startsWith(msg("bakStr.restoreCheckFail")), result.getMsg());
        nothingChanged();
        assertEquals(List.of("a.conf"), fileNames(tmp.resolve("conf.d")));
    }

    @Test void replaceStillWritesUnderscoreName() {
        String home = tmp.toString().replace('\\', '/') + "/";

        new ConfService().writeTempConf(home, "events {}", List.of("S1"), List.of("my site.conf"));

        assertEquals(List.of("my_site.conf"), fileNames(tmp.resolve("temp/conf.d")));
    }

    @Test void storedExeUnderCertDirRejected() throws Exception {
        realService();
        NginxPathGuard.configure(tmp.resolve("temp"), List.of(tmp.resolve("cert")));
        Path exe = Files.writeString(Files.createDirectory(tmp.resolve("cert")).resolve("nginx"), "#!/bin/sh\n");
        assertTrue(exe.toFile().setExecutable(true));
        settings.set("nginxExe", exe.toString());
        failed(msg("confStr.nginxPathInvalid"));
        assertFalse(Files.exists(tmp.resolve("temp")));
    }

    @Test void nullSubContentIsPrepareFailure() throws Exception {
        realService();
        NginxPathGuard.configure(null, List.of());
        Path exe = Files.writeString(Files.createDirectory(tmp.resolve("bin")).resolve("nginx"), "#!/bin/sh\n");
        assertTrue(exe.toFile().setExecutable(true));
        settings.set("nginxExe", exe.toString());
        bakSub.setContent(null);
        failed(msg("commonStr.errorInfo"));
        assertFalse(Files.exists(tmp.resolve("temp")));
    }

    @Test void prepareExceptionIsErrorInfo() throws Exception {
        withExe();
        stub.failure = new IORuntimeException("disk");
        failed(msg("commonStr.errorInfo"));
    }

    @Test void unknownOrEmptyIdRejected() throws Exception {
        withExe();
        for (String id : new String[]{"nope", "", null}) {
            JsonResult result = controller.replace(id);
            assertFalse(result.isSuccess());
            assertEquals(msg("bakStr.fileNotExist"), result.getMsg());
        }
        assertEquals(0, stub.calls);
        nothingChanged();
    }
}
