package com.cym.controller.api;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.TokenAttemptLimiter;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.StrUtil;

/**
 * 获取token；連續 5 次嘗試後 15 分鐘內一律回帳密錯誤
 */
@Mapping("token")
@Controller
public class TokenController extends BaseController {
	@Inject
	AdminService adminService;
	@Inject
	SqlHelper sqlHelper;
	Logger logger = LoggerFactory.getLogger(this.getClass());

	TokenAttemptLimiter names = new TokenAttemptLimiter(System::currentTimeMillis, TokenAttemptLimiter.MAX_NAMES);
	TokenAttemptLimiter accounts = new TokenAttemptLimiter(System::currentTimeMillis, 0);

	/**
	 * 获取Token
	 * 
	 * @apiNote 其他接口调用需要在http请求header中添加token, 其中token的获取需要先在管理员管理中, 打开用户的接口调用权限,
	 *          然后通过用户名密码调用获取token接口, 才能得到token。連續 5 次嘗試後 15 分鐘內一律回帳密錯誤
	 * @param name 用户名
	 * @param pass 密码
	 */
	@Mapping("getToken")
	public JsonResult getToken(String name, String pass) {

		String nameKey = name == null ? "" : name.strip();
		List<String> ids = StrUtil.isEmpty(name) ? List.of()
				: sqlHelper.findListByQuery(new ConditionAndWrapper().eq(Admin::getName, name), Admin.class).stream().map(Admin::getId).toList();

		// 先計數再比對密碼，同時送出的請求才繞不過上限；每張表都要記
		boolean allowed = names.attempt(nameKey);
		for (String id : ids) {
			allowed &= accounts.attempt(id);
		}
		if (!allowed) {
			return renderError(m.get("loginStr.backError2")); // 用户名密码错误
		}

		// 用户名密码；沒有接口權限時回應與密碼錯相同
		Admin admin = adminService.login(name, pass);
		if (admin == null || !Boolean.TRUE.equals(admin.getApi())) {
			if (names.locked(nameKey) || ids.stream().anyMatch(accounts::locked)) {
				logger.warn("too many failed attempts, locked: {}", TokenAttemptLimiter.logName(name));
			}
			return renderError(m.get("loginStr.backError2")); // 用户名密码错误
		}
		names.reset(nameKey);
		accounts.reset(admin.getId());

		admin = adminService.makeToken(admin.getId());
		Map<String, Object> map = new HashMap<String, Object>();
		map.put("token", admin.getToken());
		map.put("tokenTimeout", admin.getTokenTimeout());
		return renderSuccess(map);
	}
}
