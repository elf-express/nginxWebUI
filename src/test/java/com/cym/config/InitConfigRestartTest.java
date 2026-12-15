package com.cym.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.util.ReflectUtil;
import com.cym.service.SettingService;
import com.cym.testsupport.LogCapture;

class InitConfigRestartTest {
    @TempDir Path tmp;
    final InitConfig config = new InitConfig();
    final Map<String, String> values = new HashMap<>();
    final List<String> commands = new ArrayList<>();
    String conf;

    @BeforeEach void setUp() throws Exception {
        conf = Files.createFile(tmp.resolve("nginx.conf")).toString().replace('\\', '/');
        values.putAll(Map.of("nginxExe", "nginx", "nginxPath", conf, "nginxDir", ""));
        ReflectUtil.setFieldValue(config, "settingService", new SettingService() {
            @Override public String get(String key) { return values.get(key); }
        });
        config.shellExec = cmd -> { commands.add(cmd); return ""; };
    }

    @Test void restartGoodSettingSameStrings() {
        config.restartNginx();
        String dir = tmp.toString().replace('\\', '/');
        values.put("nginxDir", dir);
        config.restartNginx();
        assertEquals(List.of("pkill -9 nginx", "nginx -c " + conf,
                "pkill -9 nginx", "nginx -c " + conf + " -p " + dir), commands);
    }

    void assertRestartRejected(String key, String value) {
        String original = values.put(key, value);
        try (LogCapture log = LogCapture.attach(InitConfig.class)) {
            config.restartNginx();
            assertTrue(commands.isEmpty());
            assertEquals(List.of(key + " is not a safe nginx path, skip restart"), log.messages());
        }
        values.put(key, original);
    }

    @Test void restartSkipsPkillWhenInvalid() throws Exception {
        assertRestartRejected("nginxExe", "nginx$(id)");
        assertRestartRejected("nginxPath", tmp.resolve("none.conf").toString());
        assertRestartRejected("nginxDir", Files.createDirectory(tmp.resolve("a$b")).toString());
    }

    @Test void restartEmptySilent() {
        try (LogCapture log = LogCapture.attach(InitConfig.class)) {
            values.put("nginxExe", "");
            config.restartNginx();
            values.put("nginxExe", "nginx");
            values.put("nginxPath", "");
            config.restartNginx();
            assertTrue(commands.isEmpty());
            assertTrue(log.messages().isEmpty());
        }
    }

    @Test void restartNullDirAccepted() {
        values.remove("nginxDir");
        config.restartNginx();
        assertEquals(List.of("pkill -9 nginx", "nginx -c " + conf), commands);
    }
}
