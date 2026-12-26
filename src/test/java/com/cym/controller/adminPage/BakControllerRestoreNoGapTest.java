package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.noear.solon.core.handle.ContextHolder;

import cn.hutool.core.util.ReflectUtil;
import com.cym.controller.adminPage.ConfControllerReplaceNoGapTest.Point;
import com.cym.controller.adminPage.ConfControllerReplaceNoGapTest.State;
import com.cym.model.Admin;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.model.OperateLog;
import com.cym.service.BakService;
import com.cym.service.OperateLogService;
import com.cym.sqlhelper.utils.JdbcTemplate;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.SqliteSqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.ConfDirWriter;
import com.cym.utils.ConfDirWriter.Event;
import com.cym.utils.ConfDirWriter.FileOps;
import com.cym.utils.ConfDirWriter.Listener;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

/** E-723：還原途中引用的子檔不可以消失或只有半份，寫入失敗時保留還原前的快照。事件通知裡直接讀正式路徑，不開執行緒。 */
class BakControllerRestoreNoGapTest {
    /** 內容和 {@link Point} 的相同；自己宣告，restoreKeepsMainEntityInsideConfd 才能單獨搬到舊版上對照 */
    static final String OLD_MAIN = "# old main\ninclude conf.d/a.conf;\ninclude conf.d/c.conf;\n";
    static final String NEW_MAIN = "# new main\ninclude conf.d/a.conf;\ninclude conf.d/b.conf;\n";
    static final String OLD_A = "# old a\nserver { listen 81; }\n", NEW_A = "# new a\nserver { listen 91; }\n";
    static final String NEW_B = "# new b\nserver { listen 92; }\n", OLD_C = "# old c\nserver { listen 83; }\n";

    @TempDir Path tmp;
    Path conf, confd;
    SqliteSqlHelper db;
    final BakController controller = new BakController();
    final MessageUtils messages = TestMessages.load();
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final BakControllerRestoreCheckTest.StubTest check = new BakControllerRestoreCheckTest.StubTest();
    /** 標準還原的來源 */
    final Bak bak = new Bak();

    /** 原始狀態：conf.d 有 a.conf、c.conf，舊主檔引用這兩個；備份是新主檔與 a.conf、b.conf */
    @BeforeEach void setup() throws Exception {
        conf = Files.writeString(tmp.resolve("nginx.conf"), OLD_MAIN);
        confd = Files.createDirectory(tmp.resolve("conf.d"));
        Files.writeString(confd.resolve("a.conf"), OLD_A);
        Files.writeString(confd.resolve("c.conf"), OLD_C);
        db = new SqliteSqlHelper();
        settings.set("nginxPath", conf.toString());
        controller.settingService = settings;
        controller.bakService = new BakService();
        ReflectUtil.setFieldValue(controller.bakService, "sqlHelper", db);
        ReflectUtil.setFieldValue(controller, "sqlHelper", db);
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        var logs = new OperateLogService();
        ReflectUtil.setFieldValue(logs, "sqlHelper", db);
        controller.operateLogService = logs;
        ReflectUtil.setFieldValue(controller, "nginxTestService", check);
        Admin root = new Admin();
        root.setName("root");
        ContextHolder.currentSet(new FakeContext("/adminPage/bak/replace").method("POST").session("admin", root));

        bak.setTime("2020-01-01 00:00:00");
        bak.setContent(NEW_MAIN);
        db.insert(bak);
        // 後存的先回傳，所以先存 b 再存 a
        addSub("b.conf", NEW_B);
        addSub("a.conf", NEW_A);
        assertEquals(List.of("a.conf", "b.conf"),
                controller.bakService.getSubList(bak.getId()).stream().map(BakSub::getName).toList());
    }

    @AfterEach void tearDown() {
        ContextHolder.currentRemove();
        db.close();
    }

    void addSub(String name, String content) {
        BakSub sub = new BakSub();
        sub.setBakId(bak.getId());
        sub.setName(name);
        sub.setContent(content);
        db.insert(sub);
    }

    JsonResult restore() { return controller.replace(bak.getId()); }

