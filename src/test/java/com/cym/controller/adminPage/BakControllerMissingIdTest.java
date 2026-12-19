package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import cn.hutool.core.util.ReflectUtil;
import com.cym.model.Bak;
import com.cym.service.BakService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

/** E-635：bak/getCompare、bak/content 對空的或查不到的 id 回明確錯誤，不再回空白或例外。 */
class BakControllerMissingIdTest {
    final BakController controller = new BakController();
    final InMemorySqlHelper db = new InMemorySqlHelper();
    final MessageUtils messages = TestMessages.load();
    final Bak bak = new Bak();
    Bak pre;
    int preCalls;

    @BeforeEach void setup() {
        controller.bakService = new BakService() {
            @Override public Bak getPre(String id) {
                preCalls++;
                return pre;
            }
        };
        ReflectUtil.setFieldValue(controller, "sqlHelper", db);
        ReflectUtil.setFieldValue(messages, "settingService", new ConfControllerPathGuardTest.Settings());
        ReflectUtil.setFieldValue(controller, "m", messages);
        bak.setContent("current");
        db.insert(bak);
    }

    void missing(JsonResult result) {
        assertFalse(result.isSuccess());
        assertNotNull(messages.get("bakStr.fileNotExist"));
        assertEquals(messages.get("bakStr.fileNotExist"), result.getMsg());
    }

    @Test void getCompareEmptyOrUnknownId() {
        for (String id : new String[] { "nope", "", null }) {
            missing(controller.getCompare(id));
        }
        assertEquals(0, preCalls);
    }

    @Test void contentEmptyOrUnknownId() {
        for (String id : new String[] { "nope", "", null }) {
            missing(controller.content(id));
        }
        assertEquals(0, preCalls);
    }

    @Test void getCompareOldestSaysNoPrevious() {
        pre = null;
        JsonResult result = controller.getCompare(bak.getId());
        assertFalse(result.isSuccess());
        assertNotNull(messages.get("bakStr.noPrevious"));
        assertEquals(messages.get("bakStr.noPrevious"), result.getMsg());
        assertNotEquals(messages.get("bakStr.fileNotExist"), result.getMsg());
    }

    @SuppressWarnings("unchecked")
    @Test void getCompareReturnsBoth() {
        pre = new Bak();
        pre.setContent("older");
        JsonResult result = controller.getCompare(bak.getId());
        assertTrue(result.isSuccess());
        Map<String, Object> map = (Map<String, Object>) result.getObj();
        assertSame(bak, map.get("bak"));
        assertSame(pre, map.get("pre"));
    }

    @Test void contentReturnsBackup() {
        JsonResult result = controller.content(bak.getId());
        assertTrue(result.isSuccess());
        assertSame(bak, result.getObj());
    }
}
