package com.cym.config;

import java.util.List;

import com.cym.service.SettingService;
import cn.hutool.core.util.StrUtil;

public final class SsoReconfirmMigration {
	public static final String GATE = "ssoReconfirm20261215";
	public static final String NEEDS_RESAVE = "sso_needsResave";
	static final List<String> KEYS = List.of("sso_codeUrl", "sso_tokenUrl", "sso_userinfoUrl",
			"sso_jsonpath", "sso_clientID", "sso_clientSecret", "sso_callbackUrl");

	private SsoReconfirmMigration() {}

	public static boolean run(SettingService settings) {
		if ("1".equals(settings.get(GATE))) return false;

		boolean marked = KEYS.stream().map(settings::get).anyMatch(StrUtil::isNotBlank);
		if (marked) settings.set(NEEDS_RESAVE, "1");
		settings.set(GATE, "1");
		return marked;
	}
}
