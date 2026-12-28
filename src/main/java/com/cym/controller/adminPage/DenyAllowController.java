package com.cym.controller.adminPage;

import java.util.List;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.DenyAllow;
import com.cym.service.DenyAllowService;
import com.cym.service.SettingService;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.StrUtil;

@Controller
@Mapping("/adminPage/denyAllow")
public class DenyAllowController extends BaseController {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	DenyAllowService denyAllowService;

	@Inject
	SettingService settingService;

	@Mapping("addOver")
	public JsonResult addOver(DenyAllow denyAllow) {
		String type = denyAllow.getType();
		if (StrUtil.isEmpty(type)) {
			// 舊獨立頁不送 type：先決定實際會存的類型，衝突檢查才對照得到另一類名單
			type = defaultType(denyAllow.getId());
			denyAllow.setType(type);
		} else if (!isListType(type)) {
			return renderError(m.get("commonStr.errorInfo"));
		}

		if (StrUtil.isNotBlank(denyAllow.getSourceUrl()) && !DenyAllowService.sourceUrlAllowed(denyAllow.getSourceUrl())) {
			return renderError(m.get("denyAllowStr.sourceUrlBlocked"));
		}

		// 黑白衝突檢查:同一 IP 已存在於另一 type 名單時提示,不靜默建立
		List<String> conflicts = denyAllowService.findConflictIps(denyAllow, type);
		if (!conflicts.isEmpty()) {
			return conflictError(conflicts);
		}

		// 若填了來源 URL，立即抓一次；之後每天 fetchTime 排程繼續抓
		if (StrUtil.isNotBlank(denyAllow.getSourceUrl())) {
			boolean ok = denyAllowService.fetchAndUpdate(denyAllow);
			if (ok) {
				// 抓回來的 IP 取代了表單內容,要再檢查一次
				conflicts = denyAllowService.findConflictIps(denyAllow, type);
				if (!conflicts.isEmpty()) {
					return conflictError(conflicts);
				}
			} else {
				logger.warn("Immediate fetch failed for {} ({}), saving record anyway", denyAllow.getName(), denyAllow.getSourceUrl());
			}
		} else {
			denyAllowService.removeSame(denyAllow);
		}

		sqlHelper.insertOrUpdate(denyAllow);

		return renderSuccess();
	}

	private static boolean isListType(String type) {
		return "deny".equals(type) || "allow".equals(type);
	}

	/** 沒帶 type 時的類型：編輯沿用資料庫那筆；新增、找不到那筆、或那筆的類型不合法（舊版存過空字串）都當 deny */
	private String defaultType(String id) {
		DenyAllow stored = StrUtil.isEmpty(id) ? null : sqlHelper.findById(id, DenyAllow.class);
		return stored != null && isListType(stored.getType()) ? stored.getType() : "deny";
	}

	private JsonResult conflictError(List<String> conflicts) {
		String preview = conflicts.size() > 5
				? StrUtil.join(", ", conflicts.subList(0, 5)) + " ..."
				: StrUtil.join(", ", conflicts);
		return renderError(m.get("denyAllowStr.typeConflict").replace("{ips}", preview));
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		DenyAllow denyAllow = StrUtil.isBlank(id) ? null : sqlHelper.findById(id, DenyAllow.class);
		if (denyAllow == null) {
			return renderError(m.get("commonStr.errorInfo"));
		}
		return renderSuccess(denyAllow);
	}

	@Mapping("del")
	public JsonResult del(String id) {
		if (StrUtil.isBlank(id)) {
			return renderError(m.get("commonStr.errorInfo"));
		}
		String[] ids = id.split(",");
		sqlHelper.deleteByIds(ids, DenyAllow.class);

		return renderSuccess();
	}

}
