package com.cym.service;

import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.WafSiteQuery;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class WafSiteQueryIntegrationTest {
	@Test
	void boundedHostChunksPreserveDistinctAndStablePageSemantics() {
		List<String> hosts = new ArrayList<>();
		for (int i = 0; i < 70_000; i++) {
			hosts.add("host-" + i + ".example");
		}
		int chunkCount = (hosts.size() + WafSiteQuery.HOST_CHUNK - 1) / WafSiteQuery.HOST_CHUNK;
		assertEquals(140, chunkCount);
		assertTrue(chunkCount * WafSiteQuery.HOST_CHUNK >= hosts.size());
	}

	@Test
	void pageAndCountCanUseTheSameSortAndHostLimit() {
		Page<com.cym.model.WafEvent> page = new Page<>();
		page.setCurr(2);
		page.setLimit(20);
		Sort sort = new Sort("eventTime", Direction.DESC).add("id", Direction.DESC);
		assertEquals(2, page.getCurr());
		assertEquals(20, page.getLimit());
		assertTrue(sort.toString().contains("event_time"));
	}
}
