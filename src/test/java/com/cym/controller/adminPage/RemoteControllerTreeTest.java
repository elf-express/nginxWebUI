package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.*;
import org.noear.solon.core.handle.ContextHolder;
import com.cym.ext.Tree;
import com.cym.model.Admin;
import com.cym.model.Group;
import com.cym.model.Remote;
import com.cym.service.*;
import com.cym.testsupport.*;
import com.cym.utils.*;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.json.JSONUtil;

class RemoteControllerTreeTest {
    final InMemorySqlHelper db = new InMemorySqlHelper();
    final RemoteController controller = new RemoteController();
    final Admin admin = new Admin();
    final MessageUtils messages = TestMessages.load();
    List<String> assigned = List.of("P", "C1");
    int assignmentQueries;

    @BeforeEach void setup() {
        RemoteService service = new RemoteService();
        ReflectUtil.setFieldValue(service, "sqlHelper", db);
        ReflectUtil.setFieldValue(service, "adminService", new AdminService() {
            @Override public List<String> getGroupIds(String adminId) {
                assignmentQueries++;
                return assigned;
            }
        });
        GroupService groups = new GroupService();
        ReflectUtil.setFieldValue(groups, "sqlHelper", db);
        SettingService settings = new SettingService();
        ReflectUtil.setFieldValue(settings, "sqlHelper", db);
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "groupService", groups);
        ReflectUtil.setFieldValue(controller, "remoteService", service);
        ReflectUtil.setFieldValue(controller, "m", messages);
        admin.setType(1);
        FakeContext ctx = new FakeContext("/adminPage/remote");
        ctx.session("admin", admin);
        ContextHolder.currentSet(ctx);

        for (String id : List.of("P", "C1", "C2")) {
            Group group = new Group();
            group.setId(id);
            group.setName("group-" + id);
            if (!id.equals("P")) group.setParentId("P");
            db.insertOrUpdate(group);
        }
        Remote node = new Remote();
        node.setId("node-N");
        node.setIp("localhost");
        node.setParentId("C2");
        db.insertOrUpdate(node);
    }

    @AfterEach void cleanup() { ContextHolder.currentRemove(); }

    @SuppressWarnings("unchecked")
    List<Tree> roots(JsonResult<?> result) {
        assertTrue(result.isSuccess());
        return (List<Tree>) result.getObj();
    }

    List<String> children(List<Tree> roots) {
        Tree parent = roots.stream().filter(t -> "P".equals(t.getValue())).findFirst().orElseThrow();
        return parent.getChildren().stream().map(Tree::getValue).sorted().toList();
    }

    @Test void groupTreeLoadsAssignmentsOnce() {
        assertEquals(List.of("C1"), children(roots(controller.getGroupTree())));
        assertEquals(1, assignmentQueries);
    }

    @Test void cmdTreeLoadsAssignmentsOnceIncludingVisibleNodes() {
        assigned = List.of("P", "C2");
        var result = controller.getCmdRemote();
        assertEquals(List.of("C2"), children(roots(result)));
        assertTrue(JSONUtil.toJsonStr(result).contains("node-N"));
        assertEquals(1, assignmentQueries);
    }

    @Test void limitedGroupTreeHidesUnassignedChild() {
        var result = controller.getGroupTree();
        assertEquals(List.of("C1"), children(roots(result)));
        assertFalse(JSONUtil.toJsonStr(result).contains("group-C2"));
    }

    @Test void limitedCmdTreeHidesUnassignedChildAndItsNodes() {
        var result = controller.getCmdRemote();
        assertEquals(List.of("C1"), children(roots(result)));
        String json = JSONUtil.toJsonStr(result);
        assertFalse(json.contains("group-C2"));
        assertFalse(json.contains("node-N"));
    }

    @Test void superAdminTreeUnchanged() {
        admin.setType(0);
        assertEquals(List.of("C1", "C2"), children(roots(controller.getGroupTree())));
        var result = controller.getCmdRemote();
        assertEquals(List.of("C1", "C2"), children(roots(result)));
        assertTrue(JSONUtil.toJsonStr(result).contains("node-N"));
    }

    @Test void publicFillTreeStaysUnfiltered() {
        List<Tree> tree = new ArrayList<>();
        controller.fillTree(db.findAll(Group.class), tree);
        assertEquals(List.of("C1", "C2"), children(tree));
    }

    @Test void limitedAdminWithoutGroupsSeesOnlyRoots() {
        assigned = List.of();
        var groups = roots(controller.getGroupTree());
        assertEquals(1, groups.size());
        assertEquals(messages.get("remoteStr.noGroup"), groups.get(0).getName());
        var commands = roots(controller.getCmdRemote());
        assertEquals(1, commands.size());
        assertEquals("local", commands.get(0).getValue());
    }
}
