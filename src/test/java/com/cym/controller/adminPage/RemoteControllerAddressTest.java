package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.*;
import org.noear.solon.core.handle.ContextHolder;
import com.cym.config.VersionConfig;
import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.*;
import com.cym.testsupport.*;
import com.cym.utils.*;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class RemoteControllerAddressTest {
    final InMemorySqlHelper db = new InMemorySqlHelper();
    final FakeContext ctx = new FakeContext("/adminPage/remote");
    final MessageUtils messages = TestMessages.load();
    int posts;
    String posted;
    Remote credited;
    final RemoteController controller = new RemoteController() {
        @Override String postToRemote(String url, Map<String, Object> form, int timeoutMs) {
            posts++;
            posted = url;
            return "{\"success\":true,\"obj\":{\"auth\":false}}";
        }
    };

    @BeforeEach void setup() {
        RemoteService service = new RemoteService() {
            @Override public void getCreditKey(Remote remote, String code, String auth) {
                credited = remote;
                remote.setCreditKey("k");
            }
        };
        ReflectUtil.setFieldValue(service, "sqlHelper", db);
        ReflectUtil.setFieldValue(service, "adminService", new AdminService() {
            @Override public List<String> getGroupIds(String adminId) { return List.of("own"); }
        });
        SettingService settings = new SettingService();
        ReflectUtil.setFieldValue(settings, "sqlHelper", db);
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "remoteService", service);
        ReflectUtil.setFieldValue(controller, "sqlHelper", db);
        ReflectUtil.setFieldValue(controller, "m", messages);
        ReflectUtil.setFieldValue(controller, "versionConfig", new VersionConfig());
        Admin admin = new Admin();
        admin.setType(0);
        ctx.session("admin", admin);
        ctx.session("localType", "local");
        ContextHolder.currentSet(ctx);
    }
    @AfterEach void cleanup() { ContextHolder.currentRemove(); }

    Remote node(String host) {
        Remote remote = new Remote();
        remote.setProtocol("http");
        remote.setName("user");
        remote.setPass("test");
        remote.setIp(host);
        remote.setPort(8080);
        return remote;
    }
    void error(JsonResult<?> result, String key) {
        assertFalse(result.isSuccess());
        assertNotNull(messages.get("remoteStr." + key));
        assertEquals(messages.get("remoteStr." + key), result.getMsg());
    }

    @Test void htmlIpRejected() {
        Remote n = node("<img src=x onerror=alert(1)>");
        error(controller.addOver(n, "", ""), "ipInvalid");
        error(controller.getAuth(n, ""), "ipInvalid");
        assertTrue(db.findAll(Remote.class).isEmpty());
        assertNull(credited);
        assertNull(posted);
    }
    @Test void ipIsTrimmed() {
        assertTrue(controller.addOver(node(" 127.0.0.1 "), "", "").isSuccess());
        assertEquals("127.0.0.1", db.findAll(Remote.class).get(0).getIp());
    }
    @Test void emptyIpIsNotFill() {
        for (String host : new String[]{null, "", "  "}) error(controller.addOver(node(host), "", ""), "notFill");
    }
    @Test void portInvalidNotNotFill() {
        for (String port : new String[]{"0", "abc"}) {
            ctx.param("port", port);
            error(controller.getAuth(node("localhost"), ""), "portInvalid");
            error(controller.addOver(node("localhost"), "", ""), "portInvalid");
        }
    }
    @Test void missingPortIsNotFill() {
        Remote n = node("localhost");
        n.setPort(null);
        error(controller.addOver(n, "", ""), "notFill");
        ctx.param("port", "");
        error(controller.addOver(node("localhost"), "", ""), "notFill");
    }
    @Test void noPortParamFallsBackToRemotePort() {
        assertTrue(controller.addOver(node("10.0.0.9"), "", "").isSuccess());
    }
    @Test void bareIpv6Normalized() {
        assertTrue(controller.addOver(node("::1"), "", "").isSuccess());
        assertEquals("[::1]", credited.getIp());
        assertEquals("[::1]", db.findAll(Remote.class).get(0).getIp());
        assertTrue(controller.getAuth(node("::1"), "").isSuccess());
        assertEquals("http://[::1]:8080/adminPage/login/getAuth", posted);
    }
    @Test void sameIpAfterNormalize() {
        db.insertOrUpdate(node("[::1]"));
        error(controller.addOver(node("::1"), "", ""), "sameIp");
    }
    @Test void editToInvalidKeepsRow() {
        Remote original = node("localhost");
        db.insertOrUpdate(original);
        Remote edit = node("bad host");
        edit.setId(original.getId());
        error(controller.addOver(edit, "", ""), "ipInvalid");
        assertEquals("localhost", db.findById(original.getId(), Remote.class).getIp());
    }
    @Test void existingInvalidRowsStayListed() {
        Remote html = node("<b>x</b>");
        Remote zero = node("127.0.0.1");
        zero.setPort(0);
        db.insertOrUpdate(html);
        db.insertOrUpdate(zero);
        var rows = JSONUtil.parseArray(controller.allTable(ctx).get("data"));
        var byId = rows.toList(cn.hutool.json.JSONObject.class);
        assertTrue(byId.stream().anyMatch(r -> html.getId().equals(r.getStr("id")) && "<b>x</b>".equals(r.getStr("ip"))));
        assertTrue(byId.stream().anyMatch(r -> zero.getId().equals(r.getStr("id")) && r.getInt("port") == 0));
    }

    Remote limitedNode(String parentId) {
        Admin limited = new Admin();
        limited.setType(1);
        ctx.session("admin", limited);
        Remote remote = node("localhost");
        remote.setParentId(parentId);
        return remote;
    }

    @Test void limitedGetAuthWithoutGroupIsRejected() {
        error(controller.getAuth(limitedNode(""), ""), "noPermission");
        assertEquals(0, posts);
    }

    @Test void limitedGetAuthIntoOtherGroupIsRejected() {
        error(controller.getAuth(limitedNode("other"), ""), "noPermission");
        assertEquals(0, posts);
    }

    @Test void limitedGetAuthIntoOwnGroupCallsNode() {
        assertTrue(controller.getAuth(limitedNode("own"), "").isSuccess());
        assertEquals(1, posts);
        assertTrue(posted.endsWith("/adminPage/login/getAuth"));
    }

    @Test void limitedGetAuthOnOtherGroupNodeIsRejected() {
        Remote edit = limitedNode("own");
        edit.setId(db.insertOrUpdate(limitedNode("other")));
        error(controller.getAuth(edit, ""), "noPermission");
        assertEquals(0, posts);
    }

    @Test void superAdminGetAuthWithoutGroupCallsNode() {
        assertTrue(controller.getAuth(node("localhost"), "").isSuccess());
        assertEquals(1, posts);
        assertTrue(posted.endsWith("/adminPage/login/getAuth"));
    }

    @Test void addressCheckedBeforePermission() {
        Remote remote = limitedNode("");
        remote.setIp("bad host");
        error(controller.getAuth(remote, ""), "ipInvalid");
        assertEquals(0, posts);
    }
}
