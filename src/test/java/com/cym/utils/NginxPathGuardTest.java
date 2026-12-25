package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;
import static com.cym.utils.NginxPathGuard.Kind.*;

import java.nio.file.*;
import java.util.List;
import java.util.Optional;
import java.util.function.Predicate;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

class NginxPathGuardTest {
    @TempDir Path tmp;

    @BeforeEach void noDirLimits() { NginxPathGuard.configure(null, List.of()); }

    @AfterEach void restoreDefaults() { NginxPathGuard.resetDefaults(); }

    static Path exe(Path file) throws Exception {
        Files.createDirectories(file.getParent());
        Path p = Files.createFile(file);
        p.toFile().setExecutable(true);
        return p;
    }

    @Test void acceptsSafeCommands() {
        for (String exe : new String[]{"nginx", "openresty", "nginx.exe", "openrestys.exe"})
            assertEquals(Optional.of(exe), NginxPathGuard.check(EXE, exe));
    }

    @Test void acceptsExistingExecutable() throws Exception {
        Path exe = exe(tmp.resolve("sbin/nginx"));
        assertEquals(Optional.of(exe.toString().replace('\\', '/')), NginxPathGuard.check(EXE, exe.toString()));
    }

    @Test void windowsBackslashNormalized() {
        String path = "C:/nginx/nginx.exe";
        Predicate<String> exists = path::equals;
        for (String form : new String[]{path, path.replace('/', '\\')})
            assertEquals(Optional.of(path), NginxPathGuard.check(EXE, form, exists, exists, Path::of));
    }

    @Test void chineseDirectoryAccepted() throws Exception {
        Path dir = Files.createDirectory(tmp.resolve("中文目錄"));
        Path exe = exe(dir.resolve("nginx"));
        assertEquals(Optional.of(exe.toString().replace('\\', '/')), NginxPathGuard.check(EXE, exe.toString()));
        assertEquals(Optional.of(dir.toString().replace('\\', '/')), NginxPathGuard.check(DIR, dir.toString()));
    }

    @Test void rejectsShellCharacters() {
        for (char c : "$`(){}[]*?!~<>|&;'\"#%^ \n\t\0".toCharArray())
            for (NginxPathGuard.Kind kind : NginxPathGuard.Kind.values())
                assertTrue(NginxPathGuard.check(kind, "x" + c + "/nginx", p -> true).isEmpty());
    }

    @Test void rejectsExistingFileWithDollar() throws Exception {
        Path exe = Files.createFile(Files.createDirectory(tmp.resolve("a$b")).resolve("nginx"));
        assertTrue(NginxPathGuard.check(EXE, exe.toString()).isEmpty());
    }

    @Test void rejectsMissingPath() {
        for (NginxPathGuard.Kind kind : NginxPathGuard.Kind.values())
            assertTrue(NginxPathGuard.check(kind, tmp.resolve("none/nginx").toString()).isEmpty());
    }

    @Test void rejectsExistingWrongName() throws Exception {
        Path exe = Files.createFile(tmp.resolve("sh"));
        assertTrue(NginxPathGuard.check(EXE, exe.toString()).isEmpty());
    }

