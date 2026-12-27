package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.function.Function;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.service.NginxTestService;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;

/** E-848：nginx -t 丟出沒有訊息的例外時，校驗與還原前校驗的回應不出現字面 null */
class NullMessageOutputTest {
    @TempDir Path tmp;
    /** 還原的底座；替換與校驗用它的 base，nginxExe 已設成非空 */
    final BakControllerRestoreLockTest restore = new BakControllerRestoreLockTest();
    ConfController controller;

    @BeforeEach void setup() throws Exception {
        restore.tmp = tmp;
        restore.setup();
        controller = restore.base.controller;
        ReflectUtil.setFieldValue(controller, "homeConfig", restore.base.homeConfig);
    }

    @AfterEach void tearDown() {
        restore.tearDown();
    }

    /** 三個入口執行 nginx -t 時都丟 failure；校驗服務用真的，只換掉執行 */
    void failWith(RuntimeException failure) {
        Function<String, String> exec = cmd -> {
            throw failure;
        };
        controller.checkBaseExec = exec;
        NginxTestService service = new NginxTestService();
        ReflectUtil.setFieldValue(service, "confService", restore.base.confService);
        ReflectUtil.setFieldValue(service, "homeConfig", restore.base.homeConfig);
        ReflectUtil.setFieldValue(service, "m", restore.base.messages);
        ReflectUtil.setFieldValue(service, "exec", exec);
        controller.nginxTestService = service;
        restore.controller.nginxTestService = service;
    }

    String checkHtml() {
        JsonResult<?> result = controller.check(null, null, null, controller.getReplaceJson());
        assertTrue(result.isSuccess(), result.getMsg());
        return (String) result.getObj();
    }

    String checkDetailHtml() {
        JsonResult<?> result = controller.checkDetail(null, null, null, controller.getReplaceJson());
        assertTrue(result.isSuccess(), result.getMsg());
        Map<?, ?> detail = (Map<?, ?>) result.getObj();
        assertEquals(false, detail.get("passed"));
        return (String) detail.get("html");
    }

    void failedWithoutNull(String html) {
        assertTrue(html.contains(restore.text("confStr.verifyFail")), html);
        assertFalse(html.contains("null"), html);
    }

    @Test void checkBaseWithoutMessageHasNoNull() {
        failWith(new RuntimeException());

        JsonResult<?> result = controller.checkBase();

        assertFalse(result.isSuccess());
        failedWithoutNull(result.getMsg());
    }

    @Test void checkAndCheckDetailWithoutMessageHaveNoNull() {
        failWith(new RuntimeException());

        failedWithoutNull(checkDetailHtml());
        failedWithoutNull(checkHtml());
    }

    @Test void messageIsStillShown() {
        failWith(new RuntimeException("boom"));

        String checkBase = controller.checkBase().getMsg();
        assertTrue(checkBase.contains("boom"), checkBase);
        String detail = checkDetailHtml();
        assertTrue(detail.contains("boom"), detail);
        String check = checkHtml();
        assertTrue(check.contains("boom"), check);
    }

    @Test void restoreCheckWithoutMessageHasNoNull() throws Exception {
        failWith(new RuntimeException());
        Files.writeString(restore.base.conf, "A");
        var before = restore.live();

        JsonResult<?> result = restore.restore();

        assertFalse(result.isSuccess());
        assertTrue(result.getMsg().startsWith(restore.text("bakStr.restoreCheckFail")), result.getMsg());
        assertFalse(result.getMsg().contains("null"), result.getMsg());
        assertEquals("A", Files.readString(restore.base.conf));
        assertEquals(before, restore.live(), "備份與操作日誌不變");
    }
}
