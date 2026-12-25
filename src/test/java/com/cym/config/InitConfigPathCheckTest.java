package com.cym.config;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.service.SettingService;
import com.cym.testsupport.LogCapture;
import com.cym.utils.NginxPathGuard;

import cn.hutool.core.util.ReflectUtil;

/** E-634：啟動時對已存的 nginxPath、nginxExe、nginxDir 各記一行，只印鍵名、不改值 */
class InitConfigPathCheckTest {
    @TempDir Path tmp;
    final InitConfig config = new InitConfig();
    final Map<String, String> values = new HashMap<>();

    @BeforeEach void setUp() {
        NginxPathGuard.configure(null, List.of());
        ReflectUtil.setFieldValue(config, "settingService", new SettingService() {
            @Override public String get(String key) { return values.get(key); }
            @Override public void set(String key, String value) { values.put(key, value); }
        });
    }

    @AfterEach void tearDown() {
        NginxPathGuard.resetDefaults();
    }

    @Test void warnsOncePerUnusableKey() throws Exception {
        Path secret = Files.writeString(tmp.resolve("secret.txt"), "S3CRET");
        values.put("nginxPath", secret.toString());
        values.put("nginxExe", tmp.resolve("none/nginx").toString());
        values.put("nginxDir", tmp.resolve("none-dir").toString());
        Map<String, String> before = new HashMap<>(values);
        try (LogCapture log = LogCapture.attach(InitConfig.class)) {
            config.warnUnusablePaths();
            List<String> messages = log.messages();
            assertEquals(3, messages.size(), messages.toString());
            assertTrue(messages.get(0).contains("nginxPath"));
            assertTrue(messages.get(1).contains("nginxExe"));
            assertTrue(messages.get(2).contains("nginxDir"));
            for (String line : messages) {
                assertFalse(line.contains("secret.txt"), line);
                assertFalse(line.contains("none"), line);
            }
        }
        assertEquals(before, values);
    }

    @Test void missingConfIsReported() {
        values.put("nginxPath", tmp.resolve("x.conf").toString());
        try (LogCapture log = LogCapture.attach(InitConfig.class)) {
            config.warnUnusablePaths();
            assertEquals(1, log.messages().size(), log.messages().toString());
            assertTrue(log.messages().get(0).contains("nginxPath"));
        }
    }

    @Test void silentWhenUsableOrEmpty() throws Exception {
        Path conf = Files.writeString(tmp.resolve("nginx.conf"), "events {}");
        try (LogCapture log = LogCapture.attach(InitConfig.class)) {
            values.put("nginxPath", conf.toString());
            values.put("nginxExe", "nginx");
            values.put("nginxDir", "");
            config.warnUnusablePaths();
            values.put("nginxPath", "");
            values.put("nginxExe", "");
            config.warnUnusablePaths();
            values.clear();
            config.warnUnusablePaths();
            assertTrue(log.messages().isEmpty(), log.messages().toString());
        }
    }
}
