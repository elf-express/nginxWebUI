package com.cym.controller.api;

import java.util.List;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.annotation.Param;

import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.service.UpstreamService;
import com.cym.sqlhelper.bean.Page;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.SnowFlakeUtils;
import com.cym.utils.StreamUpstreamLock;
import com.cym.utils.UpstreamInputValidator;

import cn.hutool.core.util.StrUtil;

/**
 * 负载均衡(upstream)接口
 */
@Mapping("/api/upstream")
@Controller
public class UpstreamApiController extends BaseController {
	@Inject
	UpstreamService upstreamService;

	/**
	 * 获取upstream分页列表
	 * 
	 * @param current  当前页数(从1开始)
	 * @param limit    每页数量(默认为10)
	 * @param keywords 查询关键字
	 * 
	 */
	@Mapping("getPage")
	public JsonResult<Page<Upstream>> getPage(@Param(defaultValue = "1") Integer current, //
			@Param(defaultValue = "10") Integer limit, //
			String keywords) {
		Page page = new Page();
		page.setCurr(current);
		page.setLimit(limit);
		page = upstreamService.search(page, keywords);

		return renderSuccess(page);
	}

	/**
	 * 添加或编辑upstream
	 * 
	 * @param upstream
	 * 
	 */
	@Mapping("insertOrUpdate")
	public JsonResult<?> insertOrUpdate(Upstream upstream) {
		// E-530：檢查與寫入在同一把鎖內完成（見 StreamUpstreamLock）
		synchronized (StreamUpstreamLock.LOCK) {
			return saveUpstream(upstream);
		}
	}

	private JsonResult<?> saveUpstream(Upstream upstream) {
		if (StrUtil.isNotEmpty(upstream.getId())) {
			Upstream existing = sqlHelper.findById(upstream.getId(), Upstream.class);
			if (existing != null && existing.isBlockMode()) {
				return renderError(m.get("blockEditorStr.legacyOverwriteBlocked"));
			}
		}
		// E-586：先正規化（只去 U+0020，不用 trim()）；沒帶的欄位（null）維持「視為不變」，不檢查
		UpstreamInputValidator.normalize(upstream);
		if (StrUtil.isEmpty(upstream.getName())) {
			return renderError("name" + m.get("apiStr.notFill"));
		}
		String invalidText = UpstreamInputValidator.firstInvalidTextField(upstream, true);
		if (invalidText != null) {
			return renderError(m.get("upstreamStr.invalidServerField") + " " + invalidText);
		}
		// E-529：proxyType 只接受 0（HTTP）、1（TCP/UDP）；沒帶（null）視為不變，sqlHelper.insertOrUpdate 不會寫入 null 欄位
		if (!upstreamService.isValidProxyType(upstream.getProxyType())) {
			return renderError(m.get("upstreamStr.invalidProxyType"));
		}
		// E-529：仍被 TCP/UDP 反向代理引用時不可改成 HTTP 類型；沒帶 proxyType 不擋
		List<String> inUse = upstreamService.describeStreamServersBlockingTypeChange(upstream.getId(), upstream.getProxyType());
		if (!inUse.isEmpty()) {
			return renderError(m.get("upstreamStr.inUseTypeChange") + " " + StrUtil.join(", ", inUse));
		}

		if (StrUtil.isEmpty(upstream.getId())) {
			Long count = upstreamService.getCountByName(upstream.getName());
			if (count > 0) {
				return renderError(m.get("upstreamStr.sameName"));
			}
		} else {
			Long count = upstreamService.getCountByNameWithOutId(upstream.getName(), upstream.getId());
			if (count > 0) {
				return renderError(m.get("upstreamStr.sameName"));
			}
		}
		if (StrUtil.isEmpty(upstream.getId())) {
			upstream.setSeq(SnowFlakeUtils.getId());
		}
		upstream.setConfigMode("legacy");
		upstream.setRawContent(null);
		sqlHelper.insertOrUpdate(upstream);
		return renderSuccess(upstream);
	}

	/**
	 * 删除upstream
	 * 
	 * @param id upstream的id
	 */
	@Mapping("delete")
	public JsonResult<?> delete(String id) {
		// E-530：檢查與寫入在同一把鎖內完成（見 StreamUpstreamLock）
		synchronized (StreamUpstreamLock.LOCK) {
			return deleteUpstream(id);
		}
	}

	private JsonResult<?> deleteUpstream(String id) {
		// E-528：與後台相同，仍被 TCP/UDP 反向代理引用時拒絕刪除（E-527）
		List<String> names = upstreamService.describeStreamServersUsing(id);
		if (!names.isEmpty()) {
			return renderError(m.get("upstreamStr.inUse") + " " + StrUtil.join(", ", names));
		}
		upstreamService.deleteById(id);

		return renderSuccess();
	}

	/**
	 * 根据upstreamId获取server列表
	 * 
	 * @param upstreamId upstream的id
	 */
	@Mapping("getServerByUpstreamId")
	public JsonResult<List<UpstreamServer>> getServerByUpstreamId(String upstreamId) {
		List<UpstreamServer> list = upstreamService.getUpstreamServers(upstreamId);

		return renderSuccess(list);
	}

	/**
	 * 添加或编辑server
	 * 
	 * @param upstreamServer 负载节点server
	 */
	@Mapping("insertOrUpdateServer")
	public JsonResult insertOrUpdateServer(UpstreamServer upstreamServer) {
		if (StrUtil.isEmpty(upstreamServer.getUpstreamId())) {
			return renderError("upstreamId" + m.get("apiStr.notFill"));
		}
		if (null == upstreamServer.getPort()) {
			return renderError("port" + m.get("apiStr.notFill"));
		}
		if (StrUtil.isEmpty(upstreamServer.getServer())) {
			return renderError("server" + m.get("apiStr.notFill"));
		}
		// E-581：非數字在 Solon 參數綁定階段就回 400；這裡只查綁定後的範圍
		String invalid = UpstreamInputValidator.firstInvalidNumericField(upstreamServer);
		if (invalid != null) {
			return renderError(m.get("upstreamStr.invalidServerField") + " " + invalid);
		}
		// E-586：server、status、param 會原樣進 nginx.conf
		UpstreamInputValidator.normalize(upstreamServer);
		invalid = UpstreamInputValidator.firstInvalidTextField(upstreamServer);
		if (invalid != null) {
			return renderError(m.get("upstreamStr.invalidServerField") + " " + invalid);
		}

		// E-612：檢查與寫入在同一把鎖內完成（見 StreamUpstreamLock），避免與刪除 upstream 並發時留下孤兒節點
		synchronized (StreamUpstreamLock.LOCK) {
			return saveUpstreamServer(upstreamServer);
		}
	}

	private JsonResult<?> saveUpstreamServer(UpstreamServer upstreamServer) {
		if (sqlHelper.findById(upstreamServer.getUpstreamId(), Upstream.class) == null) {
			return renderError(m.get("upstreamStr.invalidServerField") + " upstreamId");
		}
		sqlHelper.insertOrUpdate(upstreamServer);
		return renderSuccess(upstreamServer);
	}

}
