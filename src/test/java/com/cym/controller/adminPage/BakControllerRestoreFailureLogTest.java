package com.cym.controller.adminPage;

import static com.cym.controller.adminPage.ConfControllerReplaceLockTest.*;
import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.controller.adminPage.BakControllerRestoreLockTest.Saved;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.model.OperateLog;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.utils.ConfDirWriter;
import com.cym.utils.ConfDirWriter.Event;
import com.cym.utils.ConfDirWriter.FileOps;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.spi.ILoggingEvent;
import cn.hutool.core.util.ReflectUtil;
import ch.qos.logback.classic.spi.ThrowableProxyUtil;

/** E-844：還原回 commonStr.errorInfo 時，伺服器日誌恰有一行 WARN 寫出停在哪個階段 */
class BakControllerRestoreFailureLogTest {
    @TempDir Path tmp;
    final BakControllerRestoreLockTest restore = new BakControllerRestoreLockTest();
    ConfWriteLockWarnTest.Logs logs;

    /** nginxExe 由底座設成非空，校驗預設通過 */
    @BeforeEach void setup() throws Exception {
        restore.tmp = tmp;
        restore.setup();
        Files.writeString(restore.confd.resolve("c.conf"), "# old c\n");
        logs = new ConfWriteLockWarnTest.Logs();
    }

    @AfterEach void tearDown() {
        logs.close();
        restore.tearDown();
    }

    /** 訊息連同例外的堆疊文字 */
    static String text(ILoggingEvent event) {
        String text = event.getFormattedMessage();
        return event.getThrowableProxy() == null ? text : text + "\n" + ThrowableProxyUtil.asString(event.getThrowableProxy());
    }

    void failedAt(String stage, String bakId, String cause) {
        String line = text(logs.onlyWarn("stage=", "stage=" + stage, "bak=" + bakId));
        assertTrue(line.contains(cause), line);
    }

    @Test void writeFailureLogsStageWrite() throws Exception {
        String id = restore.insert(new Saved("# SECRET_MARK\n", Map.of()));
        // 子項照 id 由新到舊讀出，後存的先寫
        restore.addSub(id, "b.conf", "# new b\n");
        restore.addSub(id, "a.conf", "# new a\n");
        assertEquals(List.of("a.conf", "b.conf"),
                restore.controller.bakService.getSubList(id).stream().map(BakSub::getName).toList());
        List<Saved> earlier = restore.backups();
        Saved before = restore.disk();
        restore.controller.confDirWriter = new ConfDirWriter((event, name) -> {
            if (event == Event.HALF && name.equals("b.conf")) {
                throw new IOException("simulated write failure");
            }
        }, new FileOps());

        refused(restore.text("commonStr.errorInfo"), restore.restore(id));

        assertEquals(new Saved(before.main(), Map.of("a.conf", "# new a\n", "c.conf", "# old c\n")), restore.disk());
        assertEquals(earlier.size() + 1, restore.backups().size());
        assertEquals(before, restore.backups().get(earlier.size()), "快照要保留");
        assertEquals(List.of(), restore.restoreLogs());
        failedAt("write", id, "simulated write failure");
        assertTrue(logs.all().stream().noneMatch(event -> text(event).contains("SECRET_MARK")));
    }

    @Test void snapshotFailureLogsStageSnapshot() throws Exception {
        var before = restore.live();
        restore.db.beforeInsert = row -> {
            if (row instanceof Bak) {
                throw new RuntimeException("simulated snapshot failure");
            }
        };
        restore.stopped(restore.text("commonStr.errorInfo"), restore.restore(), before);
        failedAt("snapshot", restore.source, "simulated snapshot failure");
    }

    @Test void readFailureLogsStageReadCurrent() throws Exception {
        List<Saved> backups = restore.backups();
        // 不合法的 UTF-8：Files.readString 丟 MalformedInputException
        byte[] broken = { (byte) 0xC3, (byte) 0x28 };
        Files.write(restore.base.conf, broken);

        refused(restore.text("commonStr.errorInfo"), restore.restore());

        assertArrayEquals(broken, Files.readAllBytes(restore.base.conf));
        assertEquals(backups, restore.backups());
        assertEquals(List.of(), restore.writtenBaks);
        failedAt("read-current", restore.source, "MalformedInputException");
    }

    @Test void checkFailureLogsStageCheck() throws Exception {
        var before = restore.live();
        restore.check.failure = new RuntimeException("simulated check failure");
        restore.stopped(restore.text("commonStr.errorInfo"), restore.restore(), before);
        failedAt("check", restore.source, "simulated check failure");
    }

