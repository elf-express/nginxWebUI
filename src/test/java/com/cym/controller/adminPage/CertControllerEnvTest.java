package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.config.HomeConfig;
import com.cym.model.Cert;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** E-617：沒有值的金鑰不放進 acme.sh 的環境變數，不再出現字串 null（D-CE28）。 */
class CertControllerEnvTest {
	private static final String HOME = "HOME=/home fixture/";
	/** 服務商 → 環境變數名稱與憑證欄位 */
	private static final Map<String, List<String[]>> PROVIDERS = Map.of(
			"ali", vars("Ali_Key", "aliKey", "Ali_Secret", "aliSecret"),
			"dp", vars("DP_Id", "dpId", "DP_Key", "dpKey"),
			"tencent", vars("Tencent_SecretId", "tencentSecretId", "Tencent_SecretKey", "tencentSecretKey"),
			"aws", vars("AWS_ACCESS_KEY_ID", "awsAccessKeyId", "AWS_SECRET_ACCESS_KEY", "awsSecretAccessKey"),
			"ipv64", vars("IPv64_Token", "ipv64Token"),
			"cf", vars("CF_Email", "cfEmail", "CF_Key", "cfKey"),
			"cfToken", vars("CF_Token", "cfToken", "CF_Account_ID", "cfAccountId", "CF_Zone_ID", "cfZoneId"),
			"gd", vars("GD_Key", "gdKey", "GD_Secret", "gdSecret"),
			"hw", vars("HUAWEICLOUD_Username", "hwUsername", "HUAWEICLOUD_Password", "hwPassword",
					"HUAWEICLOUD_DomainName", "hwDomainName"));

	private final SettingService settings = new SettingService();
	private final CertController controller = new CertController();

	private static List<String[]> vars(String... pairs) {
		List<String[]> list = new ArrayList<>();
		for (int i = 0; i < pairs.length; i += 2) {
			list.add(new String[] { pairs[i], pairs[i + 1] });
		}
		return list;
	}

	@BeforeEach
	void setUp() {
		HomeConfig config = new HomeConfig();
		config.home = "/home fixture/";
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		controller.settingService = settings;
		ReflectUtil.setFieldValue(controller, "homeConfig", config);
	}

	private static Cert provider(String dnsType) {
		Cert cert = new Cert();
		cert.setType(0);
		cert.setDnsType(dnsType);
		return cert;
	}

	@Test
	void nullSecretOmitted() {
		Cert cert = provider("ali");
		cert.setAliKey("k");
		assertEquals(List.of(HOME, "Ali_Key=k"), List.of(controller.getEnv(cert)));
	}

	@Test
	void everyProviderOmitsNulls() {
		assertEquals(9, PROVIDERS.size());
		for (String dnsType : PROVIDERS.keySet()) {
			assertEquals(List.of(HOME), List.of(controller.getEnv(provider(dnsType))), dnsType);
		}
	}

	/** 有值時每個變數都照欄位帶出；空字串照舊放入，只有 CF_Account_ID、CF_Zone_ID 空白時不放 */
	@Test
	void everyProviderKeepsValues() {
		PROVIDERS.forEach((dnsType, vars) -> {
			Cert filled = provider(dnsType);
			Cert empty = provider(dnsType);
			List<String> expected = new ArrayList<>(List.of(HOME));
			List<String> expectedEmpty = new ArrayList<>(List.of(HOME));
			for (String[] var : vars) {
				ReflectUtil.setFieldValue(filled, var[1], "v-" + var[1]);
				ReflectUtil.setFieldValue(empty, var[1], "");
				expected.add(var[0] + "=v-" + var[1]);
				if (!List.of("CF_Account_ID", "CF_Zone_ID").contains(var[0])) {
					expectedEmpty.add(var[0] + "=");
				}
			}
			assertEquals(expected, List.of(controller.getEnv(filled)), dnsType);
			assertEquals(expectedEmpty, List.of(controller.getEnv(empty)), dnsType);
		});
	}

	@Test
	void acmeDnsNullSettingsOmitted() {
		Cert cert = new Cert();
		cert.setType(2);
		assertEquals(List.of(HOME, "ACMEDNS_BASE_URL=http://auth.nginxwebui.cn"), List.of(controller.getEnv(cert)));
		settings.set("username", "u");
		settings.set("password", "p");
		settings.set("subdomain", "s");
		assertTrue(List.of(controller.getEnv(cert))
				.containsAll(List.of("ACMEDNS_USERNAME=u", "ACMEDNS_PASSWORD=p", "ACMEDNS_SUBDOMAIN=s")));
	}
}
