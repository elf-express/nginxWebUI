package com.cym.model;

import com.cym.sqlhelper.bean.BaseModel;
import com.cym.sqlhelper.config.Table;

@Table
public class Credit extends BaseModel {
	/**
	 * 远程调用token
	 */
	String key;

	String adminId;

	/** 到期時間（epoch 毫秒）；null＝還沒補，啟動時由 CreditService.fillMissingExpiry 補上 */
	Long expireTime;

	/** 換新後的新 key；未換新為 null */
	String replacedBy;

	public Long getExpireTime() {
		return expireTime;
	}

	public void setExpireTime(Long expireTime) {
		this.expireTime = expireTime;
	}

	public String getReplacedBy() {
		return replacedBy;
	}

	public void setReplacedBy(String replacedBy) {
		this.replacedBy = replacedBy;
	}

	public String getAdminId() {
		return adminId;
	}

	public void setAdminId(String adminId) {
		this.adminId = adminId;
	}

	public String getKey() {
		return key;
	}

	public void setKey(String key) {
		this.key = key;
	}


}
