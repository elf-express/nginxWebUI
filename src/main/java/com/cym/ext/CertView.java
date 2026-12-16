package com.cym.ext;

import java.util.List;

import com.cym.model.Cert;

import cn.hutool.core.util.StrUtil;

/**
 * 回傳給前端的憑證資料：只含照原值欄位與「是否已設定」旗標，不含任何 DNS provider 金鑰明文。
 */
public final class CertView {
	/** 不得出現在本類別欄位或 getter 名稱中的金鑰欄位（順序同 Spec 機密欄位表）。 */
	public static final List<String> SECRET_FIELDS = List.of(
			"aliKey", "aliSecret", "dpId", "dpKey", "tencentSecretId", "tencentSecretKey",
			"cfEmail", "cfKey", "cfToken", "gdKey", "gdSecret", "hwUsername", "hwPassword",
			"hwDomainName", "awsAccessKeyId", "awsSecretAccessKey", "ipv64Token");

	private final String id;
	private final Long createTime;
	private final Long updateTime;
	private final String domain;
	private final String pem;
	private final String key;
	private final Integer type;
	private final String encryption;
	private final Long makeTime;
	private final Long endTime;
	private final Integer autoRenew;
	private final String dnsType;
	private final String cfAccountId;
	private final String cfZoneId;

	private final Boolean aliKeySet;
	private final Boolean aliSecretSet;
	private final Boolean dpIdSet;
	private final Boolean dpKeySet;
	private final Boolean tencentSecretIdSet;
	private final Boolean tencentSecretKeySet;
	private final Boolean cfEmailSet;
	private final Boolean cfKeySet;
	private final Boolean cfTokenSet;
	private final Boolean gdKeySet;
	private final Boolean gdSecretSet;
	private final Boolean hwUsernameSet;
	private final Boolean hwPasswordSet;
	private final Boolean hwDomainNameSet;
	private final Boolean awsAccessKeyIdSet;
	private final Boolean awsSecretAccessKeySet;
	private final Boolean ipv64TokenSet;

	private CertView(Cert cert) {
		this.id = cert.getId();
		this.createTime = cert.getCreateTime();
		this.updateTime = cert.getUpdateTime();
		this.domain = cert.getDomain();
		this.pem = cert.getPem();
		this.key = cert.getKey();
		this.type = cert.getType();
		this.encryption = cert.getEncryption();
		this.makeTime = cert.getMakeTime();
		this.endTime = cert.getEndTime();
		this.autoRenew = cert.getAutoRenew();
		this.dnsType = cert.getDnsType();
		this.cfAccountId = cert.getCfAccountId();
		this.cfZoneId = cert.getCfZoneId();

		this.aliKeySet = StrUtil.isNotBlank(cert.getAliKey());
		this.aliSecretSet = StrUtil.isNotBlank(cert.getAliSecret());
		this.dpIdSet = StrUtil.isNotBlank(cert.getDpId());
		this.dpKeySet = StrUtil.isNotBlank(cert.getDpKey());
		this.tencentSecretIdSet = StrUtil.isNotBlank(cert.getTencentSecretId());
		this.tencentSecretKeySet = StrUtil.isNotBlank(cert.getTencentSecretKey());
		this.cfEmailSet = StrUtil.isNotBlank(cert.getCfEmail());
		this.cfKeySet = StrUtil.isNotBlank(cert.getCfKey());
		this.cfTokenSet = StrUtil.isNotBlank(cert.getCfToken());
		this.gdKeySet = StrUtil.isNotBlank(cert.getGdKey());
		this.gdSecretSet = StrUtil.isNotBlank(cert.getGdSecret());
		this.hwUsernameSet = StrUtil.isNotBlank(cert.getHwUsername());
		this.hwPasswordSet = StrUtil.isNotBlank(cert.getHwPassword());
		this.hwDomainNameSet = StrUtil.isNotBlank(cert.getHwDomainName());
		this.awsAccessKeyIdSet = StrUtil.isNotBlank(cert.getAwsAccessKeyId());
		this.awsSecretAccessKeySet = StrUtil.isNotBlank(cert.getAwsSecretAccessKey());
		this.ipv64TokenSet = StrUtil.isNotBlank(cert.getIpv64Token());
	}

	public static CertView of(Cert cert) {
		return cert == null ? null : new CertView(cert);
	}

	public String getId() {
		return id;
	}

	public Long getCreateTime() {
		return createTime;
	}

	public Long getUpdateTime() {
		return updateTime;
	}

	public String getDomain() {
		return domain;
	}

	public String getPem() {
		return pem;
	}

	public String getKey() {
		return key;
	}

	public Integer getType() {
		return type;
	}

	public String getEncryption() {
		return encryption;
	}

	public Long getMakeTime() {
		return makeTime;
	}

	public Long getEndTime() {
		return endTime;
	}

	public Integer getAutoRenew() {
		return autoRenew;
	}

	public String getDnsType() {
		return dnsType;
	}

	public String getCfAccountId() {
		return cfAccountId;
	}

	public String getCfZoneId() {
		return cfZoneId;
	}

	public Boolean getAliKeySet() {
		return aliKeySet;
	}

	public Boolean getAliSecretSet() {
		return aliSecretSet;
	}

	public Boolean getDpIdSet() {
		return dpIdSet;
	}

	public Boolean getDpKeySet() {
		return dpKeySet;
	}

	public Boolean getTencentSecretIdSet() {
		return tencentSecretIdSet;
	}

	public Boolean getTencentSecretKeySet() {
		return tencentSecretKeySet;
	}

	public Boolean getCfEmailSet() {
		return cfEmailSet;
	}

	public Boolean getCfKeySet() {
		return cfKeySet;
	}

	public Boolean getCfTokenSet() {
		return cfTokenSet;
	}

	public Boolean getGdKeySet() {
		return gdKeySet;
	}

	public Boolean getGdSecretSet() {
		return gdSecretSet;
	}

	public Boolean getHwUsernameSet() {
		return hwUsernameSet;
	}

	public Boolean getHwPasswordSet() {
		return hwPasswordSet;
	}

	public Boolean getHwDomainNameSet() {
		return hwDomainNameSet;
	}

	public Boolean getAwsAccessKeyIdSet() {
		return awsAccessKeyIdSet;
	}

	public Boolean getAwsSecretAccessKeySet() {
		return awsSecretAccessKeySet;
	}

	public Boolean getIpv64TokenSet() {
		return ipv64TokenSet;
	}
}
