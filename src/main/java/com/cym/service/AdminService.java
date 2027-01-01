package com.cym.service;

import java.util.Collection;
import java.util.Collections;
import java.util.List;
import java.util.UUID;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.model.Admin;
import com.cym.model.AdminGroup;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.AuthUtils;
import com.cym.utils.EncodePassUtils;

import cn.hutool.core.util.StrUtil;

@Component
public class AdminService {
	@Inject
	SqlHelper sqlHelper;
	@Inject
	AuthUtils authUtils;
	@Inject
	CreditService creditService;

	public Admin login(String name, String pass) {
		if (StrUtil.isEmpty(name) || StrUtil.isEmpty(pass)) {
			return null;
		}

		List<Admin> admins = sqlHelper.findListByQuery(new ConditionAndWrapper().eq(Admin::getName, name), Admin.class);
		for (Admin admin : admins) {
			if (EncodePassUtils.matches(pass, admin.getPass())) {
				// 舊格式雜湊登入成功時升級為 bcrypt
				if (EncodePassUtils.needsUpgrade(admin.getPass())) {
					admin.setPass(EncodePassUtils.encode(pass));
					sqlHelper.updateById(admin);
				}
				return admin;
			}
		}

		// 帳號不存在時也跑一次比對，讓回應時間與帳號存在時相近
		if (admins.isEmpty()) {
			EncodePassUtils.matches(pass, EncodePassUtils.dummyHash());
		}
		return null;
	}

	/** 以輸入原值查帳號 id，條件與 login 相同（不去空白）；空或查無回 null */
	public String findIdByName(String name) {
		if (StrUtil.isEmpty(name)) {
			return null;
		}
		Admin admin = sqlHelper.findOneByQuery(new ConditionAndWrapper().eq(Admin::getName, name), Admin.class);
		return admin == null ? null : admin.getId();
	}

	public Admin getByAutoKey(String autoKey) {
		return sqlHelper.findOneByQuery(new ConditionAndWrapper().eq(Admin::getAutoKey, autoKey), Admin.class);
	}

	public Page search(Page page) {
		page = sqlHelper.findPage(page, Admin.class);

		return page;
	}

	/** 去掉前後空白後的管理員名稱；不是 1–64 字，或含控制字元、HTML 符號、引號、反斜線時回 null */
	public static String normalizeAdminName(String raw) {
		if (raw == null) {
			return null;
		}
		String name = raw.strip();
		int length = name.codePointCount(0, name.length());
		boolean valid = length >= 1 && length <= 64
				&& name.chars().noneMatch(c -> Character.isISOControl(c) || "<>\"'&\\".indexOf(c) >= 0);
		return valid ? name : null;
	}

	public static List<String> normalizeDeleteIds(Collection<String> ids) {
		return ids.stream().map(String::trim).filter(id -> !id.isEmpty()).distinct().toList();
	}

	/** 回傳阻擋整批刪除的訊息鍵；自己也是最後一個超管時，優先提示不能刪除自己。 */
	public String deleteBlockReason(Collection<String> ids, String currentAdminId) {
		List<String> targets = normalizeDeleteIds(ids);
		if (targets.contains(currentAdminId)) {
			return "adminStr.cannotDelSelf";
		}
		long total = sqlHelper.findCountByQuery(new ConditionAndWrapper().eq(Admin::getType, 0), Admin.class);
		long removing = targets.isEmpty() ? 0 : sqlHelper.findCountByQuery(new ConditionAndWrapper().eq(Admin::getType, 0)
				.in(Admin::getId, targets), Admin.class);
		return total - removing < 1 ? "adminStr.cannotDelLastSuper" : null;
	}

	public Long getCountByName(String name) {
		return sqlHelper.findCountByQuery(new ConditionAndWrapper().eq(Admin::getName, name), Admin.class);
	}

	public Long getCountByNameWithOutId(String name, String id) {
		return sqlHelper.findCountByQuery(new ConditionAndWrapper().eq(Admin::getName, name).ne(Admin::getId, id), Admin.class);
	}

	public Admin makeToken(String id) {
		String token = UUID.randomUUID().toString();
		Admin admin = new Admin();
		admin.setId(id);
		admin.setToken(token);
		admin.setTokenTimeout(System.currentTimeMillis() + 24 * 60 * 60 * 1000l); 
		sqlHelper.updateById(admin);

		return admin;
	}

	public Admin getByToken(String token) {
		Long time = System.currentTimeMillis();
		return sqlHelper.findOneByQuery(new ConditionAndWrapper().eq(Admin::getToken, token).gt(Admin::getTokenTimeout, time), Admin.class); 
	}

	public Admin getByCreditKey(String creditKey) {
		return creditService.findValidAdmin(creditKey);
	}

	public List<String> getGroupIds(String adminId) {

		return sqlHelper.findPropertiesByQuery(new ConditionAndWrapper().eq(AdminGroup::getAdminId, adminId), AdminGroup.class, AdminGroup::getGroupId);
	}

	public void addOver(Admin admin, String[] groupIds) {
		creditService.runWithRevocation(() -> {
			Admin adminOrg = sqlHelper.findById(admin.getId(), Admin.class);
			boolean typeChanged = adminOrg != null && admin.getType() != null && !admin.getType().equals(adminOrg.getType());
			sqlHelper.insertOrUpdate(admin);
			if (typeChanged) {
				creditService.revokeByAdmin(Collections.singletonList(admin.getId()));
			}

			sqlHelper.deleteByQuery(new ConditionAndWrapper().eq(AdminGroup::getAdminId, admin.getId()), AdminGroup.class);
			if (admin.getType() != null && admin.getType() == 1 && groupIds != null) {
				for (String id : groupIds) {
					AdminGroup adminGroup = new AdminGroup();
					adminGroup.setAdminId(admin.getId());
					adminGroup.setGroupId(id);
					sqlHelper.insert(adminGroup);
				}
			}
		});
	}

	public void changePassOver(Admin admin) {
		// 雜湊很慢，先算好再取鎖
		if (StrUtil.isNotEmpty(admin.getPass())) {
			admin.setPass(EncodePassUtils.encode(admin.getPass()));
		} else {
			admin.setPass(null);
		}

		creditService.runWithRevocation(() -> {
			if (admin.getAuth()) {
				Admin adminOrg = sqlHelper.findById(admin.getId(), Admin.class);
				if (StrUtil.isEmpty(adminOrg.getKey())) {
					admin.setKey(authUtils.makeKey());
				}
			} else {
				admin.setKey("");
			}

			sqlHelper.updateById(admin);
			// 只改兩步驗證時 pass 是 null，不作廢
			if (admin.getPass() != null) {
				creditService.revokeByAdmin(Collections.singletonList(admin.getId()));
			}
		});
	}

	/** 開啟兩步驗證；呼叫端要先確認帳號還在，否則 updateById 會新增一列。不動密碼，所以不作廢 creditKey */
	public void enableTotp(String id, String key) {
		updateTotp(id, true, key);
	}

	/** 關閉兩步驗證並清空金鑰；前提與 enableTotp 相同 */
	public void disableTotp(String id) {
		// updateById 會略過 null，要清空只能寫空字串
		updateTotp(id, false, "");
	}

	private void updateTotp(String id, boolean auth, String key) {
		Admin admin = new Admin();
		admin.setId(id);
		admin.setAuth(auth);
		admin.setKey(key);
		sqlHelper.updateById(admin);
	}

}
