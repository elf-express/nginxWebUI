package com.cym.controller.api;

import java.util.List;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.annotation.Param;

import com.cym.model.Location;
import com.cym.model.Server;
import com.cym.service.ParamService;
import com.cym.service.ServerCertFiles;
import com.cym.service.ServerService;
import com.cym.sqlhelper.bean.Page;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.ConfValueUtils;
import com.cym.utils.ListenPortRule;
import com.cym.utils.ServerInputValidator;
import com.cym.utils.SnowFlakeUtils;
import com.cym.utils.StreamUpstreamLock;
import com.cym.utils.UpstreamInputValidator;

import cn.hutool.core.util.StrUtil;

/**
 * 反向代理(server)接口
 */
@Mapping("/api/server")
@Controller
public class ServerApiController extends BaseController {
	@Inject
	ServerService serverService;
	@Inject
	ParamService paramService;
	@Inject
	ServerCertFiles serverCertFiles;

	/**
	 * 获取server分页列表
	 * 
	 * @param current  当前页数(从1开始)
	 * @param limit    每页数量(默认为10)
	 * @param keywords 查询关键字
	 * 
	 */
	@Mapping("getPage")
	public JsonResult<Page<Server>> getPage(@Param(defaultValue = "1") Integer current, //
			@Param(defaultValue = "10") Integer limit, //
			String keywords) {
		Page page = new Page();
		page.setCurr(current);
		page.setLimit(limit);
		page = serverService.search(page, keywords);

		return renderSuccess(page);
	}

	/**
	 * 添加或编辑server
	 * 
	 * @param server 反向代理server
	 * 
	 */
	@Mapping("insertOrUpdate")
	public JsonResult<?> insertOrUpdate(Server server) {
		// E-530：檢查與寫入在同一把鎖內完成（見 StreamUpstreamLock）
		synchronized (StreamUpstreamLock.LOCK) {
			return saveServer(server);
		}
	}

	private JsonResult<?> saveServer(Server server) {
		// E-528：sqlHelper.insertOrUpdate 只更新非 null 欄位，所以用「合併後的結果」檢查：
		// 請求沒帶（null）的欄位以既有資料補上，只改 descr 不會被誤擋，只把 proxyType 改成 1 也繞不過
		Server existing = StrUtil.isEmpty(server.getId()) ? null : sqlHelper.findById(server.getId(), Server.class);
		String listen = server.getListen();
		Integer proxyType = server.getProxyType();
		Integer ssl = server.getSsl();
		Integer rewrite = server.getRewrite();
		String proxyUpstreamId = server.getProxyUpstreamId();
		if (existing != null) {
			listen = listen != null ? listen : existing.getListen();
			proxyType = proxyType != null ? proxyType : existing.getProxyType();
			ssl = ssl != null ? ssl : existing.getSsl();
			rewrite = rewrite != null ? rewrite : existing.getRewrite();
			proxyUpstreamId = proxyUpstreamId != null ? proxyUpstreamId : existing.getProxyUpstreamId();
		} else if (proxyType == null) {
			// 新增時 SqlHelper 會依 @InitValue 補成 HTTP，驗證轉址埠時也套用同一預設值。
			proxyType = 0;
		}

		if (StrUtil.isEmpty(listen)) {
			return renderError("listen" + m.get("apiStr.notFill"));
		}
		// E-529：合併後的 proxyType 只接受 0、1、2
		if (!serverService.isValidProxyType(proxyType)) {
			return renderError(m.get("serverStr.invalidProxyType"));
		}
		if (serverService.lacksStreamUpstream(proxyType, proxyUpstreamId)) {
			return renderError(m.get("serverStr.noTcpUpstream"));
		}

		// 只驗證這次送出的埠，避免舊資料的格式擋住其他欄位的部分更新。
		if (StrUtil.isNotEmpty(server.getListen()) && !ListenPortRule.isValid(server.getListen())) {
			return renderError(m.get("serverStr.listenInvalid"));
		}
		if (Integer.valueOf(0).equals(proxyType) && Integer.valueOf(1).equals(ssl) && Integer.valueOf(1).equals(rewrite)
				&& StrUtil.isNotEmpty(server.getRewriteListen()) && !ListenPortRule.isValid(server.getRewriteListen())) {
			return renderError(m.get("serverStr.listenInvalid"));
		}
		if (StrUtil.isNotEmpty(server.getListen()) && ListenPortRule.countPorts(server.getListen()) > ListenPortRule.MAX_PORTS) {
			return renderError(m.get("serverStr.listenTooMany"));
		}

		// E-628：只檢查這次送來的欄位（沒送的是 null）；轉址埠的主機段用合併後的旗標判斷
		Server merged = new Server();
		merged.setProxyType(proxyType);
		merged.setSsl(ssl);
		merged.setRewrite(rewrite);
		String invalidField = ServerInputValidator.firstInvalidServerField(server, ServerInputValidator.rewriteActive(merged));
		if (invalidField != null) {
			return renderError(m.get("serverStr.invalidField") + " " + invalidField);
		}
		if (server.getServerName() != null) {
			server.setServerName(ConfValueUtils.normalizeServerName(server.getServerName()));
		}
		if (server.getDescr() != null) {
			server.setDescr(UpstreamInputValidator.normalizeDescr(server.getDescr()));
		}

		// E-630：API 不接受上傳代號，只檢查指向既有檔案的 pem／key
		if (StrUtil.isNotEmpty(server.getPem()) || StrUtil.isNotEmpty(server.getKey())) {
			ServerCertFiles.Plan certPlan = serverCertFiles.check(server.getPem(), server.getKey(), existing, false);
			if (certPlan.errorKey() != null) {
				return renderError(certPlan.message(m));
			}
		}

		// E-846：isValid 接受 80,81、90-80，但設定產生端不收；只檢查這次送出的轉址埠，ipv6 以請求的值優先
		Integer ipv6 = server.getIpv6() == null && existing != null ? existing.getIpv6() : server.getIpv6();
		if (ServerInputValidator.rewriteActive(merged) && StrUtil.isNotEmpty(server.getRewriteListen())
				&& !ListenPortRule.rewriteListenValid(server.getRewriteListen(), Integer.valueOf(1).equals(ipv6))) {
			return renderError(m.get("serverStr.rewriteListenInvalid"));
		}

		if (StrUtil.isEmpty(server.getId())) {
			server.setSeq(SnowFlakeUtils.getId());
		}
		sqlHelper.insertOrUpdate(server);
		return renderSuccess(server);
	}

