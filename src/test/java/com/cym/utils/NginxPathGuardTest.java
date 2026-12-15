package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;
import static com.cym.utils.NginxPathGuard.Kind.*;

import java.nio.file.*;
import java.util.Optional;
import java.util.function.Predicate;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class NginxPathGuardTest {
    @TempDir Path tmp;

    @Test void acceptsSafeCommands() {
        for (String exe : new String[]{"nginx", "openresty", "nginx.exe", "openrestys.exe"})
            assertEquals(Optional.of(exe), NginxPathGuard.check(EXE, exe));
    }

    @Test void acceptsExistingExecutable() throws Exception {
        Path exe = Files.createFile(Files.createDirectory(tmp.resolve("sbin")).resolve("nginx"));
        assertEquals(Optional.of(exe.toString().replace('\\', '/')), NginxPathGuard.check(EXE, exe.toString()));
    }

    @Test void windowsBackslashNormalized() {
        String path = "C:/nginx/nginx.exe";
        Predicate<String> exists = path::equals;
        for (String form : new String[]{path, path.replace('/', '\\')})
            assertEquals(Optional.of(path), NginxPathGuard.check(EXE, form, exists));
    }

    @Test void chineseDirectoryAccepted() throws Exception {
        Path dir = Files.createDirectory(tmp.resolve("中文目錄"));
        Path exe = Files.createFile(dir.resolve("nginx"));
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
}
