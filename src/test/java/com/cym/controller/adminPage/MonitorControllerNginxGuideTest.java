package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.util.ReflectUtil;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

class MonitorControllerNginxGuideTest {
    @TempDir Path tmp;
    final MonitorController controller = new MonitorController();
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final MessageUtils messages = TestMessages.load();

    @BeforeEach void setup() {
        com.cym.utils.NginxPathGuard.configure(null, java.util.List.of());
        controller.settingService = settings;
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
    }

    @org.junit.jupiter.api.AfterEach void resetPathGuard() { com.cym.utils.NginxPathGuard.resetDefaults(); }

    @Test void rejectsCommandSubstitution() {
        settings.set("nginxDir", tmp.toString());
        settings.set("nginxExe", "nginx");
        JsonResult result = controller.addNginxGiudeOver("", "nginx$(invalid)");
        assertFalse(result.isSuccess());
        assertEquals(messages.get("confStr.nginxPathInvalid"), result.getMsg());
        assertEquals(Map.of("nginxDir", tmp.toString(), "nginxExe", "nginx"), settings.values);
    }

    @Test void writesGoodValues() {
        assertTrue(controller.addNginxGiudeOver(tmp.toString(), "nginx").isSuccess());
        assertEquals(Map.of("nginxDir", tmp.toString().replace('\\', '/'), "nginxExe", "nginx"), settings.values);
    }

    @Test void windowsPathStoredNormalized() throws Exception {
        Path exePath = Files.createFile(Files.createDirectory(tmp.resolve("win")).resolve("nginx.exe"));
        exePath.toFile().setExecutable(true);
        String exe = exePath.toString();
        assertTrue(controller.addNginxGiudeOver("", exe.replace('/', '\\')).isSuccess());
        assertEquals(exe.replace('\\', '/'), settings.get("nginxExe"));
    }

    @Test void emptyStillSaved() {
        assertTrue(controller.addNginxGiudeOver("", "").isSuccess());
        assertEquals(Map.of("nginxDir", "", "nginxExe", ""), settings.values);
        assertTrue(controller.addNginxGiudeOver(null, null).isSuccess());
        assertEquals(2, settings.values.size());
        assertNull(settings.get("nginxDir"));
        assertNull(settings.get("nginxExe"));
    }
}
