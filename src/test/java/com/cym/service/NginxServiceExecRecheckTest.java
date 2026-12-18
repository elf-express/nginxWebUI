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
    static final String CONFIGURE_ARGS = "configure arguments: --with-http_ssl_module";
    @TempDir Path tmp;
    final NginxService service = new NginxService();
    final Map<String, String> values = new HashMap<>();
    final List<String> commands = new ArrayList<>();

    final List<List<String>> configureCalls = new ArrayList<>();

    @BeforeEach void setUp() {
        com.cym.utils.NginxPathGuard.configure(null, java.util.List.of());
        service.settingService = new SettingService() {
            @Override public String get(String key) { return values.get(key); }
        };
        service.configureArgsExec = args -> {
            configureCalls.add(List.copyOf(args));
            return CONFIGURE_ARGS;
        };
        service.versionExec = cmd -> {
            commands.add(cmd);
            return "nginx version: nginx/1.28.0";
        };
    }

    @org.junit.jupiter.api.AfterEach void resetPathGuard() { com.cym.utils.NginxPathGuard.resetDefaults(); }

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
        Path exePath = Files.createFile(Files.createDirectory(tmp.resolve("sbin")).resolve("nginx"));
        exePath.toFile().setExecutable(true);
        String exe = exePath.toString();
        values.put("nginxExe", exe);
        assertEquals("1.28.0", service.getNginxVersion());
        assertEquals(List.of(exe + " -v 2>&1"), commands);
    }

    @Test void configureArgsBadSettingNotExecuted() {
        values.put("nginxExe", "nginx$(id)");
        try (LogCapture log = LogCapture.attach(NginxService.class)) {
            assertNull(service.getNginxConfigureArgs());
            assertTrue(configureCalls.isEmpty());
            assertEquals(List.of("nginxExe is not a safe nginx path, skip configure args"), log.messages());
        }
    }

    @Test void configureArgsEmptyUsesNginx() {
        values.put("nginxExe", "");
        assertEquals(CONFIGURE_ARGS, service.getNginxConfigureArgs());
        assertEquals(List.of(List.of("nginx", "-V")), configureCalls);
    }

    @Test void configureArgsGoodSameList() throws Exception {
        Path exePath = Files.createFile(Files.createDirectory(tmp.resolve("sbin")).resolve("nginx"));
        exePath.toFile().setExecutable(true);
        String exe = exePath.toString();
        values.put("nginxExe", exe);
        assertEquals(CONFIGURE_ARGS, service.getNginxConfigureArgs());
        assertEquals(List.of(List.of(exe, "-V")), configureCalls);
    }
}
