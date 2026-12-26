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

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.model.OperateLog;
import com.cym.service.ConfService;
import com.cym.service.OperateLogService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.ConfDirWriter;
import com.cym.utils.ConfDirWriter.Event;
import com.cym.utils.ConfDirWriter.FileOps;
import com.cym.utils.ConfDirWriter.Listener;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

/** E-723：替換途中引用的子檔不可以消失或只有半份，失敗時留下可辨認的狀態。事件通知裡直接讀正式路徑，不開執行緒。 */
class ConfControllerReplaceNoGapTest {
    static final String OLD_MAIN = "# old main\ninclude conf.d/a.conf;\ninclude conf.d/c.conf;\n";
    static final String NEW_MAIN = "# new main\ninclude conf.d/a.conf;\ninclude conf.d/b.conf;\n";
    static final String OLD_A = "# old a\nserver { listen 81; }\n", NEW_A = "# new a\nserver { listen 91; }\n";
    static final String NEW_B = "# new b\nserver { listen 92; }\n", OLD_C = "# old c\nserver { listen 83; }\n";
    static final Sub A = new Sub("a.conf", NEW_A), B = new Sub("b.conf", NEW_B);

    /** 送出的一個子檔 */
    record Sub(String name, String content) {}

    /** 某一刻正式路徑上的主檔與 conf.d（相對路徑 → 內容；資料夾以「/」結尾、內容是空字串） */
    record State(String main, Map<String, String> confd) {}

