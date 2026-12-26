package com.cym.controller.adminPage;

import static com.cym.controller.adminPage.ConfControllerReplaceLockTest.*;
import static org.junit.jupiter.api.Assertions.*;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.noear.solon.core.handle.ContextHolder;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import com.cym.controller.adminPage.ConfControllerReplaceLockTest.Request;
import com.cym.controller.adminPage.ConfControllerReplaceLockTest.Stop;
import com.cym.ext.NginxTestResult;
import com.cym.model.Admin;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.model.OperateLog;
import com.cym.service.BakService;
import com.cym.service.CommandRunner;
import com.cym.service.QpsMonitorConf;
import com.cym.service.StatusEndpointApplier;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.SqliteSqlHelper;
import com.cym.utils.ConfDirWriter;
import com.cym.utils.ConfDirWriter.Event;
import com.cym.utils.ConfDirWriter.FileOps;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;

/** E-787：還原限時等共用的鎖，取得後重查路徑、conf.d 與備份來源，有變就停止 */
class BakControllerRestoreLockTest {
    /** 一份設定：主檔與子檔（名稱 → 內容）；磁碟、備份、快照都用它比對 */
    record Saved(String main, Map<String, String> subs) {}

    static final Saved SOURCE = new Saved("# backup main\n", Map.of("a.conf", "# backup a\n", "b.conf", "# backup b\n"));
    /** 測試途中由替換建立的備份 X */
    static final Saved X = new Saved("# x main\n", Map.of("a.conf", "# x a\n", "b.conf", "# x b\n"));
    /** 清空刪掉子項之後的 X */
    static final Saved X_WITHOUT_SUBS = new Saved(X.main(), Map.of());

    /** 停點都放在呼叫資料庫之前或之後：只有一條連線，停在查詢裡會卡住其他執行緒 */
    static class HookedDb extends SqliteSqlHelper {
        volatile Consumer<Object> beforeInsert = row -> {};
        volatile Runnable beforeSubsDelete = () -> {};
        /** 持有共用鎖的執行緒查詢之前、之後；參數是查詢的類別 */
        volatile Consumer<Class<?>> beforeLockedRead = type -> {}, afterLockedRead = type -> {};
        /** 持有共用鎖時，這個類別查到的最後一筆轉換失敗 */
        volatile Class<?> unreadable;
        /** 沒有持鎖時最後一次讀到的主筆與子項 */
        volatile Object bakReadOutside, subsReadOutside;

        HookedDb() throws Exception {}

        @Override public String insert(Object row) {
            beforeInsert.accept(row);
            return super.insert(row);
        }

        @Override public void deleteByQuery(ConditionWrapper where, Class<?> type) {
            if (type == BakSub.class) {
                beforeSubsDelete.run();
            }
            super.deleteByQuery(where, type);
        }

        @Override public <T> T findOneByQuery(ConditionWrapper where, Sort sort, Class<T> type) {
            before(type);
            T row = super.findOneByQuery(where, sort, type);
            if (type == Bak.class && !ConfWriteLock.isHeldByCurrentThread()) {
                bakReadOutside = row;
            }
            after(type);
            return row;
        }

        @Override public <T> List<T> findListByQuery(ConditionWrapper where, Sort sort, Class<T> type) {
            before(type);
            List<T> rows = super.findListByQuery(where, sort, type);
            if (type == BakSub.class && !ConfWriteLock.isHeldByCurrentThread()) {
                subsReadOutside = rows;
            }
            after(type);
            return rows;
        }

        @Override public Long findCountByQuery(ConditionWrapper where, Class<?> type) {
            before(type);
            Long count = super.findCountByQuery(where, type);
            after(type);
            return count;
        }

        private void before(Class<?> type) {
            if (ConfWriteLock.isHeldByCurrentThread()) {
                beforeLockedRead.accept(type);
            }
        }

        private void after(Class<?> type) {
            if (ConfWriteLock.isHeldByCurrentThread()) {
                afterLockedRead.accept(type);
            }
        }

