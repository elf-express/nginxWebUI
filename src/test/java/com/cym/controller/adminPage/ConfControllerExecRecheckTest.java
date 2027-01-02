package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;
import com.cym.config.HomeConfig;
import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
import com.cym.service.ConfService;
import com.cym.service.HaAppliedConf;
import com.cym.service.HaAutoSyncService;
import com.cym.service.NginxTestLockTest;
import com.cym.service.NginxTestService;
import com.cym.service.SettingService;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

class ConfControllerExecRecheckTest {
    static final String BAD_EXE = "nginx$(id)";
    @TempDir Path tmp;
    final Map<String, String> values = new HashMap<>();
    final List<String> writes = new ArrayList<>();
    final List<String> commands = new ArrayList<>();
    final ConfController controller = new ConfController();
    final MessageUtils messages = TestMessages.load();
    String conf;
    List<ConfFile> generatedFiles = List.of();

    @BeforeEach void setUp() throws Exception {
        com.cym.utils.NginxPathGuard.configure(null, java.util.List.of());
        conf = Files.createFile(tmp.resolve("nginx.conf")).toString().replace('\\', '/');
        values.putAll(Map.of("nginxExe", "nginx", "nginxPath", conf, "nginxDir", ""));
        controller.settingService = new SettingService() {
            @Override public String get(String key) { return values.get(key); }
            @Override public void set(String key, String value) {
                writes.add(key);
                values.put(key, value);
            }
        };
        messages.setSettingService(controller.settingService);
        ReflectUtil.setFieldValue(controller, "m", messages);
        controller.cmdExec = cmd -> { commands.add(cmd); return ""; };
        controller.reloadExec = controller.cmdExec;
        controller.haAutoSyncService = new HaAutoSyncService() {
            @Override public void trigger() {
            }
        };
        controller.haAppliedConf = new HaAppliedConf() {
            @Override public Map<String, String> beforeReload() {
                return null;
            }
        };
    }

    @org.junit.jupiter.api.AfterEach void resetPathGuard() { com.cym.utils.NginxPathGuard.resetDefaults(); }

    void assertUnavailable(String cmd) {
        JsonResult result = controller.runCmd(cmd, null);
        assertTrue(result.isSuccess());
        assertEquals(messages.get("confStr.notAvailableCmd"), result.getObj());
        assertTrue(commands.isEmpty());
    }

    void assertReloadRejected(String path, String exe, String dir) {
        Map<String, String> before = new HashMap<>(values);
        JsonResult result = controller.reload(path, exe, dir);
        assertFalse(result.isSuccess());
        assertEquals(messages.get("confStr.nginxPathInvalid"), result.getMsg());
        assertTrue(commands.isEmpty());
        assertTrue(writes.isEmpty());
        assertEquals(before, values);
    }

    @Test void runCmdBadSettingNotExecuted() {
        values.put("nginxExe", BAD_EXE);
        assertUnavailable("startNormal");
        assertUnavailable("stopNormal");
    }

    @Test void runCmdBadPathNotExecuted() {
        values.put("nginxPath", tmp.resolve("none.conf").toString());
        assertUnavailable("startNormal");
        controller.runCmd("stopNormal", null);
        assertEquals(List.of("nginx -s stop"), commands);
    }

    @Test void runCmdBadDirNotExecuted() throws Exception {
        values.put("nginxDir", Files.createDirectory(tmp.resolve("a$b")).toString());
        assertUnavailable("startNormal");
        assertUnavailable("stopNormal");
    }

    @Test void runCmdNullDirAccepted() {
        values.remove("nginxDir");
        controller.runCmd("startNormal", null);
        assertEquals(List.of("nginx -c " + conf), commands);
    }

    @Test void runCmdEmptySettingNotExecuted() {
        values.put("nginxExe", "");
        assertUnavailable("startNormal");
        assertUnavailable("stopNormal");
        values.put("nginxExe", "nginx");
        values.put("nginxPath", "");
        assertUnavailable("startNormal");
        controller.runCmd("stopNormal", null);
        assertEquals(List.of("nginx -s stop"), commands);
    }

    @Test void runCmdGoodSettingSameString() {
        controller.runCmd("startNormal", null);
        controller.runCmd("stopNormal", null);
        String dir = tmp.toString().replace('\\', '/');
        values.put("nginxDir", dir);
        controller.runCmd("startNormal", null);
        controller.runCmd("stopNormal", null);
        assertEquals(List.of("nginx -c " + conf, "nginx -s stop",
                "nginx -c " + conf + " -p " + dir, "nginx -s stop -p " + dir), commands);
    }

    @Test void runCmdFixedCommandsUnchanged() {
        values.put("nginxExe", BAD_EXE);
        controller.runCmd("pkill nginx", null);
        controller.runCmd("systemctl start nginx", null);
        assertEquals(List.of("pkill nginx", "systemctl start nginx"), commands);
    }

