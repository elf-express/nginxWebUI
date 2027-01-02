package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.function.BiFunction;
import java.util.function.BooleanSupplier;
import java.util.function.IntPredicate;
import java.util.function.Supplier;
import java.util.stream.Stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import cn.hutool.core.util.ReflectUtil;
import com.cym.config.HomeConfig;
import com.cym.controller.api.NginxApiController;
import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
import com.cym.model.Admin;
import com.cym.model.Bak;
import com.cym.model.OperateLog;
import com.cym.service.AdminService;
import com.cym.service.CommandRunner;
import com.cym.service.ConfService;
import com.cym.service.DashboardStatusClient;
import com.cym.service.HaAppliedConf;
import com.cym.service.HaAutoSyncService;
import com.cym.service.OperateLogService;
import com.cym.service.QpsMonitorConf;
import com.cym.service.StatusEndpointApplier;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.ConfDirWriter;
import com.cym.utils.ConfDirWriter.Event;
import com.cym.utils.ConfDirWriter.FileOps;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

/** E-787：替換、重載、狀態端點的套用與回復共用一把鎖，不交錯執行 */
class ConfControllerReplaceLockTest {
    static final String TOKEN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123456";
    static final String MAIN = "http {\n    server {\n        listen 80;\n    }\n}";
    static final String BLOCK = QpsMonitorConf.render(18081, TOKEN, false);
    /** 與 ConfService 的輸出同形：監控區塊接在 http 區塊最後 */
    static final String MONITORED = "http {\n    server {\n        listen 80;\n    }\n    "
            + BLOCK.substring(0, BLOCK.length() - 1) + "    }\n}";
    static final String SUB = "server {\n    listen 81;\n}";
    /** 送出替換的內容，與磁碟上的都不同 */
    static final String NEW_MAIN = "http {\n    server {\n        listen 90;\n    }\n}";
    static final String NEW_SUB = "server {\n    listen 91;\n}";
    static final long WAIT_SECONDS = 5;

    /** 語言 → 文字，逐字照 Spec 做法 14；空字串是預設語言（簡體） */
    static final Map<String, String> BUSY = Map.of(
            "", "另一项配置操作仍在进行，本次没有更改正式配置，请稍后再试。",
            "zh_TW", "另一項設定作業還在進行，這次沒有變更正式設定，請稍後再試。",
            "en_US", "Another configuration operation is still in progress. This request did not change the live configuration. Please try again later.");
    static final Map<String, String> STOPPED = Map.of(
            "", "本次操作已停止，没有更改正式配置，请刷新页面后再试。",
            "zh_TW", "這次操作已停止，沒有變更正式設定，請重新整理頁面後再試。",
            "en_US", "The operation stopped before changing the live configuration. Please reload the page and try again.");

