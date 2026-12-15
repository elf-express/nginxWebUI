package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;
import com.cym.ext.ConfExt;
import com.cym.service.ConfService;
import com.cym.service.OperateLogService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

class ConfControllerReplaceGuardTest {
    @TempDir Path tmp;
    Path conf, keep;
    final ConfController controller = new ConfController();
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final MessageUtils messages = TestMessages.load();

    @BeforeEach void setup() throws Exception {
        conf = Files.writeString(tmp.resolve("nginx.conf"), "original");
        keep = Files.writeString(Files.createDirectory(tmp.resolve("conf.d")).resolve("keep.conf"), "keep");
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
        };
        ReflectUtil.setFieldValue(controller.confService, "sqlHelper", new InMemorySqlHelper());
        ReflectUtil.setFieldValue(controller.confService, "operateLogService", new OperateLogService() {
            @Override public void addLog(String before, String after, String admin) {}
        });
    }

    JsonResult replace(String path, String... names) {
        JSONObject json = new JSONObject();
        if (path != null) json.set("nginxPath", path);
        json.set("nginxContent", Base64.encode("updated"));
        json.set("subName", names);
        json.set("subContent", Arrays.stream(names).map(name -> Base64.encode("child")).toList());
        return controller.replace(json.toString(), "tester");
    }

    void rejected(JsonResult result, String key) throws Exception {
        assertFalse(result.isSuccess());
        assertNull(result.getObj());
        assertNotNull(messages.get(key));
        assertEquals(messages.get(key), result.getMsg());
        assertEquals("original", Files.readString(conf));
        assertEquals("keep", Files.readString(keep));
    }

    @Test void replaceSamePathOrAbsentWorks() throws Exception {
        for (String path : Arrays.asList(null, conf.toString(), conf.toString().replace('/', '\\'))) {
            assertTrue(replace(path).isSuccess());
            assertEquals("updated", Files.readString(conf));
        }
    }

    @Test void replaceGoodSubNamesWritten() throws Exception {
        String[] names = {"www.a.com.conf", "upstreams.backend.conf", "crowdsec_http.conf", "a b.conf"};
        assertTrue(replace(null, names).isSuccess());
        for (String name : names) {
            assertEquals("child", Files.readString(keep.resolveSibling(name.replace(' ', '_'))));
        }
    }

    @Test void replaceWithEmptySettingWritesNothing() throws Exception {
        List<Path> before = fixtureFiles();
        for (String path : Arrays.asList("", null)) {
            settings.set("nginxPath", path);
            rejected(replace(null), "confStr.nginxPathInvalid");
            assertEquals(before, fixtureFiles());
        }
    }

    List<Path> fixtureFiles() throws java.io.IOException {
        try (var paths = Files.walk(tmp)) {
            return paths.sorted().toList();
        }
    }

    @Test void replaceDirectoryStillError2() throws Exception {
        settings.set("nginxPath", tmp.toString());
        rejected(replace(null), "confStr.error2");
    }

    @Test void loadSavedOriginal() {
        assertEquals("original", ((ConfExt) controller.loadOrg(conf.toString()).getObj()).getConf());
        assertEquals(messages.get("confStr.notExist"), controller.loadOrg("").getMsg());
    }

    @Test void replaceOtherPathRejected() throws Exception {
        Path other = Files.writeString(tmp.resolve("other.conf"), "other");
        rejected(replace(other.toString()), "confStr.nginxPathInvalid");
        assertEquals("other", Files.readString(other));
        JsonResult response = controller.loadOrg(other.toString());
        rejected(response, "confStr.nginxPathInvalid");
        assertFalse(JSONUtil.toJsonStr(response).contains(Files.readString(other)));
    }

    @Test void replaceWithoutMainContentStopsBeforeWriting() throws Exception {
        controller.confService = new ConfService() {
            @Override public void replace(String path, String main, List<String> contents, List<String> names,
                    Boolean replacing, String admin) {
                fail("replace attempted to write a submission with no main configuration");
            }
        };
        for (String json : List.of("{}", "{\"subName\":[],\"subContent\":[]}")) {
            rejected(controller.replace(json, "tester"), "confStr.subNameInvalid");
        }
    }

    @Test void replaceAcceptsExplicitEmptyMainContent() throws Exception {
        assertTrue(controller.replace("{\"nginxContent\":\"\"}", "tester").isSuccess());
        assertEquals("", Files.readString(conf));
    }

    @Test void malformedSubmissionDoesNotReplaceFiles() throws Exception {
        rejected(controller.replace("{", "tester"), "confStr.subNameInvalid");
        rejected(controller.replace("{\"subName\":[],\"subContent\":[\"\"]}", "tester"), "confStr.subNameInvalid");
    }

    @Test void replaceBadSubNameRejected() throws Exception {
        for (String name : List.of("../x.conf", "a/../../x.conf", tmp.resolve("x.conf").toString(),
                "a\\..\\..\\x.conf", "a\\x.conf", "..", "")) {
            rejected(replace(null, name), "confStr.subNameInvalid");
            assertFalse(Files.exists(tmp.resolve("x.conf")));
        }
    }

    @Test void subNameErrorIsLocalized() {
        for (String lang : List.of("", "zh_TW", "en_US")) {
            settings.set("lang", lang);
            String value = messages.get("confStr.subNameInvalid");
            assertNotNull(value);
            assertFalse(value.isBlank());
            if (lang.equals("en_US")) assertTrue(value.chars().allMatch(c -> c < 128));
        }
    }

    @Test void replaceSettingWithDollarRejected() throws Exception {
        Path other = Files.writeString(tmp.resolve("c$.conf"), "other");
        settings.set("nginxPath", other.toString());
        rejected(replace(null), "confStr.nginxPathInvalid");
        assertEquals("other", Files.readString(other));
    }
}
