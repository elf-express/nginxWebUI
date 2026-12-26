package com.cym.service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.Admin;
import com.cym.model.Group;
import com.cym.model.Remote;
import com.cym.sqlhelper.bean.Update;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.ConditionOrWrapper;
import com.cym.sqlhelper.utils.SqlHelper;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.exceptions.ExceptionUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;
import cn.hutool.http.HttpUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

@Component
public class RemoteService {
	/** 主控端換新節點 creditKey 的間隔 */
	public static final long CREDIT_RENEW_INTERVAL_MILLIS = 86400000L;
	/** 換新請求的逾時 */
	public static final int CREDIT_RENEW_TIMEOUT_MILLIS = 3000;

	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	SqlHelper sqlHelper;
	@Inject
	AdminService adminService;

	public static String nodeUrl(Remote remote, String path) {
		return remote.getProtocol() + "://" + remote.getIp() + ":" + remote.getPort() + path;
	}

	public static Map<String, Object> creditForm(Remote remote) {
		Map<String, Object> form = new HashMap<>();
		form.put("creditKey", remote.getCreditKey());
		return form;
	}

	public void getCreditKey(Remote remote, String code, String auth) {
		getCreditKey(remote, code, auth, null);
	}

	public void getCreditKey(Remote remote, String code, String auth, String codeId) {
		Map<String, Object> paramMap = new HashMap<String, Object>();

		paramMap.put("name", Base64.encode(Base64.encode(remote.getName())));
		paramMap.put("pass", Base64.encode(Base64.encode(remote.getPass())));
		paramMap.put("code", Base64.encode(Base64.encode(code)));
		paramMap.put("auth", auth);
		if (StrUtil.isNotEmpty(codeId)) {
			paramMap.put("codeId", codeId);
		}
		try {
			String rs = HttpUtil.post(remote.getProtocol() + "://" + remote.getIp() + ":" + remote.getPort() + "/adminPage/login/getCredit", paramMap, 2000);

			if (StrUtil.isNotEmpty(rs)) {
				JSONObject jsonObject = new JSONObject(rs);
				if (jsonObject.getBool("success")) {
					remote.setSystem(jsonObject.getJSONObject("obj").getStr("system"));
					remote.setCreditKey(jsonObject.getJSONObject("obj").getStr("creditKey"));
				}
			}
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
		}

	}

	/** 換新所有到期該換的節點 creditKey；每個節點各自處理，一個失敗不影響其他 */
	public void renewCreditKeys(long now) {
		for (Remote remote : sqlHelper.findAll(Remote.class)) {
			if (!needRenew(remote, now)) {
				continue;
			}
			try {
				renewCreditKey(remote, now);
			} catch (Exception e) {
				// 只記例外類別：訊息可能帶有回應內容，裡面有 key
				logRenewFailure(remote, ExceptionUtil.getRootCause(e).getClass().getSimpleName());
			}
		}
	}

	/** 沒換過、滿間隔，或上次時間晚於現在（時鐘回撥）；資料庫裡的 type 是 null，不能拿來篩 */
	private static boolean needRenew(Remote remote, long now) {
		if (StrUtil.isEmpty(remote.getCreditKey())) {
			return false;
		}
		Long last = remote.getCreditRenewTime();
		return last == null || last > now || now - last >= CREDIT_RENEW_INTERVAL_MILLIS;
	}

	/** 以手上的 key 向節點換一把新的；連線失敗、逾時或無法解析時丟例外，資料不變 */
	void renewCreditKey(Remote remote, long now) {
		int status;
		String body;
		try (HttpResponse response = HttpRequest.post(nodeUrl(remote, "/adminPage/login/renewCredit")).form(creditForm(remote))
				.timeout(CREDIT_RENEW_TIMEOUT_MILLIS).setMaxRedirectCount(0).execute()) {
			status = response.getStatus();
			body = response.body();
		}

		if (status == 404) {
			// 舊版節點沒有這個端點：保留原 key，隔一個間隔再試
			saveRenewResult(remote, null, now);
			logRenewFailure(remote, "HTTP 404");
			return;
		}
		if (status != 200) {
			logRenewFailure(remote, "HTTP " + status);
			return;
		}
		// 先確認是 JSON 物件，hutool 會把「<」開頭的內容當 XML 解析
		if (!JSONUtil.isTypeJSONObject(body)) {
			logRenewFailure(remote, "not JSON");
			return;
		}
		JSONObject json = new JSONObject(body);
		Object success = json.get("success");
		if (Boolean.FALSE.equals(success)) {
			saveRenewResult(remote, null, now);
			logRenewFailure(remote, "rejected");
			return;
		}
		if (Boolean.TRUE.equals(success) && json.get("obj") instanceof JSONObject obj
				&& obj.get("creditKey") instanceof String key && StrUtil.isNotEmpty(key)) {
			saveRenewResult(remote, key, now);
			return;
		}
		logRenewFailure(remote, "no usable key");
	}

