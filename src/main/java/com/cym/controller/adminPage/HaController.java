package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.noear.snack4.Feature;
import org.noear.snack4.ONode;
import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;

import com.cym.config.VersionConfig;
import com.cym.ext.HaApplyResult;
import com.cym.ext.HaHost;
import com.cym.ext.HaNic;
import com.cym.model.Remote;
import com.cym.service.HaService;
import com.cym.service.HaSyncService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;

/** 主備（E-957）。路徑在 adminPage/remote 底下，AppFilter 不會把它轉發到遠端節點；回應不可放進 authPass、routerId */
@Controller
@Mapping("/adminPage/remote/ha")
public class HaController extends BaseController {
	private static final int PEER_TIMEOUT_MILLIS = 3000;
	/** {@link #host} 回的欄位；對方多回的不轉給前端 */
	private static final List<String> HOST_FIELDS = List.of("hostExists", "hostFresh", "interfaces", "enabled", "role", "state",
			"vipHere", "version");
	/** 不用 hutool：它對不合格的 JSON 很寬鬆 */
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

	@Inject
	HaService haService;
	@Inject
	HaSyncService haSyncService;
	@Inject
	SettingService settingService;
	@Inject
	VersionConfig versionConfig;

	/** 這一台的主備狀態，登入即可讀；這一台是主機時多回 peer（備機的狀態） */
	@Mapping("status")
	public JsonResult status() {
		Map<String, Object> status = haService.localStatus();
		boolean superAdmin = RemoteService.isSuperAdmin(getAdmin());
		status.put("superAdmin", superAdmin);
		// 沒有啟用時 role 是 null
		if ("master".equals(status.get("role"))) {
			status.put("peer", peer((String) status.get("peerId"), superAdmin));
		}
		return writeWithNulls(renderSuccess(status));
	}

	/** 這一台的網卡與主備狀態，啟用前檢查與主機查備機都用它；只限超管 */
	@Mapping("host")
	public JsonResult host() {
		if (!RemoteService.isSuperAdmin(getAdmin())) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		// 只讀一次，網卡與是否過期才會來自同一份內容；所以不用會再讀一次的 localStatus()
		HaHost host = haService.readHost();
		boolean hostFresh = haService.isFresh(host, System.currentTimeMillis());
		boolean enabled = "true".equals(settingService.get("ha.enabled"));
		String state = enabled ? haService.readState() : null;
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("hostExists", host != null);
		obj.put("hostFresh", hostFresh);
		obj.put("interfaces", interfaces(host));
		obj.put("enabled", enabled);
		obj.put("role", enabled ? settingService.get("ha.role") : null);
		obj.put("state", state);
		obj.put("vipHere", enabled ? hostFresh && "MASTER".equals(state) : null);
		obj.put("version", versionConfig.currentVersion);
		return writeWithNulls(renderSuccess(obj));
	}

	/**
	 * 在這一台檢查、替換、重新載入；三步都確認成功才清 sourceId 這一組裡 clearPending 列出的類別（逗號分隔，all 是全部）。
	 * 只限超管。套用失敗也回 success，看 obj.ok。
	 */
	@Mapping("applyConf")
	public JsonResult applyConf(String sourceId, String clearPending) {
		if (!RemoteService.isSuperAdmin(getAdmin())) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		List<String> categories = HaSyncService.expand(StrUtil.nullToEmpty(clearPending).split(","));
		HaApplyResult result = haSyncService.exclusively(() -> {
			HaApplyResult applied = haSyncService.applyLocal();
			if (applied.ok() && HaSyncService.isValidId(sourceId) && !categories.isEmpty()) {
				haSyncService.clearPending(sourceId, categories);
			}
			return applied;
		});
		return writeWithNulls(renderSuccess(result.toMap()));
	}

	/**
	 * 向備機查狀態；任何失敗都是 reachable=false。前端定時查詢，失敗不寫 log，否則備機關機時會一直重複。
	 * 網卡清單只給超管：host() 本身就限超管，不能經 status 讓受限帳號讀到。
	 */
	private Map<String, Object> peer(String peerId, boolean superAdmin) {
		Map<String, Object> peer = new LinkedHashMap<>();
		JsonNode host = fetchHost(sqlHelper.findById(peerId, Remote.class));
		peer.put("reachable", host != null);
		if (host != null) {
			for (String field : HOST_FIELDS) {
				if (superAdmin || !"interfaces".equals(field)) {
					peer.put(field, JSON.convertValue(host.get(field), Object.class));
				}
			}
		}
		return peer;
	}

	/** 對方 host() 的 obj；連不到、舊版沒有這個端點（404）、creditKey 失效（轉址到登入頁）等都回 null */
	private static JsonNode fetchHost(Remote remote) {
		if (remote == null) {
			return null;
		}
		try (HttpResponse response = HttpRequest.post(RemoteService.nodeUrl(remote, "/adminPage/remote/ha/host"))
				.form(RemoteService.creditForm(remote)).timeout(PEER_TIMEOUT_MILLIS).setMaxRedirectCount(0).execute()) {
			if (response.getStatus() != 200) {
				return null;
			}
			JsonNode json = JSON.readTree(response.body());
			// 不是物件時 path 回空節點，兩個條件都不成立
			return json.path("success").isBoolean() && json.path("success").booleanValue() && json.path("obj").isObject()
					? json.path("obj")
					: null;
		} catch (Exception e) {
			return null;
		}
	}

	private static List<Map<String, Object>> interfaces(HaHost host) {
		List<Map<String, Object>> list = new ArrayList<>();
		if (host != null) {
			for (HaNic nic : host.interfaces()) {
				Map<String, Object> item = new LinkedHashMap<>();
				item.put("name", nic.name());
				item.put("address", nic.address());
				item.put("prefix", nic.prefix());
				list.add(item);
			}
		}
		return list;
	}

	/** snack4 預設丟掉值為 null 的鍵；前端要分得出 null 與沒有這個鍵，所以自己寫出 null */
	private static JsonResult writeWithNulls(JsonResult result) {
		Context ctx = Context.current();
		ctx.outputAsJson(ONode.serialize(result, Feature.Write_Nulls));
		ctx.setRendered(true);
		return result;
	}
}
