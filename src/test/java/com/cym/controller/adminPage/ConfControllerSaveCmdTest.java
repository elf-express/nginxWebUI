package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.NginxPathGuard;

import cn.hutool.core.util.ReflectUtil;

/** E-634 D-HC10：saveCmd 每個鍵分「沒送／空字串／不合格」，有不合格的鍵就回失敗並保留合格的鍵 */
class ConfControllerSaveCmdTest {
    @TempDir Path tmp;
    String conf, dir;
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final MessageUtils messages = TestMessages.load();
    final ConfController controller = new ConfController();

    @BeforeEach void setup() throws Exception {
        NginxPathGuard.configure(null, List.of());
        conf = Files.writeString(tmp.resolve("nginx.conf"), "events {}").toString().replace('\\', '/');
        dir = tmp.toString().replace('\\', '/');
        controller.settingService = settings;
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        settings.set("nginxExe", "openresty");
    }

    @AfterEach void resetPathGuard() { NginxPathGuard.resetDefaults(); }

    @Test void mixedResultSavesValidAndReportsInvalid() {
        JsonResult result = controller.saveCmd(null, "/bin/sh", dir);
        assertFalse(result.isSuccess());
        assertEquals("500", result.getStatus());
        assertEquals(messages.get("confStr.nginxPathInvalid"), result.getMsg());
        Map<?, ?> obj = (Map<?, ?>) result.getObj();
        assertEquals(dir, obj.get("nginxDir"));
        assertNull(obj.get("nginxExe"));
        assertEquals(dir, settings.get("nginxDir"));
        assertEquals("openresty", settings.get("nginxExe"));
    }

    @Test void onlyValidPathSucceeds() {
        JsonResult result = controller.saveCmd(conf, null, null);
        assertTrue(result.isSuccess());
        assertEquals(conf, ((Map<?, ?>) result.getObj()).get("nginxPath"));
        assertEquals(conf, settings.get("nginxPath"));
        assertEquals("openresty", settings.get("nginxExe"));
        assertFalse(settings.values.containsKey("nginxDir"));
    }

    @Test void emptyStringClearsAndSucceeds() {
        settings.set("nginxDir", dir);
        JsonResult result = controller.saveCmd(null, null, "");
        assertTrue(result.isSuccess());
        assertEquals("", settings.get("nginxDir"));
        assertEquals("", ((Map<?, ?>) result.getObj()).get("nginxDir"));
    }

    @Test void nothingSentIsNotFailure() {
        JsonResult result = controller.saveCmd(null, null, null);
        assertTrue(result.isSuccess());
        assertEquals("200", result.getStatus());
        assertEquals(Map.of("nginxExe", "openresty"), settings.values);
    }

    @Test void allInvalidStoresNothing() throws Exception {
        settings.set("nginxPath", conf);
        settings.set("nginxDir", dir);
        String txt = Files.writeString(tmp.resolve("secret.txt"), "S3CRET").toString().replace('\\', '/');
        JsonResult result = controller.saveCmd(txt, "/bin/sh", dir + "/missing");
        assertFalse(result.isSuccess());
        assertEquals(messages.get("confStr.nginxPathInvalid"), result.getMsg());
        assertEquals(conf, settings.get("nginxPath"));
        assertEquals("openresty", settings.get("nginxExe"));
        assertEquals(dir, settings.get("nginxDir"));
    }
}