    void restored(JsonResult result) { assertTrue(result.isSuccess(), result.getMsg()); }

    /** conf.d 的全部項目，暫時檔也算 */
    Map<String, String> children() throws IOException { return tree(confd); }

    /** dir 裡的全部項目（相對路徑 → 內容）；資料夾以「/」結尾、內容是空字串；連結不跟進，記成「-> 目標」 */
    static Map<String, String> tree(Path dir) throws IOException {
        Map<String, String> files = new TreeMap<>();
        try (Stream<Path> paths = Files.walk(dir)) {
            for (Path path : paths.filter(p -> !p.equals(dir)).toList()) {
                String name = dir.relativize(path).toString().replace('\\', '/');
                if (Files.isSymbolicLink(path)) files.put(name, "-> " + Files.readSymbolicLink(path));
                else if (Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) files.put(name + "/", "");
                else files.put(name, Files.readString(path));
            }
        }
        return files;
    }

    /** 主檔是指向 conf.d/main.conf 的連結 */
    void linkMainIntoConfd() throws IOException {
        Files.move(conf, confd.resolve("main.conf"));
        Files.createSymbolicLink(conf, Path.of("conf.d/main.conf"));
    }

    void useWriter(Listener listener, FileOps ops) {
        ReflectUtil.setFieldValue(controller, "confDirWriter", new ConfDirWriter(listener, ops));
    }

    void failAtHalf(String name) {
        useWriter((e, n) -> {
            if (e == Event.HALF && n.equals(name)) throw new IOException("simulated write failure");
        }, new FileOps());
    }

    /** 寫檔途中的正式路徑，不含本程式的暫時檔 */
    State state() throws IOException {
        Map<String, String> files = children();
        files.keySet().removeIf(ConfDirWriter::isTempName);
        return new State(Files.readString(conf), files);
    }

    /** 除了原本的備份，只多一份內容是原始狀態（另加 extras）的快照；原本的備份沒有變 */
    void snapshotKept(Map<String, String> extras) {
        var backups = db.findAll(Bak.class);
        assertEquals(2, backups.size(), "備份與快照各一份");
        Map<String, String> expected = new TreeMap<>(extras);
        expected.put("a.conf", OLD_A);
        expected.put("c.conf", OLD_C);
        for (Bak each : backups) {
            boolean source = each.getId().equals(bak.getId());
            assertEquals(source ? NEW_MAIN : OLD_MAIN, each.getContent());
            assertEquals(source ? Map.of("a.conf", NEW_A, "b.conf", NEW_B) : expected, subs(each.getId()));
        }
    }

    Map<String, String> subs(String bakId) {
        Map<String, String> subs = new TreeMap<>();
        for (BakSub sub : controller.bakService.getSubList(bakId)) {
            assertNull(subs.put(sub.getName(), sub.getContent()), "重複的子項");
        }
        return subs;
    }

    void notLogged() { assertTrue(db.findAll(OperateLog.class).isEmpty(), "不可新增日誌"); }

    /** 寫入失敗：回應照現況，快照保留，沒有日誌，也沒有留下暫時檔 */
    void failedButSnapshotKept(JsonResult result) throws IOException {
        assertFalse(result.isSuccess());
        assertEquals(messages.get("commonStr.errorInfo"), result.getMsg());
        snapshotKept(Map.of());
        notLogged();
        noTempFiles();
    }

    void noTempFiles() throws IOException {
        assertEquals(List.of(), tree(tmp).keySet().stream().filter(name -> name.endsWith(".tmp")).toList(), "殘留暫時檔");
    }

    // ---- 還原途中引用的檔案保持完整 ----

    @ParameterizedTest(name = "{0}") @EnumSource(Point.class)
    void restoreKeepsReferencedFilesAtEachPoint(Point point) throws Exception {
        List<State> seen = new ArrayList<>();
        useWriter((e, n) -> {
            if (e == point.event && n.equals(point.name)) seen.add(state());
        }, new FileOps());
        restored(restore());
        assertEquals(List.of(point.expected), seen);
        assertEquals(NEW_MAIN, Files.readString(conf));
        assertEquals(Map.of("a.conf", NEW_A, "b.conf", NEW_B), children());
    }