    /** 只在沒有持鎖時動手：子項查詢丟例外，或查到的最後一筆轉換失敗 */
    static class OutsideDb extends BakControllerRestoreLockTest.HookedDb {
        volatile boolean throwOnSubs, brokenSub;

        OutsideDb() throws Exception {}

        @Override public <T> List<T> findListByQuery(ConditionWrapper where, Sort sort, Class<T> type) {
            if (throwOnSubs && type == BakSub.class && !ConfWriteLock.isHeldByCurrentThread()) {
                throw new RuntimeException("simulated sub read failure");
            }
            return super.findListByQuery(where, sort, type);
        }

        @Override public <T> List<T> buildObjects(List<Map<String, Object>> rows, Class<T> type) {
            if (!brokenSub || type != BakSub.class || ConfWriteLock.isHeldByCurrentThread()) {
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

    /** 底座的資料庫換成 OutsideDb，備份來源重新寫入 */
    OutsideDb outsideDb() throws Exception {
        // 先關舊的再建新的：SqliteSqlHelper 關閉時會還原全域 SQL 方言
        restore.db.close();
        OutsideDb db = new OutsideDb();
        restore.db = db;
        ReflectUtil.setFieldValue(restore.base.confService, "sqlHelper", db);
        ReflectUtil.setFieldValue(restore.base.logs, "sqlHelper", db);
        ReflectUtil.setFieldValue(restore.controller.bakService, "sqlHelper", db);
        ReflectUtil.setFieldValue(restore.controller, "sqlHelper", db);
        restore.source = restore.insert(BakControllerRestoreLockTest.SOURCE);
        return db;
    }

    @Test void subReadFailureLogsStageReadBackup() throws Exception {
        OutsideDb db = outsideDb();
        var before = restore.live();
        db.throwOnSubs = true;

        JsonResult result = restore.restore();

        db.throwOnSubs = false;
        restore.stopped(restore.text("commonStr.errorInfo"), result, before);
        failedAt("read-backup", restore.source, "simulated sub read failure");
        assertEquals(0, restore.check.calls);
    }

    @Test void shortSubReadLogsStageReadBackup() throws Exception {
        OutsideDb db = outsideDb();
        String id = restore.insert(BakControllerRestoreLockTest.X);
        var before = restore.live();
        db.brokenSub = true;

        JsonResult result = restore.restore(id);

        db.brokenSub = false;
        restore.stopped(restore.text("commonStr.errorInfo"), result, before);
        failedAt("read-backup", id, "Read 1 of 2 files");
        assertEquals(0, restore.check.calls);
    }

    /** 只有寫操作日誌會失敗 */
    void failOperateLog() {
        restore.db.beforeInsert = row -> {
            if (row instanceof OperateLog) {
                throw new RuntimeException("simulated log failure");
            }
        };
    }

    @Test void logFailureStillReportsRestored() throws Exception {
        String id = restore.insert(BakControllerRestoreLockTest.X);
        int earlier = restore.backups().size();
        failOperateLog();

        JsonResult result = restore.restore(id);

        assertTrue(result.isSuccess(), result.getMsg());
        assertEquals(restore.text("bakStr.restoreLogMissing"), result.getObj());
        assertEquals(BakControllerRestoreLockTest.X.main(), restore.disk().main());
        assertEquals(earlier + 1, restore.backups().size());
        assertEquals(List.of(), restore.db.findAll(OperateLog.class));
        ILoggingEvent event = logs.onlyWarn("stage=", "stage=operate-log", "bak=" + id);
        assertEquals(Level.WARN, event.getLevel());
        assertNotNull(event.getThrowableProxy());
        String line = text(event);
        assertTrue(line.contains("Restored backup") && line.contains("simulated log failure"), line);
        assertFalse(line.contains("Restore failed"), line);
    }

    @Test void logFailureWithoutCheckJoinsBothNotices() throws Exception {
        restore.base.settings.set("nginxExe", "");
        failOperateLog();

        JsonResult result = restore.restore();

        assertTrue(result.isSuccess(), result.getMsg());
        assertEquals(restore.text("bakStr.restoreCheckSkipped") + " " + restore.text("bakStr.restoreLogMissing"),
                result.getObj());
    }

    @Test void successfulRestoreHasNoStageWarn() throws Exception {
        restore.base.settings.set("nginxExe", "");
        JsonResult result = restore.restore();
        assertTrue(result.isSuccess(), result.getMsg());
        assertEquals(1, logs.warns("Restored backup").size(), "未校驗的既有提示照舊");
        assertEquals(List.of(), logs.warns("stage="));
    }
}