        @Override public <T> List<T> buildObjects(List<Map<String, Object>> rows, Class<T> type) {
            if (type != unreadable || !ConfWriteLock.isHeldByCurrentThread()) {
                return super.buildObjects(rows, type);
            }
            List<Map<String, Object>> broken = new ArrayList<>(rows);
            Map<String, Object> last = new HashMap<>(rows.get(rows.size() - 1));
            last.put("content", new Object() {
                @Override public String toString() {
                    throw new IllegalStateException("simulated conversion failure");
                }
            });
            broken.set(rows.size() - 1, last);
            return super.buildObjects(broken, type);
        }
    }

    @TempDir Path tmp;
    /** 替換、重載、狀態端點的底座；資料庫換成這裡的 */
    final ConfControllerReplaceLockTest base = new ConfControllerReplaceLockTest();
    final BakControllerRestoreCheckTest.StubTest check = new BakControllerRestoreCheckTest.StubTest();
    /** 每次還原交給寫檔的主筆與子項 */
    final List<Object> writtenBaks = new CopyOnWriteArrayList<>(), writtenSubs = new CopyOnWriteArrayList<>();
    final BakController controller = new BakController() {
        @Override void writeRestore(File pathFile, Bak bak, List<BakSub> subs) {
            writtenBaks.add(bak);
            writtenSubs.add(subs);
            super.writeRestore(pathFile, bak, subs);
        }
    };
    HookedDb db;
    Path confd;
    /** SOURCE 的 ID */
    String source;

    @BeforeEach void setup() throws Exception {
        base.tmp = tmp;
        base.setup();
        confd = base.sub.getParent();
        db = new HookedDb();
        ReflectUtil.setFieldValue(base.confService, "sqlHelper", db);
        ReflectUtil.setFieldValue(base.logs, "sqlHelper", db);
        controller.settingService = base.settings;
        controller.bakService = new BakService();
        controller.operateLogService = base.logs;
        controller.nginxTestService = check;
        ReflectUtil.setFieldValue(controller.bakService, "sqlHelper", db);
        ReflectUtil.setFieldValue(controller, "sqlHelper", db);
        ReflectUtil.setFieldValue(controller, "m", base.messages);
        source = insert(SOURCE);
    }

    @AfterEach void tearDown() {
        base.clearTimeout();
        db.close();
    }

    String insert(Saved saved) {
        Bak bak = new Bak();
        bak.setTime("2020-01-01 00:00:00");
        bak.setContent(saved.main());
        db.insert(bak);
        new TreeMap<>(saved.subs()).forEach((name, content) -> addSub(bak.getId(), name, content));
        return bak.getId();
    }

    void addSub(String bakId, String name, String content) {
        BakSub sub = new BakSub();
        sub.setBakId(bakId);
        sub.setName(name);
        sub.setContent(content);
        db.insert(sub);
    }

    // ---- 動作 ----

    JsonResult restore(String id) {
        Admin root = new Admin();
        root.setName("root");
        ContextHolder.currentSet(new FakeContext("/adminPage/bak/replace").method("POST").session("admin", root));
        try {
            return controller.replace(id);
        } finally {
            ContextHolder.currentRemove();
        }
    }

    JsonResult restore() {
        return restore(source);
    }

    /** 替換成 X 的內容，成功時會建立備份 X */
    JsonResult replaceWithX() {
        List<String> names = List.of("a.conf", "b.conf");
        JSONObject json = new JSONObject();
        json.set("nginxContent", Base64.encode(X.main()));
        json.set("subName", names);
        json.set("subContent", names.stream().map(name -> Base64.encode(X.subs().get(name))).toList());
        return base.controller.replace(json.toString(), "tester");
    }

    /** 送出清空，並等它停在主筆全刪、子項還沒刪 */
    Request stoppedClear(Stop stop) throws InterruptedException {
        db.beforeSubsDelete = stop::here;
        Request clear = stop.send(controller::delAll);
        stop.awaitReached();
        return clear;
    }

