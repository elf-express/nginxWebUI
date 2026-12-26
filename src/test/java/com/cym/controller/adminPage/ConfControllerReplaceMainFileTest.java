package com.cym.controller.adminPage;

import static com.cym.controller.adminPage.ConfControllerReplaceNoGapTest.*;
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
import com.cym.utils.ConfDirWriter.Entry;
import com.cym.utils.ConfDirWriter.Event;
import com.cym.utils.ConfDirWriter.FileOps;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

/** E-723：主檔的換法。連結與權限要保留，換不上去時退回直接覆寫，不可寫時什麼都不動。 */
class ConfControllerReplaceMainFileTest {
    static final Map<String, String> NEW_CHILDREN = Map.of("a.conf", NEW_A, "b.conf", NEW_B);
    /** 子檔都換好、還沒清除多餘項目 */
    static final Map<String, String> NEW_CHILDREN_AND_EXTRAS = Map.of("a.conf", NEW_A, "b.conf", NEW_B, "c.conf", OLD_C,
            "old.conf", "old", "stale/", "", "stale/x.conf", "stale");

    /** 和主檔實體檔同名的子檔；內容和新主檔不同，才分得出是誰寫的 */
    static final Sub LISTED_MAIN = new Sub("main.conf", "# listed copy\n");

    @TempDir Path tmp;
    Path conf, confd;
    final ConfController controller = new ConfController();
    final MessageUtils messages = TestMessages.load();
    final InMemorySqlHelper db = new InMemorySqlHelper();
    /** 主檔的事件，以及當下從正式路徑讀到的主檔內容 */
    final List<String> mainEvents = new ArrayList<>();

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

    JsonResult standardReplace() { return replace(A, B); }

    JsonResult replace(Sub... subs) {
        JSONObject json = new JSONObject();
        json.set("nginxContent", Base64.encode(NEW_MAIN));
        json.set("subName", Stream.of(subs).map(Sub::name).toList());
        json.set("subContent", Stream.of(subs).map(sub -> Base64.encode(sub.content())).toList());
        return controller.replace(json.toString(), "tester");
    }

    void replaced(JsonResult result) {
        assertTrue(result.isSuccess(), result.getMsg());
        assertEquals(messages.get("confStr.replaceSuccess"), result.getObj());
    }

    /** 替換失敗的回應，而且不可新增備份與日誌；暫時檔另外由 noTempFiles 檢查 */
    void rejected(JsonResult result) throws IOException {
        assertFalse(result.isSuccess());
        assertEquals(messages.get("confStr.error3"), result.getMsg());
        assertTrue(db.findAll(Bak.class).isEmpty(), "不可新增備份");
        assertTrue(db.findAll(BakSub.class).isEmpty(), "不可新增備份子項");
        assertTrue(db.findAll(OperateLog.class).isEmpty(), "不可新增日誌");
    }

    void noTempFiles() throws IOException {
        try (Stream<Path> paths = Files.walk(tmp)) {
            assertEquals(List.of(), paths.filter(p -> p.getFileName().toString().endsWith(".tmp")).toList(), "殘留暫時檔");
        }
    }

    /** conf.d 的全部項目（相對路徑 → 內容；資料夾以「/」結尾、內容是空字串），暫時檔也算 */
    Map<String, String> children() throws IOException {
        Map<String, String> files = new TreeMap<>();
        try (Stream<Path> paths = Files.walk(confd)) {
            for (Path path : paths.filter(p -> !p.equals(confd)).toList()) {
                String name = confd.relativize(path).toString().replace('\\', '/');
                if (Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) files.put(name + "/", "");
                else files.put(name, Files.readString(path));
            }
        }
        return files;
    }

    void addExtras() throws IOException {
        Files.writeString(confd.resolve("old.conf"), "old");
        Files.writeString(Files.createDirectory(confd.resolve("stale")).resolve("x.conf"), "stale");
    }

    /** 把主檔換成連結，指向內容是舊主檔的 entity */
    void linkMainTo(Path entity) throws IOException {
        Files.move(conf, entity);
        Files.createSymbolicLink(conf, tmp.relativize(entity));
    }

    /** 主檔仍是指向 entity 的同一個連結，讀到的是新內容 */
    void mainStillLinksTo(Path entity) throws IOException {
        assertTrue(Files.isSymbolicLink(conf), "主檔的連結要保留");
        assertEquals(tmp.relativize(entity), Files.readSymbolicLink(conf));
        assertEquals(NEW_MAIN, Files.readString(entity));
    }

