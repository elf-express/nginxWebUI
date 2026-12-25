package com.cym.service;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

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

	
	public String make(String adminId) {
		Credit credit = new Credit();
		credit.setKey(UUID.randomUUID().toString());
		credit.setAdminId(adminId); 
		sqlHelper.insertOrUpdate(credit);
		
		return credit.getKey();
	}

	public boolean check(String key) {
		if(StrUtil.isEmpty(key)) {
			return false;
		}
		
		Credit credit = sqlHelper.findOneByQuery(new ConditionAndWrapper().eq("key", key), Credit.class);

		if (credit == null) {
			return false;
		} else {
			return true;
		}
	}

	/** 沒有到期時間的 key 補成 startTime 起算 7 天；已有到期時間的不動，重複執行不會延長 */
	public void fillMissingExpiry(long startTime) {
		sqlHelper.updateMulti(new ConditionAndWrapper().isNull("expireTime"), new Update().set("expireTime", startTime + TTL_MILLIS), Credit.class);
	}
}