    @Test void buildRealCmdMatchesBackslashForm() throws Exception {
        Path exePath = Files.createFile(Files.createDirectory(tmp.resolve("sbin")).resolve("nginx"));
        exePath.toFile().setExecutable(true);
        String exe = exePath.toString().replace('\\', '/');
        String legacy = exe.replace('/', '\\');
        values.put("nginxExe", legacy);
        controller.runCmd(legacy + " -s stop", null);
        values.put("nginxExe", "nginx");
        controller.runCmd("NGINX -C " + conf, null);
        assertEquals(List.of(exe + " -s stop", "nginx -c " + conf), commands);
    }

    @Test void reloadRejectsStoredWrongTypeOrSuffixOnlyName() throws Exception {
        values.put("nginxPath", tmp.toString());
        assertReloadRejected(null, null, null);
        values.put("nginxPath", conf);
        values.put("nginxExe", Files.createFile(tmp.resolve("other-nginx")).toString());
        assertReloadRejected(null, null, null);
    }

    @Test void reloadBadSettingRejected() {
        values.put("nginxExe", BAD_EXE);
        assertReloadRejected(null, null, null);
    }

    @Test void reloadRejectsUnsafeValueBeforeNormalization() {
        values.put("nginxExe", "ng inx");
        assertReloadRejected(null, null, null);
    }

    @Test void reloadInvalidSettingHidesValue() {
        values.put("nginxExe", BAD_EXE);
        assertFalse(JSONUtil.toJsonStr(controller.reload(null, null, null)).contains("$(id)"));
    }

    @Test void reloadEmptySettingRejected() {
        values.put("nginxExe", "");
        assertReloadRejected(null, null, null);
        values.put("nginxExe", "nginx");
        values.put("nginxPath", "");
        assertReloadRejected(null, null, null);
    }

    @Test void reloadBadPathRejected() {
        values.put("nginxPath", tmp.resolve("none.conf").toString());
        assertReloadRejected(null, null, null);
    }

    @Test void reloadBadDirRejected() throws Exception {
        values.put("nginxDir", Files.createDirectory(tmp.resolve("a$b")).toString());
        assertReloadRejected(null, null, null);
    }

    @Test void reloadNullDirAccepted() {
        values.remove("nginxDir");
        assertTrue(controller.reload(null, null, null).isSuccess());
        assertEquals(List.of("nginx -s reload -c " + conf), commands);
    }

    @Test void reloadPartialNullChecksSettingValues() throws Exception {
        values.put("nginxPath", tmp.resolve("none.conf").toString());
        assertReloadRejected(null, "nginx", "");
        values.put("nginxDir", Files.createDirectory(tmp.resolve("a$b")).toString());
        assertReloadRejected(conf, "nginx", null);
        values.put("nginxExe", BAD_EXE);
        assertReloadRejected(conf, null, "");
    }

    @Test void reloadGoodSettingSameString() {
        values.put("nginxPath", conf.replace('/', '\\'));
        assertTrue(controller.reload(null, null, null).isSuccess());
        assertEquals(List.of("nginx -s reload -c " + conf), commands);
        assertEquals(conf, values.get("nginxPath"));
        assertEquals(List.of("nginxPath", "nginxExe", "nginxDir"), writes);
    }

