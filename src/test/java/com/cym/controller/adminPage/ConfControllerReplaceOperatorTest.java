package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import com.cym.ext.ConfExt;
import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.ConfService;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

/** E-635：替換的操作人以驗證過的帳號為準，請求自己填的名字只在沒有驗證身分時才採用。 */
class ConfControllerReplaceOperatorTest {
    @TempDir Path tmp;
    final ConfController controller = new ConfController();
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final MessageUtils messages = TestMessages.load();
    final List<String> recorded = new ArrayList<>();
    int calls;

    static Admin admin(String name) {
        Admin admin = new Admin();
        admin.setName(name);
        return admin;
    }

    @BeforeEach void setup() throws Exception {
        Path conf = Files.writeString(tmp.resolve("nginx.conf"), "original");
        Files.createDirectory(tmp.resolve("conf.d"));
        settings.set("nginxPath", conf.toString());
        controller.settingService = settings;
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        controller.confService = new ConfService() {
            @Override public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
                ConfExt ext = new ConfExt();
                ext.setFileList(List.of());
                return ext;
            }

            @Override public void replace(String nginxPath, String nginxContent, List<String> subContent, List<String> subName, Boolean isReplace, String adminName) {
                calls++;
                recorded.add(adminName);
            }
        };
        ReflectUtil.setFieldValue(controller, "adminService", new AdminService() {
            @Override public Admin getByToken(String token) {
                return "good-token".equals(token) ? admin("token-admin") : null;
            }

            @Override public Admin getByCreditKey(String creditKey) {
                return "good-key".equals(creditKey) ? admin("credit-admin") : null;
            }
        });
    }

    @AfterEach void tearDown() {
        ContextHolder.currentRemove();
    }

    String json() {
        JSONObject json = new JSONObject();
        json.set("nginxContent", Base64.encode("updated"));
        json.set("subName", new String[0]);
        json.set("subContent", List.of());
        return json.toString();
    }

    void request(FakeContext ctx) {
        ContextHolder.currentSet(ctx);
    }

    void assertOperator(JsonResult result, String expected) {
        assertTrue(result.isSuccess(), result.getMsg());
        assertEquals(1, calls);
        assertEquals(List.of(expected), recorded);
    }

    @Test void sessionWinsOverSpoofedAdminName() {
        request(new FakeContext("/adminPage/conf/replace").session("admin", admin("root")));
        assertOperator(controller.replace(json(), "spoofed"), "root");
    }

    @Test void tokenWinsOverSpoofedAdminName() {
        request(new FakeContext("/adminPage/conf/replace").header("token", "good-token"));
        assertOperator(controller.replace(json(), "spoofed"), "token-admin");
    }

    @Test void tokenCallWithoutAdminName() {
        request(new FakeContext("/adminPage/conf/replace").header("token", "good-token"));
        assertOperator(controller.replace(json(), null), "token-admin");
    }

    @Test void creditRequestUsesAdminName() {
        request(new FakeContext("/adminPage/conf/replace").param("creditKey", "good-key"));
        assertOperator(controller.replace(json(), "alice"), "alice");
    }

    @Test void creditRequestWithoutAdminNameUsesCreditAccount() {
        request(new FakeContext("/adminPage/conf/replace").param("creditKey", "good-key"));
        assertOperator(controller.replace(json(), null), "credit-admin");
    }

    @Test void noOperatorWritesNothing() {
        request(new FakeContext("/adminPage/conf/replace"));
        JsonResult result = controller.replace(json(), null);
        assertFalse(result.isSuccess());
        assertNotNull(messages.get("confStr.error3"));
        assertEquals(messages.get("confStr.error3"), result.getMsg());
        assertEquals(0, calls);
    }

    @Test void noContextKeepsCallerName() {
        assertOperator(controller.replace(json(), "tester"), "tester");
    }
}