    /** 換上帶 ops 的元件並記下主檔的事件；failAtHalf 時主檔寫到一半就丟例外 */
    void useWriter(FileOps ops, boolean failAtHalf) {
        ReflectUtil.setFieldValue(controller.confService, "confDirWriter", new ConfDirWriter((event, name) -> {
            if (!name.equals(ConfDirWriter.MAIN)) return;
            mainEvents.add(event + " " + Files.readString(conf));
            if (failAtHalf && event == Event.HALF) throw new IOException("simulated write failure");
        }, ops));
    }

    /** 主檔換不上去，暫時檔也刪不掉：換成非空資料夾，Files.delete 就會失敗 */
    FileOps undeletableMainTemp() {
        return new FileOps() {
            @Override public void moveOver(Path temp, Path target) throws IOException {
                if (target.equals(conf)) {
                    Files.delete(temp);
                    Files.createFile(Files.createDirectory(temp).resolve("x"));
                    throw new IOException("simulated move failure");
                }
                super.moveOver(temp, target);
            }
        };
    }

    /** 主檔連到 conf.d/main.conf（0640）；還原這種設定的快照時，清單裡會有 main.conf */
    Path linkMainIntoConfd() throws IOException {
        Path entity = confd.resolve("main.conf");
        linkMainTo(entity);
        Files.setPosixFilePermissions(entity, PosixFilePermissions.fromString("rw-r-----"));
        return entity;
    }

    /** 主檔可以失敗的步驟；子檔都照常 */
    enum Broken {
        CREATE_TEMP, COPY_PERMISSIONS, MOVE_OVER,
        /** 換上去沒有報錯，但其實沒做 */
        MOVE_OVER_SILENTLY,
        /** 權限套好之後暫時檔自己不能寫（主檔是靠群組權限才可寫時會這樣） */
        TEMP_NOT_WRITABLE;

        FileOps ops(Path main) {
            return new FileOps() {
                @Override public Path createTemp(Path target) throws IOException {
                    if (target.equals(main)) failIf(CREATE_TEMP);
                    return super.createTemp(target);
                }

                @Override public void copyPermissions(Path source, Path temp) throws IOException {
                    failIf(COPY_PERMISSIONS);
                    super.copyPermissions(source, temp);
                    if (Broken.this == TEMP_NOT_WRITABLE) {
                        Files.setPosixFilePermissions(temp, PosixFilePermissions.fromString("r--rw-r--"));
                    }
                }

                @Override public void moveOver(Path temp, Path target) throws IOException {
                    if (target.equals(main)) {
                        failIf(MOVE_OVER);
                        if (Broken.this == MOVE_OVER_SILENTLY) return;
                    }
                    super.moveOver(temp, target);
                }
            };
        }

        void failIf(Broken step) throws IOException {
            if (this == step) throw new IOException("simulated failure: " + step);
        }
    }

    // ---- 替換完成後的結果不變 ----

    @Test @DisabledOnOs(OS.WINDOWS) void replaceKeepsMainSymlinkAndMode() throws Exception {
        Path entity = Files.createDirectory(tmp.resolve("real")).resolve("main.conf");
        linkMainTo(entity);
        Files.setPosixFilePermissions(entity, PosixFilePermissions.fromString("rw-r-----"));
        List<String> tempModes = new ArrayList<>();
        ReflectUtil.setFieldValue(controller.confService, "confDirWriter", new ConfDirWriter((event, name) -> {
            if (event != Event.HALF || !name.equals(ConfDirWriter.MAIN)) return;
            try (Stream<Path> files = Files.list(entity.getParent())) {
                for (Path file : files.filter(f -> ConfDirWriter.isTempName(f.getFileName().toString())).toList()) {
                    tempModes.add(PosixFilePermissions.toString(Files.getPosixFilePermissions(file)));
                }
            }
        }, new FileOps()));
        replaced(standardReplace());
        mainStillLinksTo(entity);
        assertEquals("rw-r-----", PosixFilePermissions.toString(Files.getPosixFilePermissions(entity)));
        assertEquals(List.of("rw-r-----"), tempModes, "暫時檔在實體檔旁邊，寫內容之前就要套好權限");
        assertEquals(NEW_CHILDREN, children());
        noTempFiles();
    }

