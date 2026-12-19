package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import cn.hutool.core.util.ReflectUtil;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.service.BakService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

class BakControllerReplaceGuardTest {
    @TempDir Path tmp;
    Path conf, keep;
    final Bak bak = new Bak();
    final BakController controller = new BakController();
    final InMemorySqlHelper db = new InMemorySqlHelper();
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final MessageUtils messages = TestMessages.load();
    final BakControllerRestoreCheckTest.StubTest stub = new BakControllerRestoreCheckTest.StubTest();

    @BeforeEach void setup() throws Exception {
        conf = Files.writeString(tmp.resolve("nginx.conf"), "orig");
        keep = Files.writeString(Files.createDirectory(tmp.resolve("conf.d")).resolve("keep.conf"), "keep");
        settings.set("nginxPath", conf.toString());
        controller.settingService = settings;
        controller.bakService = new BakService();
        ReflectUtil.setFieldValue(controller.bakService, "sqlHelper", db);
        ReflectUtil.setFieldValue(controller, "sqlHelper", db);
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        ReflectUtil.setFieldValue(controller, "nginxTestService", stub);
        bak.setContent("backup");
        db.insert(bak);
    }

    void addSub(String name) {
        BakSub sub = new BakSub();
        sub.setBakId(bak.getId());
        sub.setName(name);
        sub.setContent("child");
        db.insert(sub);
    }

    void rejected(String key) throws Exception {
        JsonResult result = controller.replace(bak.getId());
        assertFalse(result.isSuccess());
        assertNotNull(messages.get(key));
        assertEquals(messages.get(key), result.getMsg());
        assertEquals("orig", Files.readString(conf));
        assertEquals("keep", Files.readString(keep));
    }

    @Test void bakReplaceEmptySettingNotice() throws Exception {
        settings.set("nginxPath", "");
        rejected("bakStr.pathNotice");
    }

    @Test void bakReplaceGoodRestores() throws Exception {
        addSub("www.a.com.conf");
        JsonResult result = controller.replace(bak.getId());
        assertTrue(result.isSuccess());
        assertEquals(messages.get("bakStr.restoreCheckSkipped"), result.getObj());
        assertEquals("backup", Files.readString(conf));
        assertEquals("child", Files.readString(keep.resolveSibling("www.a.com.conf")));
    }

    @Test void bakReplaceFailedCheckKeepsFiles() throws Exception {
        addSub("www.a.com.conf");
        settings.set("nginxExe", "nginx");
        stub.reply = p -> new com.cym.ext.NginxTestResult(false, "c", "", false);
        rejected("bakStr.restoreCheckFail");
        assertFalse(Files.exists(keep.resolveSibling("www.a.com.conf")));
    }

    @Test void bakReplaceBadSubNameRejected() throws Exception {
        addSub("../x.conf");
        rejected("confStr.subNameInvalid");
        assertFalse(Files.exists(tmp.resolve("x.conf")));
    }

    @Test void bakReplaceChecksAllSubsBeforeWriting() throws Exception {
        addSub("ok.conf");
        bakReplaceBadSubNameRejected();
        assertFalse(Files.exists(keep.resolveSibling("ok.conf")));
    }

    @Test void bakReplaceBadSettingRejected() throws Exception {
        settings.set("nginxPath", tmp.resolve("none/nginx.conf").toString());
        rejected("confStr.nginxPathInvalid");
        assertFalse(Files.exists(tmp.resolve("none")));
        Path other = Files.writeString(tmp.resolve("c$.conf"), "other");
        settings.set("nginxPath", other.toString());
        rejected("confStr.nginxPathInvalid");
        assertEquals("other", Files.readString(other));
    }

    @Test void bakReplaceRejectsStoredNonConf() throws Exception {
        Path secret = Files.writeString(tmp.resolve("secret.txt"), "S3CRET");
        settings.set("nginxPath", secret.toString());
        rejected("confStr.nginxPathInvalid");
        assertEquals("S3CRET", Files.readString(secret));
    }
}
