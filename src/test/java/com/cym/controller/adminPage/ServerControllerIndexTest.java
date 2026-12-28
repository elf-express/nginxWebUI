package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;
import com.cym.testsupport.FakeContext;

class ServerControllerIndexTest {
	private final FakeContext ctx = new FakeContext("/adminPage/server");
	private final ServerController controller = new ServerController();

	@BeforeEach
	void setUp() {
		ContextHolder.currentSet(ctx);
		// 進入點不查資料：碰到 service 就會丟例外
		controller.serverService = null;
	}

	@AfterEach
	void tearDown() {
		ContextHolder.currentRemove();
	}

	private String view() {
		return controller.index(new ModelAndView()).view();
	}

	private void assertEmptyShell() {
		ModelAndView result = controller.index(new ModelAndView());
		assertEquals("/adminPage/server/spa.html", result.view());
		assertEquals(Map.of(), result.model());
	}

	@Test void spaParamHasNoEffect() {
		ctx.param("spa", "1");
		assertEquals("/adminPage/server/spa.html", view());
		ctx.param("spa", "0");
		assertEquals("/adminPage/server/spa.html", view());
	}

	@Test void defaultReturnsShell() {
		assertEquals("/adminPage/server/spa.html", view());
	}

	/** legacy=1 與舊頁的分頁表單 POST（有無 _csrf）都回 Vue 殼 */
	@Test void legacyFlagAndPagingFormReturnShell() {
		ctx.param("legacy", "1");
		assertEmptyShell();

		ctx.param("legacy", null).method("POST").param("curr", "2").param("limit", "10");
		assertEmptyShell();
		ctx.param("_csrf", "token");
		assertEmptyShell();
	}
}