    StatusEndpointApplier statusEndpoint(CommandRunner runner) {
        StatusEndpointApplier applier = base.statusEndpoint(runner);
        ReflectUtil.setFieldValue(applier, "sqlHelper", db);
        return applier;
    }

    static Request apply(Stop stop, StatusEndpointApplier applier) throws InterruptedException {
        Request apply = stop.send(() -> {
            applier.checkPending();
            return null;
        });
        stop.awaitReached();
        return apply;
    }

    /** 讓磁碟和每一份備份都不同，才看得出有沒有寫入；回傳改完的內容 */
    Saved editByHand() throws IOException {
        Files.writeString(base.conf, "# edited by hand\n");
        Files.writeString(confd.resolve("a.conf"), "# a edited by hand\n");
        return disk();
    }

    // ---- 現況與斷言 ----

    Saved disk() throws IOException {
        return new Saved(Files.readString(base.conf), BakControllerRestoreNoGapTest.tree(confd));
    }

    Map<String, String> subs(String bakId) {
        Map<String, String> subs = new TreeMap<>();
        for (BakSub sub : controller.bakService.getSubList(bakId)) {
            assertNull(subs.put(sub.getName(), sub.getContent()), "重複的子項");
        }
        return subs;
    }

    /** 全部備份與快照，先建的在前 */
    List<Saved> backups() {
        List<Saved> backups = new ArrayList<>();
        for (Bak bak : db.findAll(Bak.class)) {
            backups.add(new Saved(bak.getContent(), subs(bak.getId())));
        }
        Collections.reverse(backups);
        return backups;
    }

    String newestBackup() {
        return db.findAll(Bak.class).get(0).getId();
    }

    /** 還原記的日誌；替換與狀態端點用別的名字 */
    List<String> restoreLogs() {
        return db.findAll(OperateLog.class).stream().filter(log -> "root".equals(log.getAdminName()))
                .map(log -> log.getBeforeConf() + "→" + log.getAfterConf()).toList();
    }

    /** files 是整個 nginx 資料夾 */
    record Live(Map<String, String> files, List<Saved> backups, List<String> restoreLogs) {}

    Map<String, String> files() throws IOException {
        return BakControllerRestoreNoGapTest.tree(base.nginx);
    }

    Live live() throws IOException {
        return new Live(files(), backups(), restoreLogs());
    }

    String text(String key) {
        String text = base.messages.get(key);
        assertNotNull(text, key);
        return text;
    }

    /** 還原停止：沒有新快照、沒有正式寫入、沒有日誌 */
    void stopped(String msg, JsonResult result, Live expected) throws IOException {
        assertFalse(result.isSuccess(), "這次還原應該停止");
        assertEquals(msg, result.getMsg());
        assertEquals(expected, live());
        assertEquals(List.of(), writtenBaks, "不可以開始寫檔");
    }

    /** 還原成功，而且從頭到現在只寫了這一次；earlier 是快照之前就有的備份，before 是還原前的磁碟 */
    void restoredOnce(JsonResult result, Saved expected, List<Saved> earlier, Saved before) throws IOException {
        assertTrue(result.isSuccess(), result.getMsg());
        assertEquals(expected, disk());
        List<Saved> all = new ArrayList<>(earlier);
        all.add(before);
        assertEquals(all, backups());
        assertEquals(List.of(before.main() + "→" + expected.main()), restoreLogs());
        assertEquals(1, writtenBaks.size());
    }

    // ---- 還原與重載互相等待 ----

    @Test void restoreLockS1() throws Exception {
        Saved before = disk();
        try (Stop stop = new Stop()) {
            controller.confDirWriter = new ConfDirWriter((event, name) -> {
                if (event == Event.HALF && name.equals(ConfDirWriter.MAIN)) {
                    stop.here();
                }
            }, new FileOps());
            Request restore = stop.send(this::restore);
            stop.awaitReached();
            assertEquals(MAIN, Files.readString(base.conf), "主檔還沒換");
            assertEquals(SOURCE.subs().get("b.conf"), Files.readString(confd.resolve("b.conf")), "子檔已換");

            Request reload = stop.send(base::reload);
            reload.queued();
            assertEquals(List.of(), base.reloads);

            stop.release();
            restoredOnce(restore.result(), SOURCE, List.of(SOURCE), before);
            assertTrue(reload.result().isSuccess());
            assertEquals(List.of(SOURCE.main()), base.reloads, "還原完成後才重載 1 次");
        }
    }

