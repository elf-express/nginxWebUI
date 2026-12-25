package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.util.ReflectUtil;
import com.cym.config.HomeConfig;
import com.cym.model.Http;
import com.cym.service.HttpService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

/** E-635：http/detail 與 http/addGiudeOver 缺參數或資料不存在時回明確錯誤。 */
class HttpControllerMissingValueTest {
    @TempDir Path tmp;
    final HttpController controller = new HttpController();
    final MessageUtils m = TestMessages.load();
    final InMemorySqlHelper sql = new InMemorySqlHelper();

    @BeforeEach void setUp() {
        SettingService settings = new SettingService();
        ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
        ReflectUtil.setFieldValue(m, "settingService", settings);
        controller.m = m;
        controller.httpService = new HttpService();
        ReflectUtil.setFieldValue(controller.httpService, "sqlHelper", sql);
        ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
        HomeConfig home = new HomeConfig();
        home.home = tmp.toString() + "/";
        ReflectUtil.setFieldValue(controller, "homeConfig", home);
    }

    void paramNotExist(JsonResult result) {
        assertFalse(result.isSuccess());
        assertNotNull(m.get("httpStr.paramNotExist"));
        assertEquals(m.get("httpStr.paramNotExist"), result.getMsg());
    }

    @Test void detailUnknownIdRejected() {
        paramNotExist(controller.detail("nope"));
    }

    @Test void detailEmptyIdRejected() {
        paramNotExist(controller.detail(""));
        paramNotExist(controller.detail(null));
    }

    @Test void detailKnownIdReturnsRow() {
        Http http = new Http();
        http.setName("gzip");
        sql.insert(http);
        JsonResult result = controller.detail(http.getId());
        assertTrue(result.isSuccess());
        assertSame(http, result.getObj());
    }

    @Test void guideWithoutJsonRejected() {
        for (String json : new String[] { null, "" }) {
            JsonResult result = controller.addGiudeOver(json, null, null, null);
            assertFalse(result.isSuccess());
            assertNotNull(m.get("commonStr.IncompleteEntry"));
            assertEquals(m.get("commonStr.IncompleteEntry"), result.getMsg());
        }
        assertEquals(0, sql.findAll(Http.class).size());
    }

    @Test void guideWithoutFlagsAddsNothing() {
        JsonResult result = controller.addGiudeOver("[]", null, null, null);
        assertTrue(result.isSuccess());
        assertEquals(0, sql.findAll(Http.class).size());
    }

    @Test void guideFlagsStillWork() {
        JsonResult result = controller.addGiudeOver("[]", true, false, true);
        assertTrue(result.isSuccess());
        List<Http> rows = sql.findAll(Http.class);
        Set<String> names = rows.stream().map(Http::getName).collect(Collectors.toSet());
        assertEquals(4, rows.size());
        assertEquals(Set.of("include", "default_type", "access_log", "error_log"), names);
    }
}
