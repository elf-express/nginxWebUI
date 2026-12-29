package com.cym.service;

import java.util.ArrayList;
import java.util.Collection;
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

	/** 換新後舊 key 再保留 2 小時，讓進行中的請求與還沒讀到新 key 的 session 不出錯 */
	static final long REPLACED_GRACE_MILLIS = 7200000;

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

	/**
	 * 在作廢鎖內確認剛驗過的密碼雜湊仍是已存的那一個才發 key；帳號已刪除或密碼已改就回 null、不寫資料。
	 * 驗密碼與發 key 之間改了密碼時，少了這一步，key 會在作廢之後才寫入。
	 */
	public synchronized String makeIfPassUnchanged(String adminId, String verifiedPassHash) {
		Admin admin = sqlHelper.findById(adminId, Admin.class);
		if (admin == null || StrUtil.isEmpty(verifiedPassHash) || !verifiedPassHash.equals(admin.getPass())) {
			return null;
		}
		return make(adminId);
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

	/**
	 * 以有效的 key 換一把新的 7 天 key；無效回 null、不改資料。
	 * 主控端沒收到回應時會拿舊 key 再換一次，所以已換過且新 key 仍有效就回同一把。
	 */
	public synchronized String renew(String oldKey) {
		if (findValidAdmin(oldKey) == null) {
			return null;
		}
		ConditionAndWrapper byOldKey = new ConditionAndWrapper().eq("key", oldKey);
		Credit old = sqlHelper.findOneByQuery(byOldKey, Credit.class);
		if (old == null) {
			return null;
		}
		if (findValidAdmin(old.getReplacedBy()) != null) {
			return old.getReplacedBy();
		}

		String newKey = make(old.getAdminId());
		long expireTime = Math.min(old.getExpireTime(), clock.getAsLong() + REPLACED_GRACE_MILLIS);
		// 不用 updateById：舊列剛好被刪掉時它會改成新增，讓已作廢的 key 復活
		sqlHelper.updateMulti(byOldKey, new Update().set("replacedBy", newKey).set("expireTime", expireTime), Credit.class);
		return newKey;
	}

	/**
	 * 作廢這些帳號的全部 key。要在帳號的變更寫入之後才呼叫；
	 * 與 renew 同步，否則換到一半的新 key 會在刪除之後才存進去。
	 */
	public synchronized void revokeByAdmin(Collection<String> adminIds) {
		if (adminIds == null || adminIds.isEmpty()) {
			return;
		}
		// ConditionWrapper 只把 List 展開成 IN 的多個參數
		sqlHelper.deleteByQuery(new ConditionAndWrapper().in("adminId", new ArrayList<>(adminIds)), Credit.class);
	}

	/**
	 * 帳號變更與作廢 key 要一起成功或一起復原時用：work 在同一個交易裡執行，鎖到提交之後才放。
	 * 先取鎖再開交易，與 renew 的順序相同，否則兩邊會互等。
	 */
	public synchronized void runWithRevocation(Runnable work) {
		sqlHelper.runInTx(work);
	}

	/** 作廢全部帳號的 key */
	public synchronized void revokeAll() {
		sqlHelper.deleteByQuery(null, Credit.class);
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