    /** Spec 時點表的五列 */
    enum Point {
        A_HALF(Event.HALF, "a.conf", OLD_MAIN, Map.of("a.conf", OLD_A, "c.conf", OLD_C)),
        A_DONE(Event.DONE, "a.conf", OLD_MAIN, Map.of("a.conf", NEW_A, "c.conf", OLD_C)),
        B_DONE(Event.DONE, "b.conf", OLD_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B, "c.conf", OLD_C)),
        MAIN_HALF(Event.HALF, ConfDirWriter.MAIN, OLD_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B, "c.conf", OLD_C)),
        MAIN_DONE(Event.DONE, ConfDirWriter.MAIN, NEW_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B, "c.conf", OLD_C));

        final Event event;
        final String name;
        final State expected;

        Point(Event event, String name, String main, Map<String, String> confd) {
            this.event = event;
            this.name = name;
            this.expected = new State(main, confd);
        }
    }

    @TempDir Path tmp;
    Path conf, confd;
    final ConfController controller = new ConfController();
    final MessageUtils messages = TestMessages.load();
    Object failInsertOf;
    final InMemorySqlHelper db = new InMemorySqlHelper() {
        @Override public String insert(Object row) {
            if (row instanceof BakSub sub && sub.getName().equals(failInsertOf) || row.getClass().equals(failInsertOf)) {
                throw new RuntimeException("simulated insert failure");
            }
            return super.insert(row);
        }
    };

    /** 原始狀態：conf.d 有 a.conf、c.conf，舊主檔引用這兩個 */
    @BeforeEach void setup() throws Exception {
        conf = Files.writeString(tmp.resolve("nginx.conf"), OLD_MAIN);
        confd = Files.createDirectory(tmp.resolve("conf.d"));
        Files.writeString(confd.resolve("a.conf"), OLD_A);
        Files.writeString(confd.resolve("c.conf"), OLD_C);
        var settings = new ConfControllerPathGuardTest.Settings();
        settings.set("nginxPath", conf.toString());
        controller.settingService = settings;
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        controller.confService = new ConfService();
        ReflectUtil.setFieldValue(controller.confService, "sqlHelper", db);
        var logs = new OperateLogService();
        ReflectUtil.setFieldValue(logs, "sqlHelper", db);
        ReflectUtil.setFieldValue(controller.confService, "operateLogService", logs);
    }

    void addExtras() throws IOException {
        Files.writeString(confd.resolve("old.conf"), "old");
        Files.writeString(Files.createDirectory(confd.resolve("stale")).resolve("x.conf"), "stale");
    }

    void useWriter(Listener listener, FileOps ops) {
        ReflectUtil.setFieldValue(controller.confService, "confDirWriter", new ConfDirWriter(listener, ops));
    }

    /** 在指定時點讀正式路徑；回傳的清單在替換後應該剛好有一筆 */
    List<State> readAt(Event event, String name) {
        List<State> seen = new ArrayList<>();
        useWriter((e, n) -> {
            if (e == event && n.equals(name)) seen.add(state());
        }, new FileOps());
        return seen;
    }

    void failAtHalf(String name) {
        useWriter((e, n) -> {
            if (e == Event.HALF && n.equals(name)) throw new IOException("simulated write failure");
        }, new FileOps());
    }

    JsonResult replace(String main, Sub... subs) {
        JSONObject json = new JSONObject();
        json.set("nginxContent", Base64.encode(main));
        json.set("subName", Stream.of(subs).map(Sub::name).toList());
        json.set("subContent", Stream.of(subs).map(sub -> Base64.encode(sub.content())).toList());
        return controller.replace(json.toString(), "tester");
    }

    JsonResult standardReplace() { return replace(NEW_MAIN, A, B); }

    void replaced(JsonResult result) {
        assertTrue(result.isSuccess(), result.getMsg());
        assertEquals(messages.get("confStr.replaceSuccess"), result.getObj());
    }

    /** 正式路徑：不含本程式的暫時檔（那個另外由 noTempFiles 檢查） */
    State state() throws IOException {
        Map<String, String> files = new TreeMap<>();
        if (Files.isDirectory(confd)) {
            try (Stream<Path> paths = Files.walk(confd)) {
                for (Path path : paths.filter(p -> !p.equals(confd)).toList()) {
                    if (ConfDirWriter.isTempName(path.getFileName().toString())) continue;
                    String name = confd.relativize(path).toString().replace('\\', '/');
                    if (Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) files.put(name + "/", "");
                    else files.put(name, Files.readString(path));
                }
            }
        }
        return new State(Files.readString(conf), files);
    }

    void noTempFiles() throws IOException {
        try (Stream<Path> paths = Files.walk(tmp)) {
            assertEquals(List.of(), paths.filter(p -> p.getFileName().toString().endsWith(".tmp")).toList(), "殘留暫時檔");
        }
    }

    void finished(String main, Map<String, String> children) throws IOException {
        assertEquals(new State(main, children), state());
        assertTrue(Files.isDirectory(confd, LinkOption.NOFOLLOW_LINKS));
        noTempFiles();
    }

    void rejected(JsonResult result) {
        assertFalse(result.isSuccess());
        assertEquals(messages.get("confStr.error3"), result.getMsg());
    }

    void nothingRecorded() throws IOException {
        assertTrue(db.findAll(Bak.class).isEmpty(), "不可新增備份");
        assertTrue(db.findAll(BakSub.class).isEmpty(), "不可新增備份子項");
        assertTrue(db.findAll(OperateLog.class).isEmpty(), "不可新增日誌");
        noTempFiles();
    }

    // ---- 替換途中引用的檔案保持完整 ----

    @ParameterizedTest(name = "{0}") @EnumSource(Point.class)
    void replaceKeepsReferencedFilesAtEachPoint(Point point) throws Exception {
        List<State> seen = readAt(point.event, point.name);
        replaced(standardReplace());
        assertEquals(List.of(point.expected), seen);
        finished(NEW_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B));
    }

    @Test void replaceWithEmptyListKeepsOldFilesUntilMainSwapped() throws Exception {
        List<State> seen = readAt(Event.HALF, ConfDirWriter.MAIN);
        replaced(replace("events {}\n"));
        assertEquals(List.of(new State(OLD_MAIN, Map.of("a.conf", OLD_A, "c.conf", OLD_C))), seen);
        finished("events {}\n", Map.of());
    }

    // ---- 替換完成後的結果不變 ----

    @Test void replaceLeavesOnlyListedFiles() throws Exception {
        addExtras();
        // 上次被強制停掉時殘留的暫時檔也算多餘項目
        Files.writeString(confd.resolve(".nwu-leftover.tmp"), "half");
        replaced(standardReplace());
        finished(NEW_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B));
        var backups = db.findAll(Bak.class);
        assertEquals(List.of(NEW_MAIN), backups.stream().map(Bak::getContent).toList());
        assertEquals(List.of(A, B), db.findAll(BakSub.class).stream().map(s -> new Sub(s.getName(), s.getContent())).toList());
        var logs = db.findAll(OperateLog.class);
        assertEquals(1, logs.size());
        assertEquals("tester", logs.get(0).getAdminName());
        assertEquals(OLD_MAIN, logs.get(0).getBeforeConf());
        assertEquals(NEW_MAIN, logs.get(0).getAfterConf());
    }

    @Test void replaceMapsSpacesToUnderscores() throws Exception {
        replaced(replace(NEW_MAIN, A, new Sub("my site.conf", "site")));
        finished(NEW_MAIN, Map.of("a.conf", NEW_A, "my_site.conf", "site"));
    }

    @Test void replaceCreatesMissingConfd() throws Exception {
        Files.move(confd, tmp.resolve("elsewhere"));
        replaced(replace(NEW_MAIN, A));
        finished(NEW_MAIN, Map.of("a.conf", NEW_A));
    }

    @Test @DisabledOnOs(OS.WINDOWS) void replaceUpdatesReadOnlyChild() throws Exception {
        Files.setPosixFilePermissions(confd.resolve("a.conf"), PosixFilePermissions.fromString("r--r--r--"));
        assertFalse(Files.isWritable(confd.resolve("a.conf")), "要用一般使用者跑");
        replaced(standardReplace());
        finished(NEW_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B));
    }

    @Test void replaceDeletesUnlistedFileEvenIfIncluded() throws Exception {
        Files.writeString(confd.resolve("old.conf"), "old");
        String main = NEW_MAIN + "include conf.d/old.conf;\n";
        replaced(replace(main, A, B));
        finished(main, Map.of("a.conf", NEW_A, "b.conf", NEW_B));
    }

    @Test void replaceLastDuplicateNameWins() throws Exception {
        replaced(replace(NEW_MAIN, new Sub("a.conf", "first"), new Sub("my site.conf", "first"),
                new Sub("a.conf", "last"), new Sub("my_site.conf", "last")));
        finished(NEW_MAIN, Map.of("a.conf", "last", "my_site.conf", "last"));
    }

    // ---- 替換失敗時留下可辨認的狀態 ----

    @Test void childHalfFailureKeepsRest() throws Exception {
        addExtras();
        failAtHalf("b.conf");
        rejected(standardReplace());
        assertEquals(new State(OLD_MAIN, Map.of("a.conf", NEW_A, "c.conf", OLD_C, "old.conf", "old",
                "stale/", "", "stale/x.conf", "stale")), state());
        nothingRecorded();
    }

    @Test void purgeFailureKeepsNewFiles() throws Exception {
        addExtras();
        Path old = confd.resolve("old.conf");
        useWriter((e, n) -> {}, new FileOps() {
            @Override public void delete(Path entry) throws IOException {
                // 刪 old.conf 本身或包住它的資料夾都算「刪除 old.conf」
                if (old.startsWith(entry)) throw new IOException("simulated delete failure");
                super.delete(entry);
            }
        });
        rejected(standardReplace());
        State after = state();
        assertEquals(NEW_MAIN, after.main());
        assertEquals(NEW_A, after.confd().get("a.conf"));
        assertEquals(NEW_B, after.confd().get("b.conf"));
        assertEquals("old", after.confd().get("old.conf"));
        nothingRecorded();
    }

    @Test void backupChildFailureKeepsConfig() throws Exception {
        failInsertOf = "b.conf";
        rejected(standardReplace());
        finished(NEW_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B));
        assertEquals(List.of(NEW_MAIN), db.findAll(Bak.class).stream().map(Bak::getContent).toList());
        assertEquals(List.of("a.conf"), db.findAll(BakSub.class).stream().map(BakSub::getName).toList());
        assertTrue(db.findAll(OperateLog.class).isEmpty());
    }

    @Test void logFailureKeepsBackup() throws Exception {
        failInsertOf = OperateLog.class;
        rejected(standardReplace());
        finished(NEW_MAIN, Map.of("a.conf", NEW_A, "b.conf", NEW_B));
        assertEquals(List.of(NEW_MAIN), db.findAll(Bak.class).stream().map(Bak::getContent).toList());
        assertEquals(List.of(A, B), db.findAll(BakSub.class).stream().map(s -> new Sub(s.getName(), s.getContent())).toList());
        assertTrue(db.findAll(OperateLog.class).isEmpty());
    }
}
