package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Properties;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.service.NginxTestService;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.NginxPathGuard;

import cn.hutool.core.util.ReflectUtil;

/** E-634：設定檔只收 .conf 結尾且不在校驗暫存目錄、執行檔須可執行且不在禁止目錄 */
class ConfControllerPathRulesTest {
    @TempDir Path tmp;
    String conf, reloadCmd;
    int checks;
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final MessageUtils messages = TestMessages.load();
    final ConfController controller = new ConfController() {
        @Override String execReload(String cmd) { reloadCmd = cmd; return ""; }
    };

    @BeforeEach void setup() throws Exception {
        NginxPathGuard.configure(null, List.of());
        conf = Files.writeString(tmp.resolve("nginx.conf"), "events {}").toString();
        controller.settingService = settings;
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        controller.nginxTestService = new NginxTestService() {
            @Override public NginxTestResult test(String exe, String dir, ConfPayload payload) {
                checks++;
                return new NginxTestResult(true, "c", "ok", false);
            }
        };
    }

    @AfterEach void resetPathGuard() { NginxPathGuard.resetDefaults(); }

    Map<?, ?> saveObj(String nginxPath, String nginxExe, String nginxDir) {
        return (Map<?, ?>) controller.saveCmd(nginxPath, nginxExe, nginxDir).getObj();
    }

    @Test void saveCmdRejectsNonConfFile() throws Exception {
        settings.set("nginxPath", conf);
        String secret = Files.writeString(tmp.resolve("secret.txt"), "S3CRET").toString();
        assertNull(saveObj(secret, null, null).get("nginxPath"));
        assertEquals(conf, settings.get("nginxPath"));
    }

    @Test void saveCmdAcceptsUpperCaseSuffix() throws Exception {
        String upper = Files.writeString(Files.createDirectory(tmp.resolve("upper")).resolve("Nginx.CONF"), "events {}")
                .toString().replace('\\', '/');
        assertEquals(upper, saveObj(upper, null, null).get("nginxPath"));
        assertEquals(upper, settings.get("nginxPath"));
    }

    @Test void saveCmdRejectsSuffixOnlyName() throws Exception {
        String suffixOnly = Files.createFile(tmp.resolve(".conf")).toString();
        assertNull(saveObj(suffixOnly, null, null).get("nginxPath"));
        assertNull(settings.get("nginxPath"));
    }

    @Test void reloadRejectsNonConfParam() throws Exception {
        String secret = Files.writeString(tmp.resolve("secret.txt"), "S3CRET").toString();
        JsonResult result = controller.reload(secret, "nginx", "");
        assertFalse(result.isSuccess());
        assertEquals(messages.get("confStr.nginxPathInvalid"), result.getMsg());
        assertNull(reloadCmd);
    }

    @Test void saveCmdRejectsConfInsideCheckTempDir() throws Exception {
        String inTemp = Files.writeString(Files.createDirectory(tmp.resolve("temp")).resolve("nginx.conf"), "x").toString();
        NginxPathGuard.configure(tmp.resolve("temp"), List.of());
        assertNull(saveObj(inTemp, null, null).get("nginxPath"));
        assertNull(settings.get("nginxPath"));
    }

    @Test void checkDetailRejectsExeInForbiddenDir() throws Exception {
        Path exe = Files.createFile(Files.createDirectory(tmp.resolve("cert")).resolve("nginx"));
        exe.toFile().setExecutable(true);
        NginxPathGuard.configure(null, List.of(tmp.resolve("cert")));
        JsonResult result = controller.checkDetail(null, exe.toString(), "", "{}");
        assertFalse(result.isSuccess());
        assertEquals(messages.get("confStr.nginxPathInvalid"), result.getMsg());
        assertEquals(0, checks);
    }

    @Test void invalidMessageExplainsNewRules() throws Exception {
        String[][] expected = {
            {"", "路径不能含特殊字符或空白，文件必须存在；配置文件必须以 .conf 结尾且不能位于校验临时目录；执行文件必须可执行且不能位于上传或临时目录；路径必须与生成配置页面保存的路径一致。"},
            {"_zh_TW", "路徑不可含特殊字元或空白，檔案必須存在；設定檔須以 .conf 結尾且不可位於校驗暫存目錄；執行檔須可執行且不可位於上傳或暫存目錄；路徑須與產生設定頁已儲存的路徑一致。"},
            {"_en_US", "Paths cannot contain special characters or whitespace and files must exist. The config file must end with .conf and must not be inside the check temp directory. The executable must be executable and must not be inside an upload or temp directory. Paths must match those saved on the configuration generation page."},
        };
        for (String[] e : expected) {
            Properties props = new Properties();
            try (InputStream in = getClass().getResourceAsStream("/messages" + e[0] + ".properties")) {
                assertNotNull(in);
                props.load(in);
            }
            assertEquals(e[1], props.getProperty("confStr.nginxPathInvalid"), "messages" + e[0]);
        }
    }
}