    @Test void restoreLockS2() throws Exception {
        Live before = live();
        Saved disk = disk();
        try (Stop stop = new Stop()) {
            Request reload = base.stoppedReload(stop);
            Request restore = stop.send(this::restore);
            restore.queued();
            assertEquals(before, live());

            stop.release();
            assertTrue(reload.result().isSuccess());
            restoredOnce(restore.result(), SOURCE, List.of(SOURCE), disk);
            assertEquals(List.of(MAIN), base.reloads);
        }
    }

    enum StatusEndpoint { APPLYING, ROLLING_BACK }

    @ParameterizedTest(name = "{0}") @EnumSource(StatusEndpoint.class)
    void restoreLockS3(StatusEndpoint phase) throws Exception {
        boolean rollback = phase == StatusEndpoint.ROLLING_BACK;
        AtomicInteger reloads = new AtomicInteger();
        try (Stop stop = new Stop()) {
            Request apply = apply(stop, statusEndpoint((cmd, timeoutMs) -> {
                if (cmd.contains("reload")) {
                    if (reloads.incrementAndGet() == 1 && rollback) {
                        return new CommandRunner.Result(1, "simulated reload failure");
                    }
                    stop.here();
                }
                return nginxOk(cmd);
            }));
            assertEquals(rollback ? 2 : 1, reloads.get());
            Live during = live();
            Saved disk = disk();
            assertEquals(new Saved(rollback ? MAIN : MONITORED, Map.of("a.conf", SUB)), disk);

            Request restore = stop.send(this::restore);
            restore.queued();
            assertEquals(during, live());

            stop.release();
            apply.result();
            assertEquals(rollback ? QpsMonitorConf.failed("reloadFailed") : QpsMonitorConf.APPLIED,
                    base.settings.get(QpsMonitorConf.STATE_KEY));
            // 套用成功時自己也會留一份備份，內容就是套用後的磁碟
            restoredOnce(restore.result(), SOURCE, rollback ? List.of(SOURCE) : List.of(SOURCE, disk), disk);
        }
    }

    @Test void restoreLockS4() throws Exception {
        Saved replaced = new Saved(NEW_MAIN, Map.of("a.conf", NEW_SUB));
        try (Stop stop = new Stop()) {
            base.useListener((event, name) -> {
                if (event == Event.HALF && name.equals(ConfDirWriter.MAIN)) {
                    stop.here();
                }
            });
            Request replace = stop.send(base::replace);
            stop.awaitReached();
            assertEquals(MAIN, Files.readString(base.conf), "主檔還沒換");
            assertEquals(NEW_SUB, Files.readString(base.sub), "子檔已換");

            Request restore = stop.send(this::restore);
            restore.queued();
            assertEquals(List.of(SOURCE), backups());

            stop.release();
            assertTrue(replace.result().isSuccess());
            restoredOnce(restore.result(), SOURCE, List.of(SOURCE, replaced), replaced);
        }
    }

    @Test void restoreLockS6() throws Exception {
        Live before = live();
        Saved disk = disk();
        try (Stop stop = new Stop()) {
            Request reload = base.stoppedReload(stop);
            Request restore = stop.send(this::restore);
            restore.queued();
            restore.thread.interrupt();
            stopped(STOPPED.get(""), restore.result(), before);
            assertTrue(restore.interrupted, "中斷旗標要保留");

            stop.release();
            assertTrue(reload.result().isSuccess());
            assertEquals(before, live(), "放開鎖之後不補寫");
            restoredOnce(stop.send(this::restore).result(), SOURCE, List.of(SOURCE), disk);
        }
    }

