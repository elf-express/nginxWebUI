package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.model.Stream;
import com.cym.service.StreamService;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.ReflectUtil;

/** E-562：stream pageData 回傳全部列，順序同 service（seq 升冪），區塊列 rawContent 原樣。 */
class StreamControllerPageDataTest {

	private static Stream stream(String id, String name, long seq) {
		Stream s = new Stream();
		s.setId(id);
		s.setName(name);
		s.setSeq(seq);
		return s;
	}

	@Test
	@SuppressWarnings("unchecked")
	void pageDataReturnsAllStreamsInServiceOrder() {
		Stream legacy = stream("s1", "log_format basic", 1L);
		legacy.setValue("'$remote_addr'");
		Stream block = stream("s2", "server", 2L);
		block.setConfigMode("block");
		block.setRawContent("a;\nb;");
		StreamService service = new StreamService() {
			@Override
			public List<Stream> findAll() {
				return new ArrayList<>(List.of(legacy, block));
			}
		};
		StreamController controller = new StreamController();
		ReflectUtil.setFieldValue(controller, "streamService", service);

		JsonResult<?> r = controller.pageData();

		assertTrue(r.isSuccess());
		List<Stream> obj = (List<Stream>) r.getObj();
		assertEquals(2, obj.size());
		assertEquals("s1", obj.get(0).getId());
		assertEquals("s2", obj.get(1).getId());
		assertEquals("'$remote_addr'", obj.get(0).getValue());
		assertEquals("block", obj.get(1).getConfigMode());
		assertEquals("a;\nb;", obj.get(1).getRawContent());
	}
}
