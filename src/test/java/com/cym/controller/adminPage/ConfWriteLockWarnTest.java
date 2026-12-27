package com.cym.controller.adminPage;

import static com.cym.controller.adminPage.ConfControllerReplaceLockTest.*;
import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.function.Supplier;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;

import com.cym.controller.adminPage.ConfControllerReplaceLockTest.Request;
import com.cym.controller.adminPage.ConfControllerReplaceLockTest.Stop;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;

/** E-844：替換與還原等不到共用鎖時，伺服器日誌恰有一行 WARN */
class ConfWriteLockWarnTest {
    /** 收 com.cym 底下全部的 log，不管寫在鎖裡還是呼叫端；LogCapture 看不到等級與例外 */
    static class Logs implements AutoCloseable {
        private final Logger logger = (Logger) LoggerFactory.getLogger("com.cym");
        private final ListAppender<ILoggingEvent> appender = new ListAppender<>();

        Logs() {
            appender.start();
            logger.addAppender(appender);
        }

        List<ILoggingEvent> all() {
            return List.copyOf(appender.list);
        }

        List<ILoggingEvent> warns(String fragment) {
            return all().stream().filter(e -> e.getLevel() == Level.WARN && e.getFormattedMessage().contains(fragment)).toList();
        }

        /** 含 fragment 的 WARN 恰有一行，而且也含其餘片段 */
        ILoggingEvent onlyWarn(String fragment, String... others) {
            List<ILoggingEvent> found = warns(fragment);
            assertEquals(1, found.size(), () -> fragment + " 的 WARN：" + found);
            String line = found.get(0).getFormattedMessage();
            for (String other : others) {
                assertTrue(line.contains(other), line);
            }
            return found.get(0);
        }

        @Override public void close() {
            logger.detachAppender(appender);
            appender.stop();
        }
    }

    @TempDir Path tmp;
    /** 還原的底座；替換與重載用它的 base */
    final BakControllerRestoreLockTest restore = new BakControllerRestoreLockTest();
    Logs logs;

    @BeforeEach void setup() throws Exception {
        restore.tmp = tmp;
        restore.setup();
        logs = new Logs();
    }

    @AfterEach void tearDown() {
        logs.close();
        restore.tearDown();
    }

    /** 重載持鎖停住，等鎖時限 1 秒；兩個替換端點的回應與零寫入相同 */
    void replaceTimesOut(Supplier<JsonResult> replace) throws Exception {
        System.setProperty(ConfWriteLock.TIMEOUT_PROPERTY, "1");
        var before = restore.live();
        try (Stop stop = new Stop()) {
            restore.base.stoppedReload(stop);
            refused(BUSY.get(""), stop.send(replace).result());
            assertEquals(before, restore.live());
        }
        String line = logs.onlyWarn("op=replace", "reason=timeout", "limit=1s").getFormattedMessage();
        assertFalse(line.contains("listen"), "不可含設定內容：" + line);
    }

    @Test void replaceTimeoutLogsOneWarn() throws Exception {
        replaceTimesOut(restore.base::replace);
    }

    @Test void apiReplaceTimeoutLogsOneWarn() throws Exception {
        replaceTimesOut(restore.base::apiReplace);
    }

    @Test void replaceInterruptLogsOneWarn() throws Exception {
        var before = restore.live();
        try (Stop stop = new Stop()) {
            restore.base.stoppedReload(stop);
            Request replace = stop.send(restore.base::replace);
            replace.queued();
            replace.thread.interrupt();
            refused(STOPPED.get(""), replace.result());
            assertTrue(replace.interrupted, "中斷旗標要保留");
            assertEquals(before, restore.live());
        }
        logs.onlyWarn("op=replace", "reason=interrupted");
    }

    @Test void replaceSuccessLogsNoLockWarn() throws Exception {
        JsonResult result = restore.base.replace();
        assertTrue(result.isSuccess(), result.getMsg());
        assertEquals(NEW_MAIN, Files.readString(restore.base.conf));
        assertEquals(List.of(), logs.warns("op=replace"));
    }

    @Test void restoreTimeoutLogsOneWarn() throws Exception {
        System.setProperty(ConfWriteLock.TIMEOUT_PROPERTY, "1");
        var before = restore.live();
        try (Stop stop = new Stop()) {
            restore.base.stoppedReload(stop);
            restore.stopped(BUSY.get(""), stop.send(restore::restore).result(), before);
        }
        logs.onlyWarn("op=restore", "reason=timeout", "limit=1s", "bak=" + restore.source);
    }

    @Test void restoreInterruptLogsOneWarn() throws Exception {
        var before = restore.live();
        try (Stop stop = new Stop()) {
            restore.base.stoppedReload(stop);
            Request request = stop.send(restore::restore);
            request.queued();
            request.thread.interrupt();
            restore.stopped(STOPPED.get(""), request.result(), before);
            assertTrue(request.interrupted, "中斷旗標要保留");
        }
        logs.onlyWarn("op=restore", "reason=interrupted", "bak=" + restore.source);
    }
}
