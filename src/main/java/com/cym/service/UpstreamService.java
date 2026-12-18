package com.cym.service;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import com.cym.sqlhelper.bean.Update;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.ConditionOrWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.NginxBlockCodec;
import com.cym.utils.SnowFlakeUtils;

import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONUtil;

@Component
public class UpstreamService {
	@Inject
	SqlHelper sqlHelper;

	public Page search(Page page, String word) {
		ConditionAndWrapper conditionAndWrapper = new ConditionAndWrapper();

		if (StrUtil.isNotEmpty(word)) {
			conditionAndWrapper.and(new ConditionOrWrapper().like("name", word));
		}

		page = sqlHelper.findPage(conditionAndWrapper, new Sort("seq", Direction.DESC), page, Upstream.class);

		return page;
	}

	
	public void deleteById(String id) {
		String[] ids = id.split(",");
		
		sqlHelper.deleteByIds(ids, Upstream.class);
		sqlHelper.deleteByQuery(new ConditionAndWrapper().in("upstreamId", ids), UpstreamServer.class);
	}

	
	/** E-527：列出仍指向這些負載均衡的 TCP/UDP 反向代理（HTTP server 的 proxyUpstreamId 是表單殘值，不算引用）。 */
	public List<Server> findStreamServersUsing(String id) {
		List<Server> result = new ArrayList<Server>();
		if (StrUtil.isEmpty(id)) {
			return result;
		}
		List<Server> servers = sqlHelper.findListByQuery(new ConditionAndWrapper().in("proxyUpstreamId", Arrays.asList(id.split(","))), Server.class);
		for (Server server : servers) {
			if (server.getProxyType() != null && server.getProxyType() != 0) {
				result.add(server);
			}
		}
		return result;
	}

	/** E-527／E-528：把 {@link #findStreamServersUsing} 的結果轉成「TCP 2222」這種給錯誤訊息用的標示；沒有引用時回傳空清單。 */
	public List<String> describeStreamServersUsing(String id) {
		List<String> names = new ArrayList<String>();
		for (Server server : findStreamServersUsing(id)) {
			names.add((server.getProxyType() == 2 ? "UDP " : "TCP ") + server.getListen());
		}
		return names;
	}

	/** E-529：負載均衡的 proxyType 只有 0（HTTP）與 1（TCP/UDP）；null 代表請求沒帶，由呼叫端決定是否允許。 */
	public boolean isValidProxyType(Integer proxyType) {
		return proxyType == null || proxyType == 0 || proxyType == 1;
	}

	/**
	 * E-529：既有的 TCP/UDP 負載均衡（proxyType 為 1）仍被 TCP/UDP 反向代理引用時，不可改成其他類型，
	 * 否則 ConfService.findStreamUpstream 不再認得它，引用它的 stream server 會在產生設定時被靜默略過。
	 * 回傳擋下這次變更的引用者標示（同 {@link #describeStreamServersUsing}）；可以存檔時回傳空清單。
	 * newProxyType 為 null 代表部分欄位更新沒帶 proxyType，類型不變，不擋。
	 */
	public List<String> describeStreamServersBlockingTypeChange(String id, Integer newProxyType) {
		if (StrUtil.isEmpty(id) || newProxyType == null || newProxyType == 1) {
			return new ArrayList<String>();
		}
		Upstream existing = sqlHelper.findById(id, Upstream.class);
		if (existing == null || existing.getProxyType() == null || existing.getProxyType() != 1) {
			return new ArrayList<String>();
		}
		return describeStreamServersUsing(id);
	}

	/** E-529：{@link #saveBlock} 因負載均衡仍被 TCP/UDP 反向代理引用而拒絕變更類型。 */
	public static class UpstreamInUseException extends RuntimeException {
		private static final long serialVersionUID = 1L;
		private final List<String> names;

		public UpstreamInUseException(List<String> names) {
			super("upstream_in_use");
			this.names = names;
		}

		public List<String> getNames() {
			return names;
		}
	}

	public void addOver(Upstream upstream, List<UpstreamServer> upstreamServers, String upstreamParamJson) {
		if (upstream.getName() != null) upstream.setName(upstream.getName().trim());
		upstream.setConfigMode("legacy");
		upstream.setRawContent(null);
		if (upstream.getProxyType() == 1 || upstream.getTactics() == null) {
			upstream.setTactics("");
		}

		sqlHelper.insertOrUpdate(upstream);

		List<Param> paramList = new ArrayList<Param>();
		if (StrUtil.isNotEmpty(upstreamParamJson) && JSONUtil.isTypeJSON(upstreamParamJson)) {
			paramList = JSONUtil.toList(JSONUtil.parseArray(upstreamParamJson), Param.class);
		}
		sqlHelper.deleteByQuery(new ConditionAndWrapper().eq("upstreamId", upstream.getId()), Param.class);
		// 反向插入,保证列表与输入框对应
		Collections.reverse(paramList);
		for (Param param : paramList) {
			param.setUpstreamId(upstream.getId());
			sqlHelper.insert(param);
		}

		sqlHelper.deleteByQuery(new ConditionAndWrapper().eq("upstreamId", upstream.getId()), UpstreamServer.class);
		if (upstreamServers != null) {
			// 反向插入,保证列表与输入框对应
			Collections.reverse(upstreamServers);

			for (UpstreamServer upstreamServer : upstreamServers) {
				upstreamServer.setUpstreamId(upstream.getId());
				sqlHelper.insert(upstreamServer);
			}
		}

	}

