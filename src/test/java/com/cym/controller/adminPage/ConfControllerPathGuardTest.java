package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.util.ReflectUtil;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.service.HaAppliedConf;
import com.cym.service.HaAutoSyncService;
import com.cym.service.NginxTestService;
import com.cym.service.SettingService;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

class ConfControllerPathGuardTest {
    static class Settings extends SettingService {
        final Map<String, String> values = new HashMap<>();
        @Override public void set(String key, String value) { values.put(key, value); }
        @Override public String get(String key) { return values.get(key); }
    }

    @TempDir Path tmp;
    String conf, badExe, reloadCmd, checkedDir;
    int checks;
    final Settings settings = new Settings();
    final MessageUtils messages = TestMessages.load();
    final ConfController controller = new ConfController() {
        @Override String execReload(String cmd) { reloadCmd = cmd; return ""; }
    };

    @BeforeEach void setup() throws Exception {
        conf = Files.writeString(tmp.resolve("nginx.conf"), "events {}").toString();
        badExe = Files.createFile(Files.createDirectory(tmp.resolve("a$b")).resolve("nginx")).toString();
        controller.settingService = settings;
        controller.haAutoSyncService = new HaAutoSyncService() {
            @Override public void trigger() {
            }
        };
        controller.haAppliedConf = new HaAppliedConf() {
            @Override public Map<String, String> beforeReload() {
                return null;
            }
        };
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        controller.nginxTestService = new NginxTestService() {
            @Override public NginxTestResult test(String exe, String dir, ConfPayload payload) {
                checks++;
                checkedDir = dir;
                return new NginxTestResult(true, "c", "ok", false);
            }
        };
    }

    void assertRejected(JsonResult result) {
        assertFalse(result.isSuccess());
        assertNotNull(messages.get("confStr.nginxPathInvalid"));
        assertEquals(messages.get("confStr.nginxPathInvalid"), result.getMsg());
    }

    @Test void saveCmdRejectsDollarFile() {
        settings.set("nginxExe", "openresty");
        Map<?, ?> result = (Map<?, ?>) controller.saveCmd(null, badExe, null).getObj();
        assertNull(result.get("nginxExe"));
        assertEquals("openresty", settings.get("nginxExe"));
        controller.saveCmd(null, "nginx", null);
        assertEquals("nginx", settings.get("nginxExe"));
    }

    @Test void saveCmdKeepsEmptyAndNullRules() {
        controller.saveCmd(null, null, null);
        assertTrue(settings.values.isEmpty());
        controller.saveCmd("", "", "");
        assertEquals(Map.of("nginxPath", "", "nginxDir", "", "nginxExe", ""), settings.values);
    }

    @Test void reloadRejectsBadParams() {
        assertRejected(controller.reload(conf, badExe, ""));
        assertRejected(controller.reload("", "nginx", ""));
        assertRejected(controller.reload(conf, "nginx", tmp.resolve("x$").toString()));
        assertNull(reloadCmd);
    }

    @Test void reloadAcceptsGoodParams() {
        assertTrue(controller.reload(conf, "nginx", "").isSuccess());
        assertEquals("nginx -s reload -c " + conf.replace('\\', '/'), reloadCmd);
    }

    @Test void reloadNullReadsSetting() {
        settings.set("nginxExe", "nginx");
        settings.set("nginxPath", conf);
        assertTrue(controller.reload(null, null, null).isSuccess());
        assertEquals("nginx -s reload -c " + conf.replace('\\', '/'), reloadCmd);
    }

    @Test void checkRejectsBadExe() {
        assertRejected(controller.check(null, badExe, "", "{}"));
        assertRejected(controller.checkDetail(null, badExe, "", "{}"));
        assertEquals(0, checks);
    }

    @Test void checkIgnoresNginxPathParam() {
        assertTrue(controller.check(tmp.resolve("none$.conf").toString(), "nginx", "", "{}").isSuccess());
        assertTrue(controller.checkDetail(tmp.resolve("none$.conf").toString(), "nginx", "", "{}").isSuccess());
        assertEquals(2, checks);
    }

    @Test void checkAcceptsGoodParams() {
        assertTrue(controller.check(null, "nginx", tmp.toString(), "{}").isSuccess());
        assertEquals(1, checks);
        assertEquals(tmp.toString().replace('\\', '/'), checkedDir);
    }
}