	/** 只更新換新的兩欄；條件帶原本的 key，換新途中管理者重新授權存進的 key 才不會被蓋掉 */
	private void saveRenewResult(Remote remote, String newKey, long now) {
		Update update = new Update().set("creditRenewTime", now);
		if (newKey != null) {
			update.set("creditKey", newKey);
		}
		sqlHelper.updateMulti(new ConditionAndWrapper().eq("id", remote.getId()).eq("creditKey", remote.getCreditKey()), update, Remote.class);
	}

	private void logRenewFailure(Remote remote, String reason) {
		logger.info("renew creditKey failed: {}:{} {}", remote.getIp(), remote.getPort(), reason);
	}

	public List<Remote> getListByParent(String parentId) {
		ConditionAndWrapper conditionAndWrapper = new ConditionAndWrapper();
		if (StrUtil.isEmpty(parentId)) {
			conditionAndWrapper.and(new ConditionOrWrapper().eq("parentId", "").isNull("parentId"));
		} else {
			conditionAndWrapper.eq("parentId", parentId);
		}

		return sqlHelper.findListByQuery(conditionAndWrapper, Remote.class);
	}

	public List<Remote> getMonitorRemoteList() {
		return sqlHelper.findListByQuery(new ConditionAndWrapper().eq("monitor", 1), Remote.class);
	}

	public boolean hasSame(Remote remote) {
		Long count = 0l;
		if (StrUtil.isEmpty(remote.getId())) {
			count = sqlHelper.findCountByQuery(new ConditionAndWrapper().eq("ip", remote.getIp()).eq("port", remote.getPort()), Remote.class);
		} else {
			count = sqlHelper.findCountByQuery(new ConditionAndWrapper().eq("ip", remote.getIp()).eq("port", remote.getPort()).ne("id", remote.getId()), Remote.class);
		}

		if (count > 0) {
			return true;
		} else {
			return false;
		}
	}

	public List<Group> getGroupByAdmin(Admin admin) {
		if (admin.getType() == 0) {
			return sqlHelper.findAll(Group.class);
		} else {
			List<String> groupIds = adminService.getGroupIds(admin.getId());
			return sqlHelper.findListByIds(groupIds, Group.class);
		}

	}

	public static boolean isSuperAdmin(Admin admin) {
		return admin != null && admin.getType() != null && admin.getType() == 0;
	}

	/** 帳號可存取的節點：超級管理員為全部節點；受限帳號只有被指派群組內的節點，未分組節點不含在內 */
	public List<Remote> getRemoteByAdmin(Admin admin) {
		if (admin == null) {
			return new ArrayList<>();
		}
		if (isSuperAdmin(admin)) {
			return sqlHelper.findAll(Remote.class);
		}
		List<String> groupIds = adminService.getGroupIds(admin.getId());
		if (groupIds == null || groupIds.isEmpty()) {
			return new ArrayList<>();
		}
		return sqlHelper.findListByQuery(new ConditionAndWrapper().in("parentId", groupIds), Remote.class);
	}

	/** 帳號能否存取這個節點（依節點的 parentId 判斷）；沒有帳號或節點時一律為否 */
	public boolean canAccess(Admin admin, Remote remote) {
		return canAccess(admin, remote, null);
	}

	/** 建樹時可傳入同一帳號在本次請求已查得的群組 ID，null 則按需查詢。 */
	public boolean canAccess(Admin admin, Remote remote, Set<String> assigned) {
		if (admin == null || remote == null) {
			return false;
		}
		if (isSuperAdmin(admin)) {
			return true;
		}
		if (StrUtil.isEmpty(remote.getParentId())) {
			return false;
		}
		if (assigned != null) {
			return assigned.contains(remote.getParentId());
		}
		List<String> groupIds = adminService.getGroupIds(admin.getId());
		return groupIds != null && groupIds.contains(remote.getParentId());
	}

	/** 帳號能否讀取這個群組：超級管理員為全部群組；受限帳號只有被指派的群組；沒有帳號時一律為否 */
	public boolean canReadGroup(Admin admin, String groupId) {
		if (admin == null) {
			return false;
		}
		if (isSuperAdmin(admin)) {
			return true;
		}
		if (StrUtil.isEmpty(groupId)) {
			return false;
		}
		List<String> groupIds = adminService.getGroupIds(admin.getId());
		return groupIds != null && groupIds.contains(groupId);
	}

	/** 帳號能否新增、修改、刪除群組：只有超級管理員 */
	public boolean canManageGroups(Admin admin) {
		return isSuperAdmin(admin);
	}

}