    @TempDir Path tmp;
    Path nginx, conf, sub, stage;
    final ConfController controller = new ConfController();
    final MessageUtils messages = TestMessages.load();
    final InMemorySqlHelper db = new InMemorySqlHelper();
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final OperateLogService logs = new OperateLogService();
    final HomeConfig homeConfig = new HomeConfig();
    final NginxApiController api = new NginxApiController();
    /** 記錄已套用的資料見 HaAppliedConfTest，這裡不做 */
    final HaAppliedConf applied = new HaAppliedConf() {
        @Override public Map<String, String> beforeReload() {
            return null;
        }
    };
    /** 每次執行重載指令時的主檔內容 */
    final List<String> reloads = new CopyOnWriteArrayList<>();
    /** 只固定產生的內容；寫檔走真的 ConfService */
    final ConfService confService = new ConfService() {
        @Override public synchronized ConfExt buildConf(Boolean decompose, Boolean check, boolean qpsMonitor) {
            return built(qpsMonitor ? MONITORED : MAIN, SUB);
        }

        /** 要替換的內容從這裡產生 */
        @Override public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
            return built(NEW_MAIN, NEW_SUB);
        }
    };

    static ConfExt built(String main, String sub) {
        ConfFile file = new ConfFile();
        file.setName("a.conf");
        file.setConf(sub);
        ConfExt ext = new ConfExt();
        ext.setConf(main);
        ext.setFileList(new ArrayList<>(List.of(file)));
        return ext;
    }

    @BeforeEach void setup() throws Exception {
        Path home = Files.createDirectory(tmp.resolve("home"));
        homeConfig.home = home.toString().replace('\\', '/') + "/";
        stage = home.resolve("temp-qps");
        nginx = Files.createDirectory(tmp.resolve("nginx"));
        conf = Files.writeString(nginx.resolve("nginx.conf"), MAIN);
        sub = Files.writeString(Files.createDirectory(nginx.resolve("conf.d")).resolve("a.conf"), SUB);

        settings.set("nginxPath", conf.toString().replace('\\', '/'));
        settings.set("nginxExe", "nginx");
        settings.set("decompose", "false");
        settings.set(QpsMonitorConf.STATE_KEY, QpsMonitorConf.PENDING);
        settings.set(QpsMonitorConf.TOKEN_KEY, TOKEN);
        settings.set(QpsMonitorConf.PORT_KEY, "18081");

        ReflectUtil.setFieldValue(logs, "sqlHelper", db);
        ReflectUtil.setFieldValue(confService, "sqlHelper", db);
        ReflectUtil.setFieldValue(confService, "operateLogService", logs);
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        controller.settingService = settings;
        controller.confService = confService;
        controller.haAppliedConf = applied;
        controller.haAutoSyncService = new HaAutoSyncService() {
            @Override public void trigger() {
            }
        };
        controller.reloadExec = cmd -> reloaded();
        ReflectUtil.setFieldValue(controller, "adminService", new AdminService() {
            @Override public Admin getByToken(String token) {
                Admin admin = new Admin();
                admin.setName("token-admin");
                return "good-token".equals(token) ? admin : null;
            }
        });
        ReflectUtil.setFieldValue(api, "confController", controller);
    }

    @AfterEach void clearTimeout() {
        System.clearProperty(ConfWriteLock.TIMEOUT_PROPERTY);
    }

    void useListener(ConfDirWriter.Listener listener) {
        ReflectUtil.setFieldValue(confService, "confDirWriter", new ConfDirWriter(listener, new FileOps()));
    }

    /** 每一項預檢都會通過的狀態端點；nginx 指令交給 runner */
    StatusEndpointApplier statusEndpoint(CommandRunner runner) {
        StatusEndpointApplier applier = new StatusEndpointApplier();
        ReflectUtil.setFieldValue(applier, "settingService", settings);
        ReflectUtil.setFieldValue(applier, "confService", confService);
        ReflectUtil.setFieldValue(applier, "homeConfig", homeConfig);
        ReflectUtil.setFieldValue(applier, "sqlHelper", db);
        ReflectUtil.setFieldValue(applier, "operateLogService", logs);
        ReflectUtil.setFieldValue(applier, "confController", controller);
        ReflectUtil.setFieldValue(applier, "haAppliedConf", applied);
        ReflectUtil.setFieldValue(applier, "haAutoSyncService", controller.haAutoSyncService);
        ReflectUtil.setFieldValue(applier, "nginxRunning", (BooleanSupplier) () -> true);
        ReflectUtil.setFieldValue(applier, "portFree", (IntPredicate) port -> true);
        ReflectUtil.setFieldValue(applier, "probe", (BiFunction<Integer, String, DashboardStatusClient.Probe>) (port,
                token) -> new DashboardStatusClient.Probe(new DashboardStatusClient.Counters(1, 1, 1), null));
        ReflectUtil.setFieldValue(applier, "verifyWindowMs", 0L);
        ReflectUtil.setFieldValue(applier, "runner", runner);
        return applier;
    }

    static CommandRunner.Result nginxOk(List<String> cmd) {
        return new CommandRunner.Result(0, cmd.contains("-V") ? "configure arguments: --with-http_stub_status_module" : "");
    }

    /** daemon：萬一卡在鎖上，測試只會失敗，不會讓 JVM 結束不了 */
    static Thread start(Runnable action) {
        Thread thread = new Thread(action);
        thread.setDaemon(true);
        thread.start();
        return thread;
    }

    static void finished(Thread thread) throws InterruptedException {
        thread.join(TimeUnit.SECONDS.toMillis(WAIT_SECONDS));
        assertFalse(thread.isAlive(), "執行緒沒有在 " + WAIT_SECONDS + " 秒內結束");
    }

    /** 在另一個執行緒送出的請求 */
    static class Request {
        private final FutureTask<JsonResult> task;
        final Thread thread;
        /** 請求結束時執行緒的中斷旗標 */
        volatile boolean interrupted;

        Request(Supplier<JsonResult> action) {
            task = new FutureTask<>(() -> {
                JsonResult result = action.get();
                interrupted = Thread.currentThread().isInterrupted();
                return result;
            });
            thread = start(task);
        }

        /** 確認已經排在共用鎖上，還沒往下做 */
        void queued() {
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(WAIT_SECONDS);
            boolean queued;
            while (!(queued = ConfWriteLock.hasQueued(thread)) && thread.isAlive() && System.nanoTime() < deadline) {
                Thread.onSpinWait();
            }
            assertTrue(queued, "後到的一方沒有排在共用鎖上");
        }

        JsonResult result() throws Exception {
            finished(thread);
            return task.get();
        }
    }

    /** 先到的一方停住的地方；離開 try 時放行，並等從這裡送出的請求結束 */
    static class Stop implements AutoCloseable {
        private final CountDownLatch reached = new CountDownLatch(1), released = new CountDownLatch(1);
        private final List<Request> sent = new ArrayList<>();

        /** 停到放行為止；放行之後再經過就不停。不設上限：先到的一方自己醒來會讓後到的一方誤以為等到了 */
        void here() {
            reached.countDown();
            try {
                released.await();
            } catch (InterruptedException e) {
                throw new IllegalStateException(e);
            }
        }

        void awaitReached() throws InterruptedException {
            assertTrue(reached.await(WAIT_SECONDS, TimeUnit.SECONDS), "先到的一方沒有停在指定的地方");
        }

        Request send(Supplier<JsonResult> action) {
            Request request = new Request(action);
            sent.add(request);
            return request;
        }

        void release() {
            released.countDown();
        }

        @Override public void close() throws InterruptedException {
            release();
            for (Request request : sent) {
                request.thread.join(TimeUnit.SECONDS.toMillis(WAIT_SECONDS));
            }
        }
    }

    /** 正式檔（主檔、conf.d 與同一層其他檔）、備份的主檔內容、操作日誌 */
    record Live(Map<String, String> files, List<String> backups, List<String> logs) {}

    Live live() throws IOException {
        Map<String, String> files = new TreeMap<>();
        try (Stream<Path> paths = Files.walk(nginx)) {
            for (Path path : paths.filter(Files::isRegularFile).toList()) {
                files.put(nginx.relativize(path).toString(), Files.readString(path));
            }
        }
        return new Live(files, backups(), operators());
    }

    List<String> backups() {
        return db.findAll(Bak.class).stream().map(Bak::getContent).toList();
    }

    List<String> operators() {
        return db.findAll(OperateLog.class).stream().map(OperateLog::getAdminName).toList();
    }

    String reloaded() {
        try {
            reloads.add(Files.readString(conf));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        return "";
    }

    JsonResult replace() {
        return controller.replace(controller.getReplaceJson(), "tester");
    }

    /** 帶 token 的 /api/nginx/replace；沒有操作人會在取鎖之前就失敗 */
    JsonResult apiReplace() {
        ContextHolder.currentSet(new FakeContext("/api/nginx/replace").header("token", "good-token"));
        try {
            return api.replace();
        } finally {
            ContextHolder.currentRemove();
        }
    }

    JsonResult reload() {
        return controller.reload(null, null, null);
    }

    /** 送出重載，並等它停在重載指令執行中 */
    Request stoppedReload(Stop stop) throws InterruptedException {
        controller.reloadExec = cmd -> {
            reloaded();
            stop.here();
            return "";
        };
        Request reload = stop.send(this::reload);
        stop.awaitReached();
        return reload;
    }

    static void refused(String msg, JsonResult result) {
        assertFalse(result.isSuccess(), "這次替換應該停止");
        assertEquals(msg, result.getMsg());
    }

    /** 替換成功，而且從頭到現在只寫了這一次 */
    void replacedOnce(JsonResult result, String operator) throws IOException {
        assertTrue(result.isSuccess(), result.getMsg());
        assertEquals(NEW_MAIN, Files.readString(conf));
        assertEquals(NEW_SUB, Files.readString(sub));
        assertEquals(List.of(NEW_MAIN), backups());
        assertEquals(List.of(operator), operators());
    }

    void translated(Map<String, String> expected, String key) {
        expected.forEach((lang, text) -> {
            settings.set("lang", lang);
            assertEquals(text, messages.get(key), lang);
        });
        settings.set("lang", "");
    }

    // ---- 替換與重載互相等待 ----

    @Test void replaceLockS1() throws Exception {
        try (Stop stop = new Stop()) {
            useListener((event, name) -> {
                if (event == Event.HALF && name.equals(ConfDirWriter.MAIN)) {
                    stop.here();
                }
            });
            Request replace = stop.send(this::replace);
            stop.awaitReached();
            assertEquals(NEW_SUB, Files.readString(sub));
            assertEquals(MAIN, Files.readString(conf), "子檔已換、主檔還沒換");

            Request reload = stop.send(this::reload);
            reload.queued();
            assertEquals(List.of(), reloads);

            stop.release();
            replacedOnce(replace.result(), "tester");
            assertTrue(reload.result().isSuccess());
            assertEquals(List.of(NEW_MAIN), reloads, "替換完成後才重載 1 次");
        }
    }

    @Test void replaceLockS2() throws Exception {
        Live before = live();
        try (Stop stop = new Stop()) {
            Request reload = stoppedReload(stop);

            Request replace = stop.send(this::replace);
            replace.queued();
            assertEquals(before, live());

            stop.release();
            assertTrue(reload.result().isSuccess());
            replacedOnce(replace.result(), "tester");
            assertEquals(List.of(MAIN), reloads);
        }
    }

    @Test void replaceLockS3() throws Exception {
        try (Stop stop = new Stop()) {
            StatusEndpointApplier applier = statusEndpoint((cmd, timeoutMs) -> {
                if (cmd.contains("reload")) {
                    reloaded();
                    stop.here();
                }
                return nginxOk(cmd);
            });
            Request apply = stop.send(() -> {
                applier.checkPending();
                return null;
            });
            stop.awaitReached();
            assertEquals(QpsMonitorConf.APPLYING, settings.get(QpsMonitorConf.STATE_KEY));
            Live applying = live();
            assertEquals(MONITORED, applying.files().get("nginx.conf"));

            Request replace = stop.send(this::replace);
            replace.queued();
            assertEquals(applying, live());

            stop.release();
            apply.result();
            assertEquals(QpsMonitorConf.APPLIED, settings.get(QpsMonitorConf.STATE_KEY));
            assertTrue(replace.result().isSuccess());
            assertEquals(NEW_MAIN, Files.readString(conf));
            assertEquals(NEW_SUB, Files.readString(sub));
            // 套用自己也會留一份備份與日誌；替換在它之後，而且只有 1 次
            assertEquals(List.of(MONITORED, NEW_MAIN), backups());
            assertEquals(List.of("system", "tester"), operators());
            assertEquals(List.of(MONITORED), reloads);
        }
    }

    @Test void replaceLockS4() throws Exception {
        try (Stop stop = new Stop()) {
            StatusEndpointApplier applier = statusEndpoint((cmd, timeoutMs) -> {
                if (!cmd.contains("reload")) {
                    return nginxOk(cmd);
                }
                reloaded();
                if (reloads.size() == 1) {
                    return new CommandRunner.Result(1, "simulated reload failure");
                }
                stop.here();
                return nginxOk(cmd);
            });
            Request apply = stop.send(() -> {
                applier.checkPending();
                return null;
            });
            stop.awaitReached();
            // 第一次重載失敗、主檔已還原，停在回復的那一次重載
            assertEquals(List.of(MONITORED, MAIN), reloads);
            assertEquals(QpsMonitorConf.APPLYING, settings.get(QpsMonitorConf.STATE_KEY));
            Live restoring = live();
            assertEquals(MAIN, restoring.files().get("nginx.conf"));

            Request replace = stop.send(this::replace);
            replace.queued();
            assertEquals(restoring, live());

            stop.release();
            apply.result();
            assertEquals(QpsMonitorConf.failed("reloadFailed"), settings.get(QpsMonitorConf.STATE_KEY));
            replacedOnce(replace.result(), "tester");
            assertEquals(List.of(MONITORED, MAIN), reloads);
        }
    }

    @Test void replaceLockS6() throws Exception {
        System.setProperty(ConfWriteLock.TIMEOUT_PROPERTY, "1");
        Live before = live();
        try (Stop stop = new Stop()) {
            Request reload = stoppedReload(stop);

            refused(BUSY.get(""), stop.send(this::replace).result());
            assertEquals(before, live());
            refused(BUSY.get(""), stop.send(this::apiReplace).result());
            assertEquals(before, live());

            stop.release();
            assertTrue(reload.result().isSuccess());
            assertEquals(before, live(), "放開鎖之後不補寫");
            replacedOnce(stop.send(this::apiReplace).result(), "token-admin");
        }
        translated(BUSY, "confStr.busyRetry");
    }

    @Test void replaceLockS7() throws Exception {
        Live before = live();
        try (Stop stop = new Stop()) {
            Request reload = stoppedReload(stop);

            Request replace = stop.send(this::replace);
            replace.queued();
            replace.thread.interrupt();
            refused(STOPPED.get(""), replace.result());
            assertTrue(replace.interrupted, "中斷旗標要保留");
            assertEquals(before, live());

            Request viaApi = stop.send(this::apiReplace);
            viaApi.queued();
            viaApi.thread.interrupt();
            refused("替换失败", viaApi.result());
            assertTrue(viaApi.interrupted, "中斷旗標要保留");
            assertEquals(before, live());

            stop.release();
            assertTrue(reload.result().isSuccess());
            assertEquals(before, live(), "放開鎖之後不補寫");
            replacedOnce(stop.send(this::replace).result(), "tester");
        }
        translated(STOPPED, "confStr.stoppedRetry");
    }

    @Test void replaceLockS8() throws Exception {
        Path other = Files.writeString(Files.createDirectory(nginx.resolve("other")).resolve("nginx.conf"), "other main");
        Path otherSub = Files.writeString(Files.createDirectory(other.resolveSibling("conf.d")).resolve("a.conf"), "other sub");
        String path = settings.get("nginxPath");
        String otherPath = other.toString().replace('\\', '/');
        Live before = live();
        assertEquals(4, before.files().size(), "新舊兩個路徑的主檔與子檔都要比對");
        for (boolean viaApi : new boolean[] { false, true }) {
            settings.set("nginxPath", path);
            try (Stop stop = new Stop()) {
                Request reload = stoppedReload(stop);
                Request replace = stop.send(viaApi ? this::apiReplace : this::replace);
                replace.queued();
                settings.set("nginxPath", otherPath);

                stop.release();
                assertTrue(reload.result().isSuccess());
                refused(viaApi ? "替换失败" : STOPPED.get(""), replace.result());
                assertEquals(before, live());
            }
        }

        try (Stop stop = new Stop()) {
            assertTrue(stop.send(this::replace).result().isSuccess());
        }
        assertEquals(NEW_MAIN, Files.readString(other));
        assertEquals(NEW_SUB, Files.readString(otherSub));
        assertEquals(MAIN, Files.readString(conf));
        assertEquals(List.of(NEW_MAIN), backups());
        assertEquals(List.of("tester"), operators());
    }

    @Test void replaceLockS9() throws Exception {
        List<String> written = new ArrayList<>();
        List<Boolean> lockHeld = new ArrayList<>();
        useListener((event, name) -> {
            if (event == Event.DONE) {
                written.add(name);
                lockHeld.add(ConfWriteLock.isHeldByCurrentThread());
            }
        });
        List<String> staged = new ArrayList<>();
        StatusEndpointApplier applier = statusEndpoint((cmd, timeoutMs) -> {
            if (cmd.contains(homeConfig.home + "temp-qps/nginx.conf")) {
                staged.add(Files.readString(stage.resolve("nginx.conf")));
                staged.add(Files.readString(stage.resolve("conf.d").resolve("a.conf")));
            }
            return nginxOk(cmd);
        });

        finished(start(applier::checkPending));

        assertEquals(QpsMonitorConf.APPLIED, settings.get(QpsMonitorConf.STATE_KEY));
        // 狀態端點自己換上正式主檔，不經 ConfService，所以這兩筆都是暫存區
        assertEquals(List.of("a.conf", ConfDirWriter.MAIN), written);
        assertEquals(List.of(MONITORED, SUB), staged);
        assertEquals(MONITORED, Files.readString(conf));
        assertEquals(SUB, Files.readString(sub));
        assertFalse(Files.exists(stage), "暫存區用完要刪掉");
        assertEquals(List.of(true, true), lockHeld, "寫暫存區時要持有共用鎖");
    }

    /** 等待中的重載會把同一個路徑正規化後寫回設定，那不算改路徑 */
    @Test void normalizedPathIsNotAChange() throws Exception {
        String path = settings.get("nginxPath");
        settings.set("nginxPath", path.replace("/nginx.conf", "//nginx.conf"));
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
            Request reload = stop.send(this::reload);
            reload.queued();
            Request replace = stop.send(this::replace);
            replace.queued();

            stop.release();
            assertTrue(reload.result().isSuccess());
            assertEquals(List.of(MAIN), reloads, "重載要先執行");
            assertEquals(path, settings.get("nginxPath"));
            replacedOnce(replace.result(), "tester");
        }
    }

    @Test void invalidTimeoutKeepsWaiting() throws Exception {
        assertEquals(30, ConfWriteLock.DEFAULT_TIMEOUT_SECONDS);
        int replaced = 0;
        for (String invalid : List.of("0", "-1", "abc")) {
            System.setProperty(ConfWriteLock.TIMEOUT_PROPERTY, invalid);
            try (Stop stop = new Stop()) {
                stoppedReload(stop);
                Request replace = stop.send(this::replace);
                replace.queued();
                assertEquals(replaced, backups().size(), invalid);

                stop.release();
                assertTrue(replace.result().isSuccess(), invalid);
                assertEquals(++replaced, backups().size(), invalid);
            }
        }
    }
}