    /** 有設定執行檔且校驗通過、沒設定而免校驗，終態相同 */
    @ParameterizedTest(name = "checked={0}") @ValueSource(booleans = {true, false})
    void restoreLeavesOnlyBackupFiles(boolean checked) throws Exception {
        if (checked) settings.set("nginxExe", "nginx");
        Files.writeString(confd.resolve("old.conf"), "old");
        JsonResult result = restore();
        restored(result);
        assertEquals(checked ? 1 : 0, check.calls);
        assertEquals(checked ? null : messages.get("bakStr.restoreCheckSkipped"), result.getObj());
        assertEquals(Map.of("nginx.conf", NEW_MAIN, "conf.d/", "", "conf.d/a.conf", NEW_A, "conf.d/b.conf", NEW_B), tree(tmp));
        snapshotKept(Map.of("old.conf", "old"));
        var logs = db.findAll(OperateLog.class);
        assertEquals(1, logs.size());
        assertEquals("root", logs.get(0).getAdminName());
        assertEquals(OLD_MAIN, logs.get(0).getBeforeConf());
        assertEquals(NEW_MAIN, logs.get(0).getAfterConf());
    }

    /** 前置檢查要拒絕的 conf.d */
    enum Unsupported { SUBDIR, CHILD_LINK, CONFD_LINK, CONFD_FILE }

    @ParameterizedTest(name = "{0}") @EnumSource(Unsupported.class) @DisabledOnOs(OS.WINDOWS)
    void restoreRejectsUnsupportedConfd(Unsupported kind) throws Exception {
        settings.set("nginxExe", "nginx");
        Path outside = Files.createDirectory(tmp.resolve("outside"));
        switch (kind) {
            case SUBDIR -> Files.writeString(Files.createDirectory(confd.resolve("stale")).resolve("x.conf"), "stale");
            case CHILD_LINK -> Files.createSymbolicLink(confd.resolve("link.conf"),
                    Files.writeString(outside.resolve("keep.conf"), "keep"));
            case CONFD_LINK -> Files.createSymbolicLink(confd, Files.move(confd, outside.resolve("real")));
            case CONFD_FILE -> {
                Files.move(confd, outside.resolve("real"));
                Files.writeString(confd, "file");
            }
        }
        Map<String, String> before = tree(tmp);
        JsonResult result = restore();
        assertFalse(result.isSuccess());
        assertEquals(messages.get("bakStr.restoreConfdUnsupported"), result.getMsg());
        assertEquals(0, check.calls, "不可執行校驗");
        assertEquals(before, tree(tmp));
        assertEquals(1, db.findAll(Bak.class).size(), "不可新增快照");
        assertEquals(2, db.findAll(BakSub.class).size());
        notLogged();
    }

    /** 只用基線就有的 API，要能搬到舊版上對照 */
    @Test @DisabledOnOs(OS.WINDOWS) void restoreKeepsMainEntityInsideConfd() throws Exception {
        linkMainIntoConfd();
        restored(restore());
        assertEquals(Map.of("nginx.conf", "-> conf.d/main.conf", "conf.d/", "", "conf.d/main.conf", NEW_MAIN,
                "conf.d/a.conf", NEW_A, "conf.d/b.conf", NEW_B), tree(tmp));
    }

    /** 主檔的實體檔也會存進快照的子項；還原這份快照要回到還原前的樣子 */
    @Test @DisabledOnOs(OS.WINDOWS) void snapshotOfLinkedMainRestores() throws Exception {
        linkMainIntoConfd();
        Map<String, String> before = tree(tmp);
        restored(restore());
        Bak snapshot = db.findAll(Bak.class).stream().filter(b -> !b.getId().equals(bak.getId())).findFirst().orElseThrow();
        assertEquals(Map.of("a.conf", OLD_A, "c.conf", OLD_C, "main.conf", OLD_MAIN), subs(snapshot.getId()));
        restored(controller.replace(snapshot.getId()));
        assertEquals(before, tree(tmp));
    }