    @Test void restoreLockS7() throws Exception {
        try (Stop stop = new Stop()) {
            base.stoppedReload(stop);
            Request restore = stop.send(this::restore);
            restore.queued();
            Files.writeString(Files.createDirectory(confd.resolve("stale")).resolve("x.conf"), "stale");
            Live before = live();

            stop.release();
            stopped(text("bakStr.restoreConfdUnsupported"), restore.result(), before);
        }
    }

    @Test void restoreLockS8() throws Exception {
        Path other = Files.writeString(Files.createDirectory(base.nginx.resolve("other")).resolve("nginx.conf"), "other main");
        Files.writeString(Files.createDirectory(other.resolveSibling("conf.d")).resolve("a.conf"), "other sub");
        Live before = live();
        assertEquals("other sub", before.files().get("other/conf.d/a.conf"), "新舊兩個路徑都要比對");
        try (Stop stop = new Stop()) {
            base.stoppedReload(stop);
            Request restore = stop.send(this::restore);
            restore.queued();
            base.settings.set("nginxPath", other.toString().replace('\\', '/'));

            stop.release();
            stopped(STOPPED.get(""), restore.result(), before);
        }
    }

    @ParameterizedTest(name = "withSubs={0}") @ValueSource(booleans = {true, false})
    void restoreLockS9(boolean withSubs) throws Exception {
        String id = withSubs ? source : insert(new Saved("# no subs\n", Map.of()));
        try (Stop stop = new Stop()) {
            base.stoppedReload(stop);
            Request restore = stop.send(() -> restore(id));
            restore.queued();
            controller.del(id);
            Live deleted = live();
            assertEquals(withSubs ? List.of() : List.of(SOURCE), deleted.backups());

            stop.release();
            stopped(text("bakStr.fileNotExist"), restore.result(), deleted);
        }
    }

    /** 刪除停住的時間點：還原重讀之前，或第一次查詢之後（先讀主筆的寫法會漏掉這一種） */
    enum DeleteAt { BEFORE_REREAD, AFTER_FIRST_READ }

    @ParameterizedTest(name = "{0}") @EnumSource(DeleteAt.class)
    void restoreLockS10(DeleteAt at) throws Exception {
        Map<String, String> files = files();
        try (Stop stop = new Stop()) {
            db.beforeSubsDelete = stop::here;
            AtomicBoolean sent = new AtomicBoolean();
            Consumer<Class<?>> delete = type -> {
                if (sent.compareAndSet(false, true)) {
                    stop.send(() -> controller.del(source));
                    try {
                        stop.awaitReached();
                    } catch (InterruptedException e) {
                        throw new IllegalStateException(e);
                    }
                }
            };
            if (at == DeleteAt.BEFORE_REREAD) {
                db.beforeLockedRead = delete;
            } else {
                db.afterLockedRead = delete;
            }
            stopped(text("bakStr.fileNotExist"), stop.send(this::restore).result(), new Live(files, List.of(), List.of()));
            assertEquals(SOURCE.subs(), subs(source), "刪除要停在子項還在的時候");
        }
        assertEquals(new Live(files, List.of(), List.of()), live());
    }

    @Test void restoreLockS11() throws Exception {
        try (Stop reload = new Stop(); Stop clear = new Stop()) {
            Request clearing = stoppedClear(clear);
            assertTrue(replaceWithX().isSuccess());
            String x = newestBackup();
            base.stoppedReload(reload);
            editByHand();
            Live before = live();
            assertEquals(List.of(X), before.backups());

            Request restore = reload.send(() -> restore(x));
            restore.queued();
            clear.release();
            clearing.result();

            reload.release();
            stopped(STOPPED.get(""), restore.result(), new Live(before.files(), List.of(X_WITHOUT_SUBS), List.of()));
        }
    }

