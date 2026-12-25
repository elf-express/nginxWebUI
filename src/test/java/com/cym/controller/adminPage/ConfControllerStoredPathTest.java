package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;
import com.cym.config.HomeConfig;
import com.cym.ext.ConfExt;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.service.ConfService;
import com.cym.service.NginxTestService;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.NginxPathGuard;

import java.util.List;
import java.util.Map;

/** E-634：已存的 nginxPath 不合格（不是 .conf）時，不能拿來讀檔、寫檔或重載；頁面資料與校驗照舊 */
class ConfControllerStoredPathTest {
    @TempDir Path tmp;
    Path secret;
    String reloadCmd;
    int checks;
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final MessageUtils messages = TestMessages.load();
    final ConfController controller = new ConfController() {
        @Override String execReload(String cmd) { reloadCmd = cmd; return ""; }
    };

    @BeforeEach void setup() throws Exception {
        NginxPathGuard.configure(null, List.of());
        secret = Files.writeString(tmp.resolve("secret.txt"), "S3CRET");
        settings.set("nginxPath", secret.toString());
        settings.set("nginxExe", "nginx");
        controller.settingService = settings;
        HomeConfig home = new HomeConfig();
        home.home = tmp.toString().replace('\\', '/') + "/";
        ReflectUtil.setFieldValue(controller, "homeConfig", home);
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        controller.nginxTestService = new NginxTestService() {
            @Override public NginxTestResult test(String exe, String dir, ConfPayload payload) {
                checks++;
                return new NginxTestResult(true, "c", "ok", false);
            }
        };
        controller.confService = new ConfService() {
            @Override public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
                ConfExt ext = new ConfExt();
                ext.setFileList(List.of());
                return ext;
            }
        };
    }

    @AfterEach void tearDown() {
        NginxPathGuard.resetDefaults();
    }

    void assertInvalid(JsonResult result) throws Exception {
        assertFalse(result.isSuccess());
        assertNotNull(messages.get("confStr.nginxPathInvalid"));
        assertEquals(messages.get("confStr.nginxPathInvalid"), result.getMsg());
        assertFalse(JSONUtil.toJsonStr(result).contains("S3CRET"));
        assertEquals("S3CRET", Files.readString(secret));
    }

    @Test void pageDataStillReturnsStoredValue() {
        Map<?, ?> data = (Map<?, ?>) controller.pageData().getObj();
        assertEquals(secret.toString(), data.get("nginxPath"));
    }

    @Test void loadOrgRejectsStoredNonConf() throws Exception {
        assertInvalid(controller.loadOrg(secret.toString()));
    }

    @Test void loadOrgKeepsOtherMessages() throws Exception {
        assertEquals(messages.get("confStr.notExist"), controller.loadOrg("").getMsg());
        settings.set("nginxPath", tmp.toString());
        assertEquals(messages.get("confStr.error2"), controller.loadOrg(tmp.toString()).getMsg());
        String missing = tmp.resolve("x.conf").toString();
        settings.set("nginxPath", missing);
        assertEquals(messages.get("confStr.notExist"), controller.loadOrg(missing).getMsg());
    }

    @Test void replaceRejectsStoredNonConf() throws Exception {
        assertInvalid(controller.replace("{\"nginxContent\":\"" + cn.hutool.core.codec.Base64.encode("x") + "\"}", "tester"));
        assertFalse(Files.exists(tmp.resolve("conf.d")));
    }

    @Test void reloadWithoutParamsRejectsStoredNonConf() throws Exception {
        assertInvalid(controller.reload(null, null, null));
        assertNull(reloadCmd);
    }

    @Test void checkDetailStillWorks() {
        JsonResult result = controller.checkDetail(null, null, null, "{}");
        assertTrue(result.isSuccess());
        assertEquals(1, checks);
    }
}
