package com.cym.service;

import java.util.function.LongSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.model.Admin;
import com.cym.model.Credit;
import com.cym.sqlhelper.bean.Update;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;

import cn.hutool.core.lang.UUID;
import cn.hutool.core.util.StrUtil;

@Component
public class CreditService {
	/** creditKey 有效期 7 天 */
	static final long TTL_MILLIS = 7L * 24 * 60 * 60 * 1000;

	@Inject
	SqlHelper sqlHelper;

	/** 測試換成固定時間 */
	LongSupplier clock = System::currentTimeMillis;

	public String make(String adminId) {
		Credit credit = new Credit();
		credit.setKey(UUID.randomUUID().toString());
		credit.setAdminId(adminId); 
		credit.setExpireTime(clock.getAsLong() + TTL_MILLIS);
		sqlHelper.insertOrUpdate(credit);
		
		return credit.getKey();
	}

	public boolean check(String key) {
		return findValidAdmin(key) != null;
	}

	/** key 存在、未過期且核發的帳號還在才有效，回傳該帳號；否則回 null */
	public Admin findValidAdmin(String key) {
		if (StrUtil.isEmpty(key)) {
			return null;
		}

		Credit credit = sqlHelper.findOneByQuery(new ConditionAndWrapper().eq("key", key), Credit.class);
		if (credit == null || credit.getExpireTime() == null || credit.getExpireTime() <= clock.getAsLong()) {
			return null;
		}
		return sqlHelper.findById(credit.getAdminId(), Admin.class);
	}

	/** 刪除已過期的 key；沒有到期時間的留給啟動時補期限 */
	public void deleteExpired() {
		sqlHelper.deleteByQuery(new ConditionAndWrapper().lt("expireTime", clock.getAsLong()), Credit.class);
	}

	/** 沒有到期時間的 key 補成 startTime 起算 7 天；已有到期時間的不動，重複執行不會延長 */
	public void fillMissingExpiry(long startTime) {
		sqlHelper.updateMulti(new ConditionAndWrapper().isNull("expireTime"), new Update().set("expireTime", startTime + TTL_MILLIS), Credit.class);
	}
}