    // ---- 還原寫入失敗時保留快照 ----

    @Test void restoreChildHalfFailureKeepsSnapshot() throws Exception {
        failAtHalf("b.conf");
        failedButSnapshotKept(restore());
        assertEquals(new State(OLD_MAIN, Map.of("a.conf", NEW_A, "c.conf", OLD_C)), state());
    }

    @Test void restoreMainHalfFailureKeepsSnapshot() throws Exception {
        failAtHalf(ConfDirWriter.MAIN);
        failedButSnapshotKept(restore());
        // 主檔是完整舊內容，代表沒有退回直接覆寫
        assertEquals(new State(OLD_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B, "c.conf", OLD_C)), state());
    }

    @Test void restoreFallbackHalfFailureKeepsSnapshot() throws Exception {
        List<String> mainAtHalf = new ArrayList<>();
        useWriter((e, n) -> {
            if (e != Event.HALF || !n.equals(ConfDirWriter.MAIN)) return;
            mainAtHalf.add(Files.readString(conf));
            throw new IOException("simulated write failure");
        }, new FileOps() {
            @Override public Path createTemp(Path target) throws IOException {
                if (target.equals(conf)) throw new IOException("simulated temp failure");
                return super.createTemp(target);
            }
        });
        failedButSnapshotKept(restore());
        assertEquals(List.of(NEW_MAIN.substring(0, NEW_MAIN.length() / 2)), mainAtHalf, "要退回直接覆寫");
        assertEquals(Map.of("a.conf", NEW_A, "b.conf", NEW_B, "c.conf", OLD_C), children());
    }

    @Test void restorePurgeFailureKeepsSnapshot() throws Exception {
        Path extra = confd.resolve("c.conf");
        useWriter((e, n) -> {}, new FileOps() {
            @Override public void delete(Path entry) throws IOException {
                // 刪 c.conf 本身或包住它的資料夾都算「刪除 c.conf」
                if (extra.startsWith(entry)) throw new IOException("simulated delete failure");
                super.delete(entry);
            }
        });
        failedButSnapshotKept(restore());
        assertEquals(new State(NEW_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B, "c.conf", OLD_C)), state());
    }

    @Test @DisabledOnOs(OS.WINDOWS) void restoreUnwritableMainKeepsSnapshot() throws Exception {
        Files.setPosixFilePermissions(conf, PosixFilePermissions.fromString("r--r--r--"));
        assertFalse(Files.isWritable(conf), "要用一般使用者跑");
        Map<String, String> before = tree(tmp);
        failedButSnapshotKept(restore());
        assertEquals(before, tree(tmp));
    }

    /** 例外或回應只記錄、不當成通過條件（Spec 做法 17） */
    @Test void restoreLogFailureKeepsSnapshot() throws Exception {
        ((JdbcTemplate) ReflectUtil.getFieldValue(db, "jdbcTemplate")).execute(
                "CREATE TRIGGER log_failure BEFORE INSERT ON operate_log BEGIN SELECT RAISE(ABORT, 'simulated log failure'); END");
        String outcome;
        try {
            JsonResult result = restore();
            outcome = "success=" + result.isSuccess() + " msg=" + result.getMsg() + " obj=" + result.getObj();
        } catch (RuntimeException e) {
            outcome = "threw " + e;
        }
        System.out.println("restoreLogFailureKeepsSnapshot: " + outcome);
        assertEquals(Map.of("nginx.conf", NEW_MAIN, "conf.d/", "", "conf.d/a.conf", NEW_A, "conf.d/b.conf", NEW_B), tree(tmp));
        snapshotKept(Map.of());
        notLogged();
    }

    /** 上次被強制停掉時殘留的暫時檔：內容不是合法的 UTF-8，讀了就會失敗 */
    @Test void snapshotSkipsLeftoverTempFiles() throws Exception {
        Files.write(confd.resolve(".nwu-leftover.tmp"), new byte[]{(byte) 0xff, (byte) 0xfe});
        restored(restore());
        snapshotKept(Map.of());
        assertEquals(Map.of("a.conf", NEW_A, "b.conf", NEW_B), children());
    }
}