    @ParameterizedTest(name = "{0}") @EnumSource(Broken.class) @DisabledOnOs(OS.WINDOWS)
    void replaceFallsBackToDirectWrite(Broken step) throws Exception {
        useWriter(step.ops(conf), false);
        replaced(standardReplace());
        assertEquals(NEW_MAIN, Files.readString(conf));
        assertEquals(NEW_CHILDREN, children());
        noTempFiles();
        // 換不上去的兩列先寫過暫時檔（這時正式主檔還是舊的），其餘直接覆寫
        String half = NEW_MAIN.substring(0, NEW_MAIN.length() / 2);
        List<String> direct = List.of("HALF " + half, "DONE " + NEW_MAIN);
        boolean wroteTemp = step == Broken.MOVE_OVER || step == Broken.MOVE_OVER_SILENTLY;
        assertEquals(wroteTemp ? List.of("HALF " + OLD_MAIN, direct.get(0), direct.get(1)) : direct, mainEvents);
    }

    /** 只用基線就有的 API，要能搬到舊版上對照 */
    @Test @DisabledOnOs(OS.WINDOWS) void replaceKeepsMainEntityInsideConfd() throws Exception {
        linkMainTo(confd.resolve("main.conf"));
        replaced(standardReplace());
        mainStillLinksTo(confd.resolve("main.conf"));
        assertEquals(Map.of("a.conf", NEW_A, "b.conf", NEW_B, "main.conf", NEW_MAIN), children());
    }

    /** 實體檔在子資料夾裡時只留下它；另一個指向主檔的多餘連結照樣刪掉 */
    @Test @DisabledOnOs(OS.WINDOWS) void purgeKeepsNothingButTheMainEntity() throws Exception {
        addExtras();
        Path entity = confd.resolve("stale/main.conf");
        linkMainTo(entity);
        Files.createSymbolicLink(confd.resolve("alias.conf"), Path.of("stale/main.conf"));
        replaced(standardReplace());
        mainStillLinksTo(entity);
        assertEquals(Map.of("a.conf", NEW_A, "b.conf", NEW_B, "stale/", "", "stale/main.conf", NEW_MAIN), children());
    }

    /** 主檔經過好幾層相對連結：中間的檔案連結與資料夾連結都在 conf.d 裡，刪掉任何一個主檔就懸空 */
    @Test @DisabledOnOs(OS.WINDOWS) void purgeKeepsTheWholeMainLinkChain() throws Exception {
        Path entity = Files.createDirectory(tmp.resolve("real")).resolve("main.conf");
        Files.move(conf, entity);
        Path middle = Files.createSymbolicLink(confd.resolve("m.conf"), Path.of("real-dir/main.conf"));
        Path dirLink = Files.createSymbolicLink(confd.resolve("real-dir"), Path.of("../real"));
        Files.createSymbolicLink(conf, Path.of("conf.d/m.conf"));
        Files.createSymbolicLink(confd.resolve("alias.conf"), Path.of("m.conf"));
        replaced(standardReplace());
        try (Stream<Path> entries = Files.list(confd)) {
            assertEquals(List.of("a.conf", "b.conf", "m.conf", "real-dir"),
                    entries.map(e -> e.getFileName().toString()).sorted().toList());
        }
        assertEquals(Path.of("conf.d/m.conf"), Files.readSymbolicLink(conf));
        assertEquals(Path.of("real-dir/main.conf"), Files.readSymbolicLink(middle));
        assertEquals(Path.of("../real"), Files.readSymbolicLink(dirLink));
        assertFalse(Files.isSymbolicLink(entity));
        assertEquals(NEW_MAIN, Files.readString(conf));
        noTempFiles();
    }

    /** 直接覆寫不換檔，硬連結和主檔的實體檔仍是同一個檔，但名稱不同，照多餘項目刪掉 */
    @Test @DisabledOnOs(OS.WINDOWS) void purgeDeletesHardLinkToMainEntity() throws Exception {
        Path entity = confd.resolve("main.conf");
        linkMainTo(entity);
        Files.createLink(confd.resolve("hard.conf"), entity);
        useWriter(Broken.CREATE_TEMP.ops(entity.toRealPath()), false);
        replaced(standardReplace());
        assertEquals(2, mainEvents.size());
        assertNotEquals("HALF " + OLD_MAIN, mainEvents.get(0), "要退回直接覆寫");
        mainStillLinksTo(entity);
        assertEquals(Map.of("a.conf", NEW_A, "b.conf", NEW_B, "main.conf", NEW_MAIN), children());
    }

    /** 替換會先讀舊主檔，走不到懸空連結，所以直接呼叫元件 */
    @Test @DisabledOnOs(OS.WINDOWS) void danglingMainLinkIsWrittenThrough() throws Exception {
        Path entity = tmp.resolve("real.conf");
        linkMainTo(entity);
        Files.delete(entity);
        new ConfDirWriter().write(conf.toFile(), NEW_MAIN, List.of(new Entry("a.conf", NEW_A), new Entry("b.conf", NEW_B)));
        mainStillLinksTo(entity);
        assertEquals(NEW_CHILDREN, children());
        noTempFiles();
    }

