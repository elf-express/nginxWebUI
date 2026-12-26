package com.cym.controller.adminPage;

import static com.cym.controller.adminPage.ConfControllerReplaceNoGapTest.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.utils.ConfDirWriter.FileOps;

/** E-723：conf.d 本身或同名項目不是一般檔案時，結果要和一般情況相同，移除連結時不可以動到它指向的東西。 */
class ConfControllerReplaceSpecialEntryTest {
    static final Map<String, String> NEW_CHILDREN = Map.of("a.conf", NEW_A, "b.conf", NEW_B);

    @TempDir Path tmp;
    /** 原始狀態、替換與斷言都沿用這個類別的底座 */
    final ConfControllerReplaceNoGapTest base = new ConfControllerReplaceNoGapTest();
    Path confd, childB;

    @BeforeEach void setup() throws Exception {
        base.tmp = tmp;
        base.setup();
        confd = base.confd;
        childB = confd.resolve("b.conf");
    }

    /** conf.d 以外的資料夾，裡面有檔案與子資料夾 */
    Path outside(String name) throws IOException {
        Path dir = Files.createDirectory(tmp.resolve(name));
        Files.writeString(dir.resolve("a.conf"), name + " a");
        Files.writeString(Files.createDirectory(dir.resolve("sub")).resolve("x.conf"), name + " x");
        return dir;
    }

    void outsideUntouched(Path dir) throws IOException {
        String name = dir.getFileName().toString();
        try (Stream<Path> paths = Files.walk(dir)) {
            assertEquals(List.of("", "a.conf", "sub", "sub/x.conf"),
                    paths.map(p -> dir.relativize(p).toString()).sorted().toList(), name);
        }
        assertEquals(name + " a", Files.readString(dir.resolve("a.conf")));
        assertEquals(name + " x", Files.readString(dir.resolve("sub/x.conf")));
    }

    void childDirB() throws IOException {
        Files.writeString(Files.createDirectory(childB).resolve("x.conf"), "inside");
    }

    /** 標準替換成功；conf.d 是一般資料夾，只有兩個一般檔案 */
    void standardReplaceSucceeds() throws IOException {
        base.replaced(base.standardReplace());
        base.finished(NEW_MAIN, NEW_CHILDREN);
        for (String name : NEW_CHILDREN.keySet()) {
            assertTrue(Files.isRegularFile(confd.resolve(name), LinkOption.NOFOLLOW_LINKS), name);
        }
    }

    /** 標準替換失敗；主檔是舊的，conf.d 剩下 children，沒有備份、日誌與暫時檔 */
    void standardReplaceFails(Map<String, String> children) throws IOException {
        base.rejected(base.standardReplace());
        assertEquals(new State(OLD_MAIN, children), base.state());
        base.nothingRecorded();
    }

    // ---- 替換完成後的結果不變 ----

    @Test void replaceTurnsChildDirIntoFile() throws Exception {
        childDirB();
        standardReplaceSucceeds();
    }

    @Test @DisabledOnOs(OS.WINDOWS) void replaceTurnsChildLinkIntoFileKeepingTarget() throws Exception {
        Path target = Files.writeString(tmp.resolve("shared.conf"), "shared");
        Files.createSymbolicLink(childB, target);
        standardReplaceSucceeds();
        assertEquals("shared", Files.readString(target));
    }

    @Test @DisabledOnOs(OS.WINDOWS) void replaceNeverFollowsLinksWhenRemoving() throws Exception {
        Path first = outside("first"), second = outside("second"), third = outside("third");
        Files.createSymbolicLink(childB, first);
        Files.createSymbolicLink(confd.resolve("shared"), second);
        Files.createSymbolicLink(Files.createDirectory(confd.resolve("stale")).resolve("link"), third);
        standardReplaceSucceeds();
        outsideUntouched(first);
        outsideUntouched(second);
        outsideUntouched(third);
    }

    @Test @DisabledOnOs(OS.WINDOWS) void replaceConfdLinkToDirKeepsTarget() throws Exception {
        Path target = outside("target");
        Files.move(confd, tmp.resolve("elsewhere"));
        Files.createSymbolicLink(confd, target);
        standardReplaceSucceeds();
        outsideUntouched(target);
    }

    @Test void replaceConfdRegularFileBecomesDir() throws Exception {
        Files.move(confd, tmp.resolve("elsewhere"));
        Files.writeString(confd, "not a directory");
        standardReplaceSucceeds();
    }

