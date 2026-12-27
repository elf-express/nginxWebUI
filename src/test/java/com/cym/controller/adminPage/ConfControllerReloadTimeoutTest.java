package com.cym.controller.adminPage;

import static com.cym.controller.adminPage.ConfControllerReplaceLockTest.*;
import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.controller.adminPage.ConfControllerReplaceLockTest.Request;
import com.cym.controller.adminPage.ConfControllerReplaceLockTest.Stop;
import com.cym.service.NginxTestService.NginxTimeoutException;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;
import com.cym.utils.NginxPathGuard;

/** E-848：重載指令有時限；逾時就停掉指令、放開共用鎖並回失敗，未逾時的結果照舊 */
class ConfControllerReloadTimeoutTest {
    /** 語言 → 文字，逐字照 E-843 決定第 7 點；空字串是預設語言（簡體） */
    static final Map<String, String> TIMEOUT = Map.of(
            "", "重新装载指令超时，已停止。配置可能尚未生效，请检查 nginx 状态后再试。",
            "zh_TW", "重新裝載指令逾時，已停止。設定可能尚未生效，請檢查 nginx 狀態後再試。",
            "en_US", "The reload command timed out and was stopped. The configuration may not be in effect. Check nginx status and try again.");

    @TempDir Path tmp;
    final ConfControllerReplaceLockTest base = new ConfControllerReplaceLockTest();
    /** 假 nginx 開始執行時寫下自己與子程序的 PID */
    Path pids;
    ConfWriteLockWarnTest.Logs logs;

    @BeforeEach void setup() throws Exception {
        base.tmp = tmp;
        base.setup();
        // 底座換掉了重載指令，這裡要跑正式的預設值
        base.controller.reloadExec = new ConfController().reloadExec;
        NginxPathGuard.configure(null, List.of());
        pids = tmp.resolve("pids");
        logs = new ConfWriteLockWarnTest.Logs();
    }

    @AfterEach void tearDown() {
        logs.close();
        System.clearProperty(ConfController.RELOAD_TIMEOUT_PROPERTY);
        NginxPathGuard.resetDefaults();
        base.clearTimeout();
    }

    void useNginx(String body) throws Exception {
        Path script = Files.createDirectory(tmp.resolve("bin")).resolve("nginx");
        Files.writeString(script, "#!/bin/sh\n" + body);
        Files.setPosixFilePermissions(script, PosixFilePermissions.fromString("rwxr-xr-x"));
        base.settings.set("nginxExe", script.toString());
    }

    /** 重載指令會跑 30 秒 */
    void useSlowNginx() throws Exception {
        useNginx("sleep 30 &\necho \"$$ $!\" > '" + pids + ".tmp'\nmv '" + pids + ".tmp' '" + pids + "'\nwait\n");
    }

    void limitOneSecond() {
        System.setProperty(ConfController.RELOAD_TIMEOUT_PROPERTY, "1");
    }

    /** 被殺掉的孤兒在容器裡可能留成 zombie（isAlive 仍為 true），視同已停止 */
    static boolean running(long pid) throws Exception {
        Path stat = Path.of("/proc/" + pid + "/stat");
        if (Files.exists(stat)) {
            String text = Files.readString(stat);
            return text.charAt(text.lastIndexOf(')') + 2) != 'Z';
        }
        return ProcessHandle.of(pid).map(ProcessHandle::isAlive).orElse(false);
    }

    void commandStopped() throws Exception {
        for (String pid : Files.readString(pids).trim().split(" ")) {
            assertFalse(running(Long.parseLong(pid)), "重載指令與子程序都要停掉：" + pid);
        }
    }

    /** 從另一個執行緒替換：共用鎖可重入，同一個執行緒看不出鎖有沒有放開 */
    void lockIsFree(Stop stop) throws Exception {
        System.setProperty(ConfWriteLock.TIMEOUT_PROPERTY, "1");
        base.replacedOnce(stop.send(base::replace).result(), "tester");
        assertEquals(List.of(), logs.warns("op=replace"));
    }

