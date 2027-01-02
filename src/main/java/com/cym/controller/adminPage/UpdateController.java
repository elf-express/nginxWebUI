package com.cym.controller.adminPage;

import java.io.IOException;
import java.util.Map;

import org.noear.snack4.Feature;
import org.noear.snack4.ONode;
import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.Admin;
import com.cym.service.PasswordVerifier;
import com.cym.service.RemoteService;
import com.cym.service.UpgradeCoordinator;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

/** 線上升版（E-1014）。一律由本機回應，AppFilter 不轉發到遠端節點 */
@Controller
@Mapping("/adminPage/update")
public class UpdateController extends BaseController {
	private static final Logger logger = LoggerFactory.getLogger(UpdateController.class);

	@Inject
	PasswordVerifier passwordVerifier;
	@Inject
	UpgradeCoordinator upgradeCoordinator;

	/** 開始升版，回 jobId；code 是兩步驗證碼，帳號沒開時不看 */
	@Mapping("start")
	public JsonResult start(String version, String password, String code) {
		Admin admin = signedInSuperAdmin();
		if (admin == null) {
			return notPermission();
		}
		String refused = upgradeCoordinator.check(version);
		if (refused != null) {
			return renderError(m.get(refused));
		}
		PasswordVerifier.Result check = passwordVerifier.verify(admin.getName(), password, code, true);
		if (check.error() != null) {
			return renderError(check.error());
		}
		try {
			return renderSuccess(Map.of("jobId", upgradeCoordinator.start(admin, version)));
		} catch (UpgradeCoordinator.Refused e) {
			return renderError(m.get(e.messageKey));
		}
	}

	@Mapping("status")
	public JsonResult status() {
		Admin admin = signedInSuperAdmin();
		if (admin == null) {
			return notPermission();
		}
		Map<String, Object> view;
		try {
			view = upgradeCoordinator.view();
		} catch (IOException e) {
			logger.warn("the upgrade status cannot be read: {}", e.toString());
			return renderError(m.get("upgradeStr.statusFailed"));
		}
		view.put("codeRequired", Boolean.TRUE.equals(admin.getAuth()));
		JsonResult result = renderSuccess(view);
		// snack4 預設丟掉值為 null 的鍵，前端要固定的欄位，所以自己寫出 null
		Context ctx = Context.current();
		ctx.outputAsJson(ONode.serialize(result, Feature.Write_Nulls));
		ctx.setRendered(true);
		return result;
	}

	/** 登入中的超級管理員，不是就回 null。不用 getAdmin()：它也認 token 與 creditKey；角色看資料庫，不信 session 的副本 */
	private Admin signedInSuperAdmin() {
		Context ctx = Context.current();
		if (!Boolean.TRUE.equals(ctx.session("isLogin")) || !(ctx.session("admin") instanceof Admin signedIn)) {
			return null;
		}
		Admin admin = sqlHelper.findById(signedIn.getId(), Admin.class);
		return RemoteService.isSuperAdmin(admin) ? admin : null;
	}

	private JsonResult notPermission() {
		JsonResult result = renderError(m.get("loginStr.notPermission"));
		result.setStatus("401");
		return result;
	}
}
