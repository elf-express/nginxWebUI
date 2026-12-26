package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.function.BiFunction;
import java.util.function.BooleanSupplier;
import java.util.function.IntPredicate;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.util.ReflectUtil;
import com.cym.config.HomeConfig;
import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
import com.cym.service.CommandRunner;
import com.cym.service.ConfService;
import com.cym.service.DashboardStatusClient;
import com.cym.service.OperateLogService;
import com.cym.service.QpsMonitorConf;
import com.cym.service.StatusEndpointApplier;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.ConfDirWriter;
import com.cym.utils.ConfDirWriter.Event;
import com.cym.utils.ConfDirWriter.FileOps;
import com.cym.utils.ConfWriteLock;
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
    static final long WAIT_SECONDS = 5;

    @TempDir Path tmp;
    Path conf, sub, stage;
    final ConfController controller = new ConfController();
    final MessageUtils messages = TestMessages.load();
    final InMemorySqlHelper db = new InMemorySqlHelper();
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final OperateLogService logs = new OperateLogService();
    final HomeConfig homeConfig = new HomeConfig();
    /** 只固定產生的內容；寫檔走真的 ConfService */
    final ConfService confService = new ConfService() {
        @Override public synchronized ConfExt buildConf(Boolean decompose, Boolean check, boolean qpsMonitor) {
            ConfFile file = new ConfFile();
            file.setName("a.conf");
            file.setConf(SUB);
            ConfExt ext = new ConfExt();
            ext.setConf(qpsMonitor ? MONITORED : MAIN);
            ext.setFileList(new ArrayList<>(List.of(file)));
            return ext;
        }
    };

    @BeforeEach void setup() throws Exception {
        Path home = Files.createDirectory(tmp.resolve("home"));
        homeConfig.home = home.toString().replace('\\', '/') + "/";
        stage = home.resolve("temp-qps");
        Path nginx = Files.createDirectory(tmp.resolve("nginx"));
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
        controller.reloadExec = cmd -> "";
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

    // ---- 替換與重載互相等待 ----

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
}
