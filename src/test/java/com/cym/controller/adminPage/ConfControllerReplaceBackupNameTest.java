package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.codec.Base64;
import cn.hutool.json.JSONObject;
import com.cym.utils.JsonResult;

/** E-844：替換建立的備份照實際寫進 conf.d 的檔名存子檔，還原後得到同樣的 conf.d */
class ConfControllerReplaceBackupNameTest {
    static final String REPLACED = "http {\n    include conf.d/my_site.conf;\n}\n";

    @TempDir Path tmp;
    final BakControllerRestoreLockTest restore = new BakControllerRestoreLockTest();

    @BeforeEach void setup() throws Exception {
        restore.tmp = tmp;
        restore.setup();
    }

    @AfterEach void tearDown() {
        restore.tearDown();
    }

    static void succeeded(JsonResult result) {
        assertTrue(result.isSuccess(), result.getMsg());
    }

    Map<String, String> confd() throws IOException {
        return restore.disk().subs();
    }

    /** conf.d 是空的時候替換，清單是 my site.conf；回傳新備份的 id */
    String replaceWithSpacedName() throws IOException {
        Files.delete(restore.confd.resolve("a.conf"));
        JSONObject json = new JSONObject();
        json.set("nginxContent", Base64.encode(REPLACED));
        json.set("subName", List.of("my site.conf"));
        json.set("subContent", List.of(Base64.encode("S1")));
        succeeded(restore.base.controller.replace(json.toString(), "tester"));
        assertEquals(Map.of("my_site.conf", "S1"), confd());
        return restore.newestBackup();
    }

    @Test void backupStoresUnderscoredName() throws Exception {
        String id = replaceWithSpacedName();
        assertEquals(Map.of("my_site.conf", "S1"), restore.subs(id));
    }

    @Test void restoringThatBackupRecreatesTheSameConfd() throws Exception {
        String id = replaceWithSpacedName();
        Files.delete(restore.confd.resolve("my_site.conf"));
        Files.writeString(restore.confd.resolve("other.conf"), "other");

        succeeded(restore.restore(id));

        assertEquals(REPLACED, Files.readString(restore.base.conf));
        assertEquals(Map.of("my_site.conf", "S1"), confd());
    }

    @Test void snapshotKeepsHandPlacedSpaceName() throws Exception {
        Files.writeString(restore.confd.resolve("my site.conf"), "by hand");
        Map<String, String> before = confd();
        succeeded(restore.restore());
        String snapshot = restore.newestBackup();
        assertEquals("by hand", restore.subs(snapshot).get("my site.conf"));

        succeeded(restore.restore(snapshot));

        assertEquals(before, confd());
        assertFalse(Files.exists(restore.confd.resolve("my_site.conf")));
    }
}