    @Test @DisabledOnOs(OS.WINDOWS) void replaceConfdLinkToFileKeepsTarget() throws Exception {
        Path target = Files.writeString(tmp.resolve("shared.conf"), "shared");
        Files.move(confd, tmp.resolve("elsewhere"));
        Files.createSymbolicLink(confd, target);
        standardReplaceSucceeds();
        assertEquals("shared", Files.readString(target));
    }

    /** 主檔經過 conf.d 這個連結：連結移除後主檔懸空，沿主檔的連結在新的 conf.d 裡重建 */
    @Test @DisabledOnOs(OS.WINDOWS) void replaceRebuildsMainBehindConfdLink() throws Exception {
        Path target = Files.move(confd, tmp.resolve("target"));
        Files.createSymbolicLink(confd, target);
        Files.move(base.conf, target.resolve("main.conf"));
        Files.createSymbolicLink(base.conf, Path.of("conf.d/main.conf"));
        base.replaced(base.standardReplace());
        base.finished(NEW_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B, "main.conf", NEW_MAIN));
        assertEquals(Path.of("conf.d/main.conf"), Files.readSymbolicLink(base.conf));
        assertEquals(OLD_MAIN, Files.readString(target.resolve("main.conf")));
        assertEquals(OLD_A, Files.readString(target.resolve("a.conf")));
        assertEquals(OLD_C, Files.readString(target.resolve("c.conf")));
    }

    @Test void replaceRenamesCaseOnlyDifference() throws Exception {
        assumeTrue(Files.exists(confd.resolve("A.conf")), "只有不分大小寫的檔案系統才有這個情況");
        base.replaced(base.replace(NEW_MAIN, new Sub("A.conf", NEW_A)));
        base.finished(NEW_MAIN, Map.of("A.conf", NEW_A));
        // 清單同時有兩種寫法時，後面蓋過前面
        base.replaced(base.replace(NEW_MAIN, new Sub("A.conf", "first"), new Sub("a.conf", "last")));
        base.finished(NEW_MAIN, Map.of("a.conf", "last"));
    }

    // ---- 替換失敗時留下可辨認的狀態 ----

    @Test void specialChildHalfFailureKeepsOriginal() throws Exception {
        childDirB();
        base.failAtHalf("b.conf");
        standardReplaceFails(Map.of("a.conf", NEW_A, "b.conf/", "", "b.conf/x.conf", "inside", "c.conf", OLD_C));
    }

    @Test void specialChildFailureAfterRemoveLeavesNameMissing() throws Exception {
        childDirB();
        base.useWriter((event, name) -> {}, new FileOps() {
            @Override public void delete(Path entry) throws IOException {
                super.delete(entry);
                if (entry.equals(childB)) throw new IOException("simulated failure after remove");
            }
        });
        standardReplaceFails(Map.of("a.conf", NEW_A, "c.conf", OLD_C));
    }

    /** 換上的動作報錯：可能還沒換，也可能其實已經換好 */
    @ParameterizedTest(name = "moved={0}") @ValueSource(booleans = {false, true})
    void specialChildMoveErrorLeavesMissingOrNew(boolean moved) throws Exception {
        childDirB();
        base.useWriter((event, name) -> {}, new FileOps() {
            @Override public void moveOver(Path temp, Path target) throws IOException {
                if (moved || !target.equals(childB)) super.moveOver(temp, target);
                if (target.equals(childB)) throw new IOException("simulated move failure");
            }
        });
        standardReplaceFails(moved ? Map.of("a.conf", NEW_A, "b.conf", NEW_B, "c.conf", OLD_C)
                : Map.of("a.conf", NEW_A, "c.conf", OLD_C));
    }

    @Test void confdFileChildHalfFailureLeavesNewDir() throws Exception {
        Files.move(confd, tmp.resolve("elsewhere"));
        Files.writeString(confd, "not a directory");
        base.failAtHalf("b.conf");
        standardReplaceFails(Map.of("a.conf", NEW_A));
        assertTrue(Files.isDirectory(confd, LinkOption.NOFOLLOW_LINKS));
    }

    /** 主檔不可寫要在移除 conf.d 之前就發現 */
    @Test @DisabledOnOs(OS.WINDOWS) void unwritableMainKeepsConfdLink() throws Exception {
        Path target = outside("target");
        Files.move(confd, tmp.resolve("elsewhere"));
        Files.createSymbolicLink(confd, target);
        Files.setPosixFilePermissions(base.conf, PosixFilePermissions.fromString("r--r--r--"));
        assertFalse(Files.isWritable(base.conf), "要用一般使用者跑");
        base.rejected(base.standardReplace());
        assertEquals(target, Files.readSymbolicLink(confd));
        outsideUntouched(target);
        assertEquals(OLD_MAIN, Files.readString(base.conf));
        base.nothingRecorded();
    }
}
