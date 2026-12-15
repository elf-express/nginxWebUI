package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import com.cym.testsupport.LogCapture;

@EnabledOnOs(OS.LINUX)
class NginxServiceExecRecheckTest {
    @TempDir Path tmp;
    final NginxService service = new NginxService();
    final Map<String, String> values = new HashMap<>();
    final List<String> commands = new ArrayList<>();

    @BeforeEach void setUp() {
        service.settingService = new SettingService() {
            @Override public String get(String key) { return values.get(key); }
        };
        service.versionExec = cmd -> {
            commands.add(cmd);
            return "nginx version: nginx/1.28.0";
        };
    }

    @Test void versionBadSettingNotExecuted() {
        values.put("nginxExe", "nginx$(id)");
        try (LogCapture log = LogCapture.attach(NginxService.class)) {
            assertNull(service.getNginxVersion());
            assertTrue(commands.isEmpty());
            assertEquals(List.of("nginxExe is not a safe nginx path, skip version"), log.messages());
        }
    }

    @Test void versionEmptyUsesNginx() {
        values.put("nginxExe", "");
        assertEquals("1.28.0", service.getNginxVersion());
        assertEquals(List.of("nginx -v 2>&1"), commands);
    }

    @Test void versionGoodSameString() throws Exception {
        String exe = Files.createFile(Files.createDirectory(tmp.resolve("sbin")).resolve("nginx")).toString();
        values.put("nginxExe", exe);
        assertEquals("1.28.0", service.getNginxVersion());
        assertEquals(List.of(exe + " -v 2>&1"), commands);
    }
}