    @Test void rejectsWrongPathTypesAndSuffixOnlyNames() throws Exception {
        Path directory = Files.createDirectory(tmp.resolve("nginx"));
        Path file = Files.createFile(tmp.resolve("config.conf"));
        assertAll(
                () -> assertTrue(NginxPathGuard.check(EXE, directory.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(CONF, directory.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(DIR, file.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(CONF, file.toString()).isPresent()));
        for (String name : new String[]{"nginx", "openresty", "nginx.exe", "openrestys.exe"}) {
            Path suffixOnly = Files.createFile(tmp.resolve("other-" + name));
            assertTrue(NginxPathGuard.check(EXE, suffixOnly.toString()).isEmpty(), name);
        }
    }

    @Test
    @org.junit.jupiter.api.condition.DisabledOnOs(org.junit.jupiter.api.condition.OS.WINDOWS)
    void acceptsSymlinkWithAllowedNameToRegularFile() throws Exception {
        Path file = exe(tmp.resolve("server"));
        Path link = Files.createSymbolicLink(tmp.resolve("nginx"), file);
        assertTrue(NginxPathGuard.check(EXE, link.toString()).isPresent());
        Files.delete(file);
        assertTrue(NginxPathGuard.check(EXE, link.toString()).isEmpty());
    }

    @Test void emptyRules() {
        assertEquals(Optional.of(""), NginxPathGuard.check(DIR, ""));
        assertTrue(NginxPathGuard.check(EXE, "").isEmpty());
        assertTrue(NginxPathGuard.check(CONF, "").isEmpty());
        for (NginxPathGuard.Kind kind : NginxPathGuard.Kind.values())
            assertTrue(NginxPathGuard.check(kind, null).isEmpty());
    }

    @Test void confdChild() {
        for (String name : new String[]{"www.a.com.conf", "upstreams.backend.conf", "crowdsec_http.conf", "a b.conf"})
            assertTrue(NginxPathGuard.isConfdChild("/x", name));
        for (String name : new String[]{"../x.conf", "a/../../x.conf", "/tmp/x.conf", "a\\..\\..\\x.conf", "a\\x.conf", ".", "..", "", null})
            assertFalse(NginxPathGuard.isConfdChild("/x", name));
    }

    @Test void confRequiresConfSuffix() throws Exception {
        Path txt = Files.writeString(tmp.resolve("secret.txt"), "S3CRET");
        Path suffixOnly = Files.createFile(tmp.resolve(".conf"));
        Path bak = Files.createFile(tmp.resolve("a.conf.bak"));
        Path dirNamed = Files.createDirectory(tmp.resolve("d.conf"));
        Path ok = Files.createFile(tmp.resolve("nginx.conf"));
        Path upper = Files.createFile(Files.createDirectory(tmp.resolve("upper")).resolve("Nginx.CONF"));
        assertAll(
                () -> assertTrue(NginxPathGuard.check(CONF, txt.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(CONF, suffixOnly.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(CONF, bak.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(CONF, dirNamed.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(CONF, ok.toString()).isPresent()),
                () -> assertTrue(NginxPathGuard.check(CONF, upper.toString()).isPresent()));
    }

    @Test void confTrailingSlashRejected() throws Exception {
        Path ok = Files.createFile(tmp.resolve("nginx.conf"));
        assertTrue(NginxPathGuard.check(CONF, ok + "/", p -> true).isEmpty());
        assertTrue(NginxPathGuard.check(CONF, ok + "/").isEmpty());
    }

    @Test void confInsideCheckTempDirRejected() throws Exception {
        Path inTemp = Files.createFile(Files.createDirectory(tmp.resolve("temp")).resolve("nginx.conf"));
        Path temp2 = Files.createFile(Files.createDirectory(tmp.resolve("temp2")).resolve("nginx.conf"));
        Path other = Files.createFile(Files.createDirectory(tmp.resolve("other")).resolve("nginx.conf"));
        NginxPathGuard.configure(tmp.resolve("temp"), List.of());
        assertAll(
                () -> assertTrue(NginxPathGuard.check(CONF, inTemp.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(CONF, temp2.toString()).isPresent()),
                () -> assertTrue(NginxPathGuard.check(CONF, other.toString()).isPresent()));
    }

    @Test @DisabledOnOs(OS.WINDOWS)
    void confSymlinkIntoCheckTempDirRejected() throws Exception {
        Path inTemp = Files.createFile(Files.createDirectory(tmp.resolve("temp")).resolve("nginx.conf"));
        Path link = Files.createSymbolicLink(tmp.resolve("link.conf"), inTemp);
        NginxPathGuard.configure(tmp.resolve("temp"), List.of());
        assertTrue(NginxPathGuard.check(CONF, link.toString()).isEmpty());
    }

    @Test void confCheckTempDirMissingIsSkipped() throws Exception {
        Path ok = Files.createFile(tmp.resolve("nginx.conf"));
        NginxPathGuard.configure(tmp.resolve("none"), List.of());
        assertTrue(NginxPathGuard.check(CONF, ok.toString()).isPresent());
    }

    @Test void exeRequiresExecutePermission() throws Exception {
        Path probe = Files.createFile(tmp.resolve("probe"));
        Assumptions.assumeFalse(Files.isExecutable(probe), "file system ignores the execute bit");
        Path plain = Files.createFile(Files.createDirectory(tmp.resolve("ok")).resolve("nginx"));
        assertTrue(NginxPathGuard.check(EXE, plain.toString()).isEmpty());
        assertTrue(plain.toFile().setExecutable(true));
        assertTrue(NginxPathGuard.check(EXE, plain.toString()).isPresent());
    }

    @Test void exeInsideForbiddenDirRejected() throws Exception {
        Path up = exe(tmp.resolve("up/nginx"));
        Path cert = exe(tmp.resolve("cert/sub/nginx"));
        Path ok = exe(tmp.resolve("ok/nginx"));
        NginxPathGuard.configure(null, List.of(tmp.resolve("up"), tmp.resolve("cert")));
        assertAll(
                () -> assertTrue(NginxPathGuard.check(EXE, up.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(EXE, cert.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(EXE, ok.toString()).isPresent()));
    }

    @Test @DisabledOnOs(OS.WINDOWS)
    void exeSymlinkIntoForbiddenDirRejected() throws Exception {
        Path real = exe(tmp.resolve("up/real/nginx"));
        Files.createDirectory(tmp.resolve("ok"));
        Path link = Files.createSymbolicLink(tmp.resolve("ok/nginx"), real);
        NginxPathGuard.configure(null, List.of(tmp.resolve("up")));
        assertTrue(NginxPathGuard.check(EXE, link.toString()).isEmpty());
    }

    @Test void exeDotDotIntoForbiddenDirRejected() throws Exception {
        exe(tmp.resolve("cert/nginx"));
        Files.createDirectory(tmp.resolve("allowed"));
        NginxPathGuard.configure(null, List.of(tmp.resolve("cert")));
        assertTrue(NginxPathGuard.check(EXE, tmp.resolve("allowed") + "/../cert/nginx").isEmpty());
    }

    @Test void missingForbiddenDirIsSkipped() throws Exception {
        Path ok = exe(tmp.resolve("ok/nginx"));
        NginxPathGuard.configure(null, List.of(tmp.resolve("none")));
        assertTrue(NginxPathGuard.check(EXE, ok.toString()).isPresent());
    }

    @Test void unresolvableRealPathRejected() {
        assertTrue(NginxPathGuard.check(EXE, "/opt/nginx/sbin/nginx", p -> true, p -> true, p -> null).isEmpty());
    }

    @Test void resetDefaultsRestoresDefaults() throws Exception {
        Path conf = Files.createFile(Files.createDirectory(tmp.resolve("temp")).resolve("nginx.conf"));
        Path ok = exe(tmp.resolve("ok/nginx"));
        NginxPathGuard.configure(tmp.resolve("temp"), List.of());
        assertTrue(NginxPathGuard.check(CONF, conf.toString()).isEmpty());
        NginxPathGuard.resetDefaults();
        assertAll(
                () -> assertTrue(NginxPathGuard.check(CONF, conf.toString()).isPresent()),
                () -> assertTrue(NginxPathGuard.check(EXE, ok.toString()).isEmpty()),
                () -> assertTrue(NginxPathGuard.check(EXE, "nginx").isPresent()));
    }
}
