package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.ext.TreeNode;

/** E-746：檔案樹對不是目錄或不存在的路徑回空清單，不丟例外；目錄的清單不變。 */
class RootControllerTest {
	private final RootController controller = new RootController();

	@TempDir
	Path dir;

	@Test
	void getListReturnsEmptyForFile() throws Exception {
		Path file = Files.writeString(dir.resolve("a.txt"), "a");

		assertEquals(List.of(), controller.getList(file.toString()));
	}

	@Test
	void getListReturnsEmptyForMissingPath() {
		assertEquals(List.of(), controller.getList(dir.resolve("missing").toString()));
	}

	@Test
	void getListListsDirectory() throws Exception {
		Files.writeString(dir.resolve("a.txt"), "a");
		Files.createDirectory(dir.resolve("z-dir"));

		List<TreeNode> nodes = controller.getList(dir.toString());

		assertEquals(List.of("z-dir", "a.txt"), nodes.stream().map(TreeNode::getName).toList());
		assertEquals(List.of("true", "false"), nodes.stream().map(TreeNode::getIsParent).toList());
		assertTrue(nodes.get(0).getId().endsWith("z-dir/"), nodes.get(0).getId());
		assertTrue(nodes.get(1).getId().endsWith("a.txt"), nodes.get(1).getId());
	}
}