	/**
	 * 删除server
	 * 
	 * @param id 反向代理id
	 * 
	 */
	@Mapping("delete")
	public JsonResult<?> delete(String id) {
		serverService.deleteById(id);

		return renderSuccess();
	}

	/**
	 * 根据serverId获取location列表
	 * 
	 * @param serverId 反向代理id
	 * 
	 */
	@Mapping("getLocationByServerId")
	public JsonResult<List<Location>> getLocationByServerId(String serverId) {
		List<Location> locationList = serverService.getLocationByServerId(serverId);
		for (Location location : locationList) {
			String json = paramService.getJsonByTypeId(location.getId(), "location");
			location.setLocationParamJson(json);
		}
		return renderSuccess(locationList);
	}

	/**
	 * 添加或编辑location
	 * 
	 * @param location 代理目标location
	 * 
	 */
	@Mapping("insertOrUpdateLocation")
	public JsonResult<?> insertOrUpdateLocation(Location location) {
		if (StrUtil.isEmpty(location.getServerId())) {
			return renderError("serverId" + m.get("apiStr.notFill"));
		}
		if (StrUtil.isEmpty(location.getPath())) {
			return renderError("path" + m.get("apiStr.notFill"));
		}
		// E-628：server 要存在，欄位依同一套規則檢查；這個入口不清 id
		if (sqlHelper.findById(location.getServerId(), Server.class) == null) {
			return renderError(m.get("serverStr.notExist"));
		}
		String invalidField = ServerInputValidator.firstInvalidLocationField(location, true);
		if (invalidField != null) {
			return renderError(m.get("serverStr.invalidField") + " " + invalidField);
		}
		if (location.getDescr() != null) {
			location.setDescr(UpstreamInputValidator.normalizeDescr(location.getDescr()));
		}
		sqlHelper.insertOrUpdate(location);
		return renderSuccess(location);
	}

	/**
	 * 删除location
	 * 
	 * @param id 代理目标location的id
	 * 
	 */
	@Mapping("deleteLocation")
	public JsonResult<?> deleteLocation(String id) {
		serverService.deleteLocationById(id);

		return renderSuccess();
	}

}