    /** 保證的界線：重讀子項之後才被清空，仍寫入鎖外讀到的完整內容 */
    @Test void restoreLockS12() throws Exception {
        try (Stop reload = new Stop(); Stop clear = new Stop()) {
            Request clearing = stoppedClear(clear);
            assertTrue(replaceWithX().isSuccess());
            String x = newestBackup();
            base.stoppedReload(reload);
            Saved before = editByHand();
            AtomicBoolean cleared = new AtomicBoolean();
            db.beforeLockedRead = type -> {
                if (type == Bak.class && cleared.compareAndSet(false, true)) {
                    clear.release();
                    try {
                        clearing.result();
                    } catch (Exception e) {
                        throw new IllegalStateException(e);
                    }
                }
            };

            Request restore = reload.send(() -> restore(x));
            restore.queued();
            assertEquals(List.of(X), backups());
            reload.release();
            restoredOnce(restore.result(), X, List.of(X_WITHOUT_SUBS), before);
            assertTrue(cleared.get(), "清空要在重讀主筆之前完成");
        }
    }

    /** 保證的界線：鎖外讀取之前就被清空，照現況還原成沒有子檔 */
    @Test void restoreLockS13() throws Exception {
        try (Stop reload = new Stop(); Stop clear = new Stop()) {
            Request clearing = stoppedClear(clear);
            assertTrue(replaceWithX().isSuccess());
            String x = newestBackup();
            clear.release();
            clearing.result();
            base.stoppedReload(reload);
            Saved before = editByHand();
            assertEquals(List.of(X_WITHOUT_SUBS), backups());

            Request restore = reload.send(() -> restore(x));
            restore.queued();
            reload.release();
            restoredOnce(restore.result(), X_WITHOUT_SUBS, List.of(X_WITHOUT_SUBS), before);
        }
    }

    /** 替換存到名為 name 的子項之前停住 */
    void stopReplaceBeforeSub(Stop stop, String name) {
        db.beforeInsert = row -> {
            if (row instanceof BakSub sub && sub.getName().equals(name)) {
                stop.here();
            }
        };
    }

    @Test void restoreLockS14() throws Exception {
        try (Stop clear = new Stop(); Stop replace = new Stop()) {
            Request clearing = stoppedClear(clear);
            stopReplaceBeforeSub(replace, "b.conf");
            Request replacing = replace.send(this::replaceWithX);
            replace.awaitReached();
            String x = newestBackup();
            assertEquals(Map.of("a.conf", X.subs().get("a.conf")), subs(x));
            clear.release();
            clearing.result();
            assertEquals(List.of(X_WITHOUT_SUBS), backups());
            Map<String, String> files = files();
            assertEquals(X, disk());

            Request restore = replace.send(() -> restore(x));
            restore.queued();
            replace.release();
            assertTrue(replacing.result().isSuccess());
            Saved onlyB = new Saved(X.main(), Map.of("b.conf", X.subs().get("b.conf")));
            stopped(STOPPED.get(""), restore.result(), new Live(files, List.of(onlyB), List.of()));
        }
    }

    /** 保證的界線：兩次都讀到零筆，中間存進又被清掉的子項看不出來 */
    @Test void restoreLockS15() throws Exception {
        try (Stop reload = new Stop(); Stop clear = new Stop(); Stop replace = new Stop()) {
            Request clearing = stoppedClear(clear);
            stopReplaceBeforeSub(replace, "a.conf");
            Request replacing = replace.send(this::replaceWithX);
            replace.awaitReached();
            String x = newestBackup();
            assertEquals(List.of(X_WITHOUT_SUBS), backups());

            // 重載先排隊，替換放開鎖之後輪到它
            base.controller.reloadExec = cmd -> {
                reload.here();
                return "";
            };
            reload.send(base::reload).queued();
            Request restore = reload.send(() -> restore(x));
            restore.queued();
            replace.release();
            assertTrue(replacing.result().isSuccess());
            reload.awaitReached();
            assertEquals(List.of(X), backups());
            clear.release();
            clearing.result();
            assertEquals(List.of(X_WITHOUT_SUBS), backups());
            Saved before = editByHand();

            reload.release();
            restoredOnce(restore.result(), X_WITHOUT_SUBS, List.of(X_WITHOUT_SUBS), before);
        }
    }

    @Test void restoreLockS16() throws Exception {
        Live before = live();
        db.unreadable = BakSub.class;
        stopped(text("commonStr.errorInfo"), restore(), before);
    }