	/** Save one verbatim upstream block after structural validation. */
	public Upstream saveBlock(String id, String name, Integer proxyType, String rawContent, boolean convertLegacy) {
		Upstream upstream = StrUtil.isNotEmpty(id) ? sqlHelper.findById(id, Upstream.class) : null;
		if (StrUtil.isNotEmpty(id) && upstream == null) {
			throw new IllegalArgumentException("upstream_not_found");
		}
		if (upstream != null && !upstream.isBlockMode() && !convertLegacy) {
			throw new IllegalStateException("legacy_conversion_required");
		}
		name = name == null ? null : name.trim();
		if (StrUtil.isEmpty(name)) {
			throw new IllegalArgumentException("invalid_upstream_name");
		}
		long duplicateCount = StrUtil.isEmpty(id) ? getCountByName(name) : getCountByNameWithOutId(name, id);
		if (duplicateCount > 0) {
			throw new IllegalArgumentException("duplicate_upstream_name");
		}
		int effectiveProxyType = proxyType == null ? 0 : proxyType;
		if (effectiveProxyType != 0 && effectiveProxyType != 1) {
			throw new IllegalArgumentException("invalid_proxy_type");
		}
		// E-529：區塊編輯沒帶 proxyType 等同 HTTP，所以用實際要存的值檢查
		List<String> inUse = describeStreamServersBlockingTypeChange(id, effectiveProxyType);
		if (!inUse.isEmpty()) {
			throw new UpstreamInUseException(inUse);
		}
		String context = effectiveProxyType == 0 ? "http-upstream" : "stream-upstream";
		NginxBlockCodec.validate("upstream " + name, rawContent, context);

		if (upstream == null) {
			upstream = new Upstream();
			upstream.setSeq(SnowFlakeUtils.getId());
		}
		upstream.setName(name);
		upstream.setProxyType(effectiveProxyType);
		upstream.setConfigMode("block");
		upstream.setRawContent(rawContent == null ? "" : rawContent);
		upstream.setMonitor(0);
		sqlHelper.insertOrUpdate(upstream);
		return upstream;
	}

	public Upstream findById(String id) {
		return sqlHelper.findById(id, Upstream.class);
	}

	public List<UpstreamServer> getUpstreamServers(String id) {
		return sqlHelper.findListByQuery(new ConditionAndWrapper().eq("upstreamId", id), UpstreamServer.class);
	}

	
//	public void del(String id) {
//		sqlHelper.deleteById(id, Upstream.class);
//		sqlHelper.deleteByQuery(new ConditionAndWrapper().eq("upstreamId", id), UpstreamServer.class);
//
//	}

	public List<Upstream> getListByProxyType(Integer proxyType) {
		Sort sort = new Sort().add("seq", Direction.DESC);
		ConditionAndWrapper condition = new ConditionAndWrapper();
		if (Integer.valueOf(0).equals(proxyType)) {
			// E-615: legacy rows keep proxy_type NULL (no startup backfill) and are still http upstreams
			condition.and(new ConditionOrWrapper().eq("proxyType", 0).isNull("proxyType"));
		} else {
			condition.eq("proxyType", proxyType);
		}
		return sqlHelper.findListByQuery(condition, sort, Upstream.class);
	}

	public Long getCountByName(String name) {
		return sqlHelper.findCountByQuery(new ConditionAndWrapper().eq("name", name), Upstream.class);
	}

	public Long getCountByNameWithOutId(String name, String id) {
		return sqlHelper.findCountByQuery(new ConditionAndWrapper().eq("name", name).ne("id", id), Upstream.class);
	}

	public List<UpstreamServer> getServerListByMonitor(int monitor) {
		List<String> upstreamIds = new ArrayList<>();
		for (Upstream upstream : sqlHelper.findListByQuery(new ConditionAndWrapper().eq("monitor", monitor), Upstream.class)) {
			if (!upstream.isBlockMode()) upstreamIds.add(upstream.getId());
		}
		return upstreamIds.isEmpty() ? new ArrayList<>()
				: sqlHelper.findListByQuery(new ConditionAndWrapper().in("upstreamId", upstreamIds), UpstreamServer.class);
	}

	public List<UpstreamServer> getAllServer() {
		List<String> blockIds = new ArrayList<>();
		for (Upstream upstream : sqlHelper.findAll(Upstream.class)) {
			if (upstream.isBlockMode()) blockIds.add(upstream.getId());
		}
		List<UpstreamServer> servers = sqlHelper.findAll(UpstreamServer.class);
		if (blockIds.isEmpty()) return servers;
		servers.removeIf(server -> blockIds.contains(server.getUpstreamId()));
		return servers;
	}

	public void resetMonitorStatus() {

		sqlHelper.updateMulti(new ConditionAndWrapper(), new Update().set("monitorStatus", -1), UpstreamServer.class);
	}


	public void setSeq(String upstreamId, Integer seqAdd) {
		Upstream upstream = sqlHelper.findById(upstreamId, Upstream.class);

		List<Upstream> upstreamList = sqlHelper.findAll(new Sort("seq", Direction.DESC), Upstream.class);
		if (upstreamList.size() > 0) {
			Upstream tagert = null;
			if (seqAdd < 0) {
				// 下移
				for (int i = 0; i < upstreamList.size(); i++) {
					if (upstreamList.get(i).getSeq() < upstream.getSeq()) {
						tagert = upstreamList.get(i);
						break;
					}
				}
			} else {
				// 上移
				for (int i = upstreamList.size() - 1; i >= 0; i--) {
					if (upstreamList.get(i).getSeq() > upstream.getSeq()) {
						tagert = upstreamList.get(i);
						break;
					}
				}
			}

			if (tagert != null) {
				// 交换seq
				Long seq = tagert.getSeq();
				tagert.setSeq(upstream.getSeq());
				upstream.setSeq(seq);

				sqlHelper.updateById(tagert);
				sqlHelper.updateById(upstream);
			}

		}

	}

}
