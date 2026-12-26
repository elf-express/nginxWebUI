package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.utils.ConfDirWriter.Entry;
import com.cym.utils.ConfDirWriter.FileOps;

/** E-723：直接呼叫元件。檔案動作失敗或「沒報錯但其實沒做」都要當成失敗，不可以繼續往下做。 */
class ConfDirWriterTest {
    @TempDir Path tmp;
    Path main, confd, childA;

    @BeforeEach void setup() throws IOException {
        main = Files.writeString(tmp.resolve("nginx.conf"), "old main");
        confd = Files.createDirectory(tmp.resolve("conf.d"));
        childA = Files.writeString(confd.resolve("a.conf"), "old a");
    }

    /** 用 ops 寫入新主檔與新的 a.conf，預期失敗，而且主檔是 expectedMain、沒有暫時檔 */
    void writeFails(FileOps ops, String expectedMain) throws IOException {
        var writer = new ConfDirWriter((event, name) -> {}, ops);
        assertThrows(IOException.class, () -> writer.write(main.toFile(), "new main", List.of(new Entry("a.conf", "new a"))));
        assertEquals(expectedMain, Files.readString(main));
        try (Stream<Path> paths = Files.walk(tmp)) {
            assertEquals(List.of(), paths.filter(p -> ConfDirWriter.isTempName(p.getFileName().toString())).toList(), "殘留暫時檔");
        }
    }

    static FileOps silentDelete() {
        return new FileOps() {
            @Override public void delete(Path entry) {}
        };
    }

    /**
     * names 是資料夾列得出來的名稱。不分大小寫的檔案系統上只列得出一種寫法、兩種寫法都開得到同一個檔；
     * 區分大小寫的系統上用「硬連結＋只給一個名稱」模擬
     */
    @Test void sameEntryComparesByFileIdentity() throws Exception {
        Path dir = Files.createDirectory(tmp.resolve("names"));
        Path lower = Files.writeString(dir.resolve("a.conf"), "a");
        Files.createLink(dir.resolve("b.conf"), lower);
        assertTrue(ConfDirWriter.sameEntry(dir, Set.of("a.conf", "b.conf"), "a.conf", "a.conf"));
        assertFalse(ConfDirWriter.sameEntry(dir, Set.of("a.conf", "b.conf"), "a.conf", "b.conf"), "硬連結是另一個項目");
        Path upper = dir.resolve("A.conf");
        if (Files.notExists(upper)) {
            Files.createLink(upper, lower);
            assertFalse(ConfDirWriter.sameEntry(dir, Set.of("a.conf", "A.conf"), "a.conf", "A.conf"), "兩個都列得出來就是兩個項目");
        }
        assertTrue(ConfDirWriter.sameEntry(dir, Set.of("a.conf"), "a.conf", "A.conf"));
        assertTrue(ConfDirWriter.sameEntry(dir, Set.of("a.conf"), "A.conf", "a.conf"));
        if (!Files.isSameFile(Files.writeString(Files.createDirectory(tmp.resolve("two")).resolve("a.conf"), "a"),
                Files.writeString(tmp.resolve("two/A.conf"), "a"))) {
            assertFalse(ConfDirWriter.sameEntry(tmp.resolve("two"), Set.of("a.conf"), "a.conf", "A.conf"), "名稱相近但不是同一個檔");
        }
    }

    @ParameterizedTest(name = "silent={0}, confdIsFile={1}") @CsvSource({"false,false", "true,false", "false,true", "true,true"})
    void createDirFailureLeavesNoConfd(boolean silent, boolean confdIsFile) throws Exception {
        Files.move(confd, tmp.resolve("elsewhere"));
        if (confdIsFile) Files.writeString(confd, "not a directory");
        writeFails(new FileOps() {
            @Override public void createDir(Path dir) throws IOException {
                if (!silent) throw new IOException("simulated create failure");
            }
        }, "old main");
        assertTrue(Files.notExists(confd, LinkOption.NOFOLLOW_LINKS));
    }

    @ParameterizedTest(name = "silent={0}") @ValueSource(booleans = {false, true})
    void childMoveFailureKeepsOldFile(boolean silent) throws Exception {
        writeFails(new FileOps() {
            @Override public void moveOver(Path temp, Path target) throws IOException {
                if (!silent) throw new IOException("simulated move failure");
            }
        }, "old main");
        assertEquals("old a", Files.readString(childA));
    }

    @Test void silentDeleteOfExtraIsAFailure() throws Exception {
        Files.writeString(confd.resolve("old.conf"), "old");
        writeFails(silentDelete(), "new main");
        assertEquals("new a", Files.readString(childA));
    }

    /** 用連結測：改名本來就蓋得過連結，沒確認移除的話會照樣換上去 */
    @Test @DisabledOnOs(OS.WINDOWS) void silentDeleteOfSpecialChildKeepsIt() throws Exception {
        Path target = Files.move(childA, tmp.resolve("shared.conf"));
        Files.createSymbolicLink(childA, target);
        writeFails(silentDelete(), "old main");
        assertEquals(target, Files.readSymbolicLink(childA));
        assertEquals("old a", Files.readString(target));
    }

    @Test @DisabledOnOs(OS.WINDOWS) void silentDeleteOfConfdLinkKeepsIt() throws Exception {
        Path target = Files.move(confd, tmp.resolve("target"));
        Files.createSymbolicLink(confd, target);
        writeFails(silentDelete(), "old main");
        assertEquals(target, Files.readSymbolicLink(confd));
        assertEquals("old a", Files.readString(target.resolve("a.conf")));
    }
}
