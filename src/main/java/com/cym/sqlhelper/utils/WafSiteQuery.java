package com.cym.sqlhelper.utils;

import java.util.List;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.model.WafEvent;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.bean.Sort;

/** Bounded-host pagination for WAF site filters. */
@Component
public class WafSiteQuery {
	public static final int HOST_CHUNK = 500;

	@Inject
	SqlHelper sqlHelper;

	public Page<WafEvent> findPage(ConditionAndWrapper conditions, Sort sort, Page<WafEvent> page, List<String> hosts) {
		if (hosts == null || hosts.isEmpty()) {
			return sqlHelper.findPage(conditions, sort, page, WafEvent.class);
		}
		if (hosts.size() <= HOST_CHUNK) {
			conditions.in("host", hosts);
			return sqlHelper.findPage(conditions, sort, page, WafEvent.class);
		}
		ConditionOrWrapper any = new ConditionOrWrapper();
		for (int i = 0; i < hosts.size(); i += HOST_CHUNK) {
			any.or(new ConditionAndWrapper().in("host", hosts.subList(i, Math.min(i + HOST_CHUNK, hosts.size()))));
		}
		conditions.and(any);
		return sqlHelper.findPage(conditions, sort, page, WafEvent.class);
	}
}
