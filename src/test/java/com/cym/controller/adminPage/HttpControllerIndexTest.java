package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.model.Http;
import com.cym.service.HttpService;

class HttpControllerIndexTest {
	private final HttpController controller = new HttpController();

	@Test
	void defaultReturnsShell() {
		assertEquals("/adminPage/http/spa.html", controller.index(new ModelAndView()).view());
	}

	@Test
	void shellBranchDoesNotQuery() {
		var service = new HttpService() {
			int calls;
			@Override public List<Http> findAll() { calls++; return List.of(); }
		};
		controller.httpService = service;
		controller.index(new ModelAndView());
		assertEquals(0, service.calls);
	}
}