    @Test void restoreLockS17() throws Exception {
        try (Stop stop = new Stop()) {
            base.stoppedReload(stop);
            Request restore = stop.send(this::restore);
            restore.queued();
            addSub(source, "c.conf", "# late c\n");
            Live changed = live();

            stop.release();
            stopped(STOPPED.get(""), restore.result(), changed);
        }
    }

    enum Change { SUB_CONTENT, SUB_NAME, SUB_ORDER, MAIN_CONTENT }

    @ParameterizedTest(name = "{0}") @EnumSource(Change.class)
    void restoreLockS18(Change change) throws Exception {
        try (Stop stop = new Stop()) {
            base.stoppedReload(stop);
            Request restore = stop.send(this::restore);
            restore.queued();
            List<BakSub> subs = controller.bakService.getSubList(source);
            BakSub first = subs.get(0), second = subs.get(1);
            switch (change) {
                case SUB_CONTENT -> second.setContent("# changed\n");
                case SUB_NAME -> second.setName("z.conf");
                case SUB_ORDER -> {
                    // 順序照 ID，所以把兩筆的名稱與內容對調
                    String name = first.getName(), content = first.getContent();
                    first.setName(second.getName());
                    first.setContent(second.getContent());
                    second.setName(name);
                    second.setContent(content);
                }
                case MAIN_CONTENT -> {
                    Bak bak = db.findById(source, Bak.class);
                    bak.setContent("# changed\n");
                    db.updateById(bak);
                }
            }
            db.updateById(first);
            db.updateById(second);
            Live changed = live();
            assertEquals(change == Change.SUB_ORDER, changed.backups().equals(List.of(SOURCE)), "只有順序不同時內容要一樣");

            stop.release();
            stopped(STOPPED.get(""), restore.result(), changed);
        }
    }

    @Test void restoreLockS19() throws Exception {
        try (Stop stop = new Stop()) {
            db.beforeInsert = row -> {
                if (row instanceof BakSub) {
                    stop.here();
                }
            };
            Request apply = apply(stop, statusEndpoint((cmd, timeoutMs) -> nginxOk(cmd)));
            String applied = newestBackup();
            assertEquals(List.of(SOURCE, new Saved(MONITORED, Map.of())), backups());
            Map<String, String> files = files();

            Request restore = stop.send(() -> restore(applied));
            restore.queued();
            stop.release();
            apply.result();
            assertEquals(QpsMonitorConf.APPLIED, base.settings.get(QpsMonitorConf.STATE_KEY));
            Saved complete = new Saved(MONITORED, Map.of("a.conf", SUB));
            stopped(STOPPED.get(""), restore.result(), new Live(files, List.of(SOURCE, complete), List.of()));

            Saved before = editByHand();
            restoredOnce(stop.send(() -> restore(applied)).result(), complete, List.of(SOURCE, complete), before);
        }
    }