    @Test @DisabledOnOs(OS.WINDOWS)
    void timeoutAnswersErrorAndStopsCommand() throws Exception {
        useSlowNginx();
        limitOneSecond();
        long start = System.nanoTime();

        JsonResult result = base.reload();

        assertTrue(System.nanoTime() - start < TimeUnit.SECONDS.toNanos(10), "10 秒內要回應");
        refused(TIMEOUT.get(""), result);
        commandStopped();
        String line = logs.onlyWarn("limit=", "reload", "limit=1s", base.settings.get("nginxExe")).getFormattedMessage();
        assertFalse(line.contains("nginx -t"), line);
    }

    @Test @DisabledOnOs(OS.WINDOWS)
    void lockIsFreeAfterTimeout() throws Exception {
        useSlowNginx();
        limitOneSecond();
        try (Stop stop = new Stop()) {
            refused(TIMEOUT.get(""), stop.send(base::reload).result());
            lockIsFree(stop);
        }
    }

    @Test @DisabledOnOs(OS.WINDOWS)
    void apiReloadFailsOnTimeout() throws Exception {
        useSlowNginx();
        limitOneSecond();

        JsonResult<?> result = base.api.reload();

        assertFalse(result.isSuccess());
        logs.onlyWarn("limit=", "reload", "limit=1s");
    }

    @Test @DisabledOnOs(OS.WINDOWS)
    void fastReloadIsUnchanged() throws Exception {
        useNginx("echo 'signal process started' >&2\n");

        JsonResult<?> result = base.reload();

        assertTrue(result.isSuccess(), result.getMsg());
        String html = (String) result.getObj();
        assertTrue(html.contains(base.messages.get("confStr.reloadSuccess")), html);
        assertTrue(html.contains("signal process started"), html);
        assertEquals(List.of(), logs.warns("limit="));
    }

    @ParameterizedTest @ValueSource(strings = { "abc", "0" })
    void invalidPropertyFallsBackTo60(String value) {
        System.setProperty(ConfController.RELOAD_TIMEOUT_PROPERTY, value);

        assertEquals(60, ConfController.reloadTimeoutSeconds());

        logs.onlyWarn("nginxwebui.reloadTimeoutSeconds");
    }

    @Test @DisabledOnOs(OS.WINDOWS)
    void interruptKeepsFlagAndAnswersReloadFail() throws Exception {
        useSlowNginx();
        try (Stop stop = new Stop()) {
            Request reload = stop.send(base::reload);
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS);
            while (!Files.exists(pids) && System.nanoTime() < deadline) {
                Thread.sleep(20);
            }
            assertTrue(Files.exists(pids), "重載指令沒有開始執行");
            reload.thread.interrupt();

            JsonResult<?> result = reload.result();

            assertTrue(result.isSuccess(), result.getMsg());
            String html = (String) result.getObj();
            assertTrue(html.contains(base.messages.get("confStr.reloadFail")), html);
            assertTrue(reload.interrupted, "中斷旗標要保留");
            commandStopped();
            assertEquals(List.of(), logs.warns("limit="), "中斷不是逾時");
            lockIsFree(stop);
        }
    }

    @Test void outputReadFailureIsTreatedAsTimeout() throws Exception {
        base.controller.reloadExec = cmd -> {
            throw new NginxTimeoutException("nginx -t output read failed: x", "");
        };
        try (Stop stop = new Stop()) {
            refused(TIMEOUT.get(""), stop.send(base::reload).result());

            String line = BakControllerRestoreFailureLogTest.text(logs.onlyWarn("limit=", "reload"));
            assertFalse(line.contains("nginx -t"), line);
            lockIsFree(stop);
        }
    }

    @Test void reloadTimeoutKeyHasThreeLanguages() {
        base.translated(TIMEOUT, "confStr.reloadTimeout");
        assertTrue(TIMEOUT.get("en_US").chars().allMatch(c -> c < 0x2E80));
    }
}