    /** 清單裡和主檔實體檔同名的項目由主檔那一步寫，內容是主檔的 */
    @Test @DisabledOnOs(OS.WINDOWS) void listedMainEntityIsWrittenAsMain() throws Exception {
        Path entity = linkMainIntoConfd();
        replaced(replace(LISTED_MAIN, B));
        mainStillLinksTo(entity);
        assertEquals("rw-r-----", PosixFilePermissions.toString(Files.getPosixFilePermissions(entity)));
        assertEquals(Map.of("b.conf", NEW_B, "main.conf", NEW_MAIN), children());
    }

    /** 同上，但 conf.d 還不存在、主檔的連結懸空 */
    @Test @DisabledOnOs(OS.WINDOWS) void listedMainEntityIsWrittenAsMainWhenConfdIsMissing() throws Exception {
        linkMainTo(confd.resolve("main.conf"));
        Files.move(confd, tmp.resolve("elsewhere"));
        new ConfDirWriter().write(conf.toFile(), NEW_MAIN,
                List.of(new Entry("main.conf", LISTED_MAIN.content()), new Entry("b.conf", NEW_B)));
        mainStillLinksTo(confd.resolve("main.conf"));
        assertEquals(Map.of("b.conf", NEW_B, "main.conf", NEW_MAIN), children());
        noTempFiles();
    }

    // ---- 替換失敗時留下可辨認的狀態 ----

    @Test @DisabledOnOs(OS.WINDOWS) void listedMainEntityStaysOldWhenALaterChildFails() throws Exception {
        Path entity = linkMainIntoConfd();
        ReflectUtil.setFieldValue(controller.confService, "confDirWriter", new ConfDirWriter((event, name) -> {
            if (event == Event.HALF && name.equals("b.conf")) throw new IOException("simulated write failure");
        }, new FileOps()));
        rejected(replace(LISTED_MAIN, B));
        assertTrue(Files.isSymbolicLink(conf));
        assertEquals(OLD_MAIN, Files.readString(conf));
        assertEquals("rw-r-----", PosixFilePermissions.toString(Files.getPosixFilePermissions(entity)));
        assertEquals(Map.of("a.conf", OLD_A, "c.conf", OLD_C, "main.conf", OLD_MAIN), children());
        noTempFiles();
    }

    @Test void mainHalfFailureKeepsOldMain() throws Exception {
        addExtras();
        useWriter(new FileOps(), true);
        rejected(standardReplace());
        assertEquals(OLD_MAIN, Files.readString(conf));
        assertEquals(List.of("HALF " + OLD_MAIN), mainEvents, "不可退回直接覆寫");
        assertEquals(NEW_CHILDREN_AND_EXTRAS, children());
        noTempFiles();
    }

    @Test void fallbackHalfFailureKeepsChildren() throws Exception {
        addExtras();
        useWriter(Broken.CREATE_TEMP.ops(conf), true);
        rejected(standardReplace());
        assertEquals(1, mainEvents.size(), "要退回直接覆寫並寫到一半");
        assertEquals(NEW_CHILDREN_AND_EXTRAS, children());
        noTempFiles();
    }

    @Test @DisabledOnOs(OS.WINDOWS) void unwritableMainChangesNothing() throws Exception {
        addExtras();
        Map<String, String> before = children();
        Files.setPosixFilePermissions(conf, PosixFilePermissions.fromString("r--r--r--"));
        assertFalse(Files.isWritable(conf), "要用一般使用者跑");
        rejected(standardReplace());
        assertEquals(before, children());
        assertEquals(OLD_MAIN, Files.readString(conf));
        noTempFiles();
    }

    /** 退回之前暫時檔刪不掉就停止，正式主檔不動 */
    @Test void undeletableMainTempStopsBeforeDirectWrite() throws Exception {
        addExtras();
        useWriter(undeletableMainTemp(), false);
        rejected(standardReplace());
        assertEquals(OLD_MAIN, Files.readString(conf));
        assertEquals(List.of("HALF " + OLD_MAIN), mainEvents);
        assertEquals(NEW_CHILDREN_AND_EXTRAS, children());
    }

    @Test void undeletableMainTempReportsWhyTheSwapFailed() {
        var writer = new ConfDirWriter((event, name) -> {}, undeletableMainTemp());
        var failure = assertThrows(IOException.class, () -> writer.write(conf.toFile(), NEW_MAIN, List.of()));
        assertEquals(List.of("simulated move failure"), Stream.of(failure.getSuppressed()).map(Throwable::getMessage).toList());
    }
}