    /** 沒有設定執行檔時免校驗，其餘相同 */
    @ParameterizedTest(name = "checked={0}") @ValueSource(booleans = {true, false})
    void restoreLockS20(boolean checked) throws Exception {
        Saved before = disk();
        List<Boolean> lockHeld = new CopyOnWriteArrayList<>();
        AtomicBoolean checkedUnderLock = new AtomicBoolean();
        check.reply = payload -> {
            checkedUnderLock.set(ConfWriteLock.isHeldByCurrentThread());
            return new NginxTestResult(true, "c", "ok", false);
        };
        controller.confDirWriter = new ConfDirWriter((event, name) -> lockHeld.add(ConfWriteLock.isHeldByCurrentThread()),
                new FileOps());
        try (Stop stop = new Stop()) {
            base.stoppedReload(stop);
            base.settings.set("nginxExe", checked ? "nginx" : "");
            db.beforeInsert = row -> lockHeld.add(ConfWriteLock.isHeldByCurrentThread());
            Request restore = stop.send(this::restore);
            restore.queued();
            assertEquals(checked ? 1 : 0, check.calls, "校驗在取鎖之前");
            Object bakReadOutside = db.bakReadOutside, subsReadOutside = db.subsReadOutside;

            stop.release();
            JsonResult result = restore.result();
            restoredOnce(result, SOURCE, List.of(SOURCE), before);
            assertEquals(checked ? null : text("bakStr.restoreCheckSkipped"), result.getObj());
            assertSame(bakReadOutside, writtenBaks.get(0), "要寫入鎖外讀到的那一份");
            assertSame(subsReadOutside, writtenSubs.get(0), "要寫入鎖外讀到的那一份");
        }
        assertEquals(checked ? 1 : 0, check.calls);
        if (checked) {
            assertFalse(checkedUnderLock.get(), "校驗時不可以持有共用鎖");
            assertEquals(SOURCE.main(), check.payload.nginxContent());
            assertEquals(List.of("b.conf", "a.conf"), check.payload.subName());
            assertEquals(List.of("# backup b\n", "# backup a\n"), check.payload.subContent());
        }
        // 快照主筆與 1 筆子項、三個檔各 2 次通知、日誌
        assertEquals(Collections.nCopies(9, true), lockHeld, "存快照、寫檔、記日誌都要持有共用鎖");
    }

    // ---- 其他停止的情況 ----

    /** 鎖內重讀失敗的地方；子項轉換失敗是 restoreLockS16 */
    enum ReadFailure { SUBS_QUERY, MAIN_QUERY, MAIN_CONVERSION }

    @ParameterizedTest(name = "{0}") @EnumSource(ReadFailure.class)
    void restoreRereadFailureStops(ReadFailure failure) throws Exception {
        Live before = live();
        if (failure == ReadFailure.MAIN_CONVERSION) {
            db.unreadable = Bak.class;
        } else {
            Class<?> failing = failure == ReadFailure.SUBS_QUERY ? BakSub.class : Bak.class;
            db.beforeLockedRead = type -> {
                if (type == failing) {
                    throw new RuntimeException("simulated query failure");
                }
            };
        }
        stopped(text("commonStr.errorInfo"), restore(), before);
    }

    @Test void restoreTimeoutStops() throws Exception {
        System.setProperty(ConfWriteLock.TIMEOUT_PROPERTY, "1");
        Live before = live();
        Saved disk = disk();
        try (Stop stop = new Stop()) {
            Request reload = base.stoppedReload(stop);
            stopped(BUSY.get(""), stop.send(this::restore).result(), before);

            stop.release();
            assertTrue(reload.result().isSuccess());
            assertEquals(before, live(), "放開鎖之後不補寫");
            restoredOnce(stop.send(this::restore).result(), SOURCE, List.of(SOURCE), disk);
        }
    }

    /** 校驗沒過就直接回覆，不等鎖 */
    @Test void failedCheckDoesNotWait() throws Exception {
        Live before = live();
        check.reply = payload -> new NginxTestResult(false, "c", "", false);
        try (Stop stop = new Stop()) {
            base.stoppedReload(stop);
            stopped(text("bakStr.restoreCheckFail"), stop.send(this::restore).result(), before);
        }
    }

    /** 等待中的重載會把同一個路徑正規化後寫回設定，那不算改路徑 */
    @Test void restoreNormalizedPathIsNotAChange() throws Exception {
        Saved before = disk();
        String path = base.settings.get("nginxPath");
        base.settings.set("nginxPath", path.replace("/nginx.conf", "//nginx.conf"));
        try (Stop stop = new Stop()) {
            stop.send(() -> {
                ConfWriteLock.lock();
                try {
                    stop.here();
                } finally {
                    ConfWriteLock.unlock();
                }
                return null;
            });
            stop.awaitReached();
            Request reload = stop.send(base::reload);
            reload.queued();
            Request restore = stop.send(this::restore);
            restore.queued();

            stop.release();
            assertTrue(reload.result().isSuccess());
            assertEquals(path, base.settings.get("nginxPath"));
            restoredOnce(restore.result(), SOURCE, List.of(SOURCE), before);
        }
    }
}