    String prepareCheckBase() {
        controller.confService = new ConfService() {
            @Override public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
                ConfExt ext = new ConfExt();
                ext.setConf("events {}");
                ext.setFileList(generatedFiles);
                return ext;
            }
        };
        HomeConfig homeConfig = new HomeConfig();
        homeConfig.home = tmp.toString().replace('\\', '/') + "/";
        ReflectUtil.setFieldValue(controller, "homeConfig", homeConfig);
        return homeConfig.home + "temp/nginx.conf";
    }

    String recordCheckBase() {
        controller.checkBaseExec = cmd -> { commands.add(cmd); return "test is successful"; };
        return prepareCheckBase();
    }

    void assertCheckBaseRejected() throws Exception {
        recordCheckBase();
        Path previous = Files.writeString(Files.createDirectory(tmp.resolve("temp")).resolve("nginx.conf"), "previous");
        JsonResult result = controller.checkBase();
        assertFalse(result.isSuccess());
        assertEquals(messages.get("confStr.nginxPathInvalid"), result.getMsg());
        assertTrue(commands.isEmpty());
        assertEquals("previous", Files.readString(previous));
    }

    @Test void checkBaseBadSettingNotExecuted() throws Exception {
        values.put("nginxExe", BAD_EXE);
        assertCheckBaseRejected();
    }

    @Test void checkBaseRechecksAfterTempIsRebuilt() throws Exception {
        recordCheckBase();
        Path exe = Files.createFile(Files.createDirectory(tmp.resolve("temp")).resolve("nginx"));
        exe.toFile().setExecutable(true);
        values.put("nginxExe", exe.toString());
        JsonResult result = controller.checkBase();
        assertFalse(result.isSuccess());
        assertEquals(messages.get("confStr.nginxPathInvalid"), result.getMsg());
        assertFalse(Files.exists(exe));
        assertTrue(commands.isEmpty());
    }

    @Test void checkBaseRejectsInvalidGeneratedChild() throws Exception {
        recordCheckBase();
        ConfFile child = new ConfFile();
        child.setName("nested/file.conf");
        child.setConf("content");
        generatedFiles = List.of(child);
        Path previous = Files.writeString(Files.createDirectory(tmp.resolve("temp")).resolve("nginx.conf"), "previous");
        JsonResult result = controller.checkBase();
        assertFalse(result.isSuccess());
        assertEquals(messages.get("confStr.subNameInvalid"), result.getMsg());
        assertNull(result.getObj());
        assertEquals("previous", Files.readString(previous));
        assertTrue(commands.isEmpty());
    }

    @Test void checkBaseInvalidHidesValue() {
        values.put("nginxExe", BAD_EXE);
        recordCheckBase();
        assertFalse(JSONUtil.toJsonStr(controller.checkBase()).contains("$(id)"));
        assertTrue(commands.isEmpty());
    }

    @Test void checkBaseEmptyExeVerifyFail() {
        values.put("nginxExe", "");
        String tempConf = recordCheckBase();
        JsonResult result = controller.checkBase();
        assertFalse(result.isSuccess());
        assertEquals("<span class='blue'> -t -c " + tempConf + "</span><br>"
                + messages.get("confStr.verifyFail") + "<br>", result.getMsg());
        assertTrue(commands.isEmpty());
    }

    @Test void checkBaseWithoutExeRowShowsNoNull() {
        values.put("nginxExe", "");
        recordCheckBase();
        String withEmpty = controller.checkBase().getMsg();
        values.remove("nginxExe");

        JsonResult result = controller.checkBase();

        assertFalse(result.isSuccess());
        assertFalse(result.getMsg().contains("null"), result.getMsg());
        assertTrue(result.getMsg().contains(messages.get("confStr.verifyFail")), result.getMsg());
        assertEquals(withEmpty, result.getMsg());
        assertTrue(commands.isEmpty());
    }

    @Test void checkDetailWithoutExeRowShowsNoNull() {
        values.remove("nginxExe");
        prepareCheckBase();
        NginxTestService service = new NginxTestService();
        ReflectUtil.setFieldValue(service, "confService", controller.confService);
        ReflectUtil.setFieldValue(service, "homeConfig", ReflectUtil.getFieldValue(controller, "homeConfig"));
        controller.nginxTestService = service;

        JsonResult result = controller.checkDetail(null, null, null,
                "{\"nginxContent\":\"\",\"subContent\":[],\"subName\":[]}");

        assertTrue(result.isSuccess(), result.getMsg());
        Map<?, ?> detail = (Map<?, ?>) result.getObj();
        assertFalse(((String) detail.get("html")).contains("null"), detail.get("html").toString());
        assertEquals(false, detail.get("passed"));
    }

    @Test void checkBaseBadDirNotExecuted() throws Exception {
        values.put("nginxDir", Files.createDirectory(tmp.resolve("a$b")).toString());
        assertCheckBaseRejected();
    }

    @Test void checkBaseEmptyExeHidesBadDir() throws Exception {
        values.put("nginxExe", "");
        values.put("nginxDir", Files.createDirectory(tmp.resolve("a$b")).toString());
        assertCheckBaseRejected();
    }

    @Test void checkBaseNullDirAccepted() {
        values.remove("nginxDir");
        String tempConf = recordCheckBase();
        assertTrue(controller.checkBase().isSuccess());
        assertEquals(List.of("nginx -t -c " + tempConf), commands);
    }

    @Test void checkBaseGoodSameString() throws Exception {
        String prefix = Files.createDirectory(tmp.resolve("prefix")).toString().replace('\\', '/');
        values.put("nginxDir", prefix);
        String tempConf = recordCheckBase();
        assertTrue(controller.checkBase().isSuccess());
        assertEquals(List.of("nginx -t -c " + tempConf + " -p " + prefix), commands);
    }

    @Test @EnabledOnOs(OS.LINUX)
    void checkBaseExecReadsTimeoutAtCallTime() throws Exception {
        values.put("nginxExe", NginxTestLockTest.fakeNginx(tmp, 5));
        prepareCheckBase();
        controller.checkTimeoutSeconds = 1;
        JsonResult result = assertTimeout(Duration.ofSeconds(4), () -> controller.checkBase());
        assertFalse(result.isSuccess());
        assertTrue(result.getMsg().contains(messages.get("confStr.verifyTimeout")), result.getMsg());
    }
}
