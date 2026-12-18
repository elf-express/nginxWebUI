package com.cym.config;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.service.UploadTicketService;
import com.cym.utils.NginxPathGuard;
import com.cym.utils.NginxPathGuard.Kind;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.ReflectUtil;

/** E-634：啟動時 configurePathGuard 設定的目錄限制 */
class InitConfigPathGuardTest {
    @TempDir Path systemTmp;
    Path base, home, upload, allowed;

    @BeforeEach void setup() throws Exception {
        // @TempDir 在系統暫存目錄底下，home、上傳根目錄與允許目錄要建在它之外
        base = Path.of("target").toAbsolutePath().resolve("e634-guard-" + UUID.randomUUID());
        Files.createDirectories(base);
        Assumptions.assumeFalse(base.toRealPath().startsWith(FileUtil.getTmpDir().toPath().toRealPath()),
                "target is inside the system temp dir");
        home = Files.createDirectory(base.resolve("home"));
        upload = Files.createDirectory(base.resolve("upload"));
        allowed = Files.createDirectory(base.resolve("allowed"));
        HomeConfig homeConfig = new HomeConfig();
        homeConfig.home = home.toString().replace('\\', '/') + "/";
        UploadTicketService uploads = new UploadTicketService();
        ReflectUtil.setFieldValue(uploads, "tmpRoot", upload.toFile());
        InitConfig init = new InitConfig();
        ReflectUtil.setFieldValue(init, "homeConfig", homeConfig);
        ReflectUtil.setFieldValue(init, "uploadTicketService", uploads);
        init.configurePathGuard();
    }

    @AfterEach void cleanup() throws IOException {
        NginxPathGuard.resetDefaults();
        if (base != null) {
            FileUtil.del(base.toFile());
        }
    }

    static Path exe(Path dir) throws Exception {
        Files.createDirectories(dir);
        Path p = Files.createFile(dir.resolve("nginx"));
        p.toFile().setExecutable(true);
        return p;
    }

    @Test void startupConfigForbidsUploadCertAndSystemTemp() throws Exception {
        Path cert = exe(home.resolve("cert"));
        Path up = exe(upload);
        Path sys = exe(systemTmp.resolve("bin"));
        Path ok = exe(allowed);
        assertAll(
                () -> assertTrue(NginxPathGuard.check(Kind.EXE, cert.toString()).isEmpty(), "cert"),
                () -> assertTrue(NginxPathGuard.check(Kind.EXE, up.toString()).isEmpty(), "upload"),
                () -> assertTrue(NginxPathGuard.check(Kind.EXE, sys.toString()).isEmpty(), "system temp"),
                () -> assertTrue(NginxPathGuard.check(Kind.EXE, ok.toString()).isPresent(), "allowed"));
    }

    @Test void startupConfigForbidsConfInsideHomeTemp() throws Exception {
        Path inTemp = Files.createFile(Files.createDirectory(home.resolve("temp")).resolve("nginx.conf"));
        Path inHome = Files.createFile(home.resolve("nginx.conf"));
        assertAll(
                () -> assertTrue(NginxPathGuard.check(Kind.CONF, inTemp.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(Kind.CONF, inHome.toString()).isPresent()));
    }
}
