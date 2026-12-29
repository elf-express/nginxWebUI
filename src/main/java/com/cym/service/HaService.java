package com.cym.service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.config.HomeConfig;
import com.cym.ext.HaConfig;
import com.cym.ext.HaHost;
import com.cym.ext.HaNic;
import com.cym.utils.IpMatch;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import cn.hutool.core.util.StrUtil;
import cn.hutool.crypto.digest.DigestUtil;

/** 主備：經 home/ha/ 的檔案和 keepalived 容器交換資料，檔案格式見 docker/keepalived/nwu-keepalived.sh（E-957） */
@Component
public class HaService {
	/** keepalived 容器每 10 秒寫一次 host.json，超過這個差距當成服務沒在執行 */
	static final long HOST_MAX_AGE_MS = 30_000;

	private static final Set<String> STATES = Set.of("MASTER", "BACKUP", "FAULT");
	/** 不用 hutool：它對不合格的 JSON 很寬鬆 */
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

	private static final String KEEPALIVED_SCRIPT = "/usr/local/bin/nwu-keepalived.sh";
	/** 值沒有引號直接寫進設定檔，只收不會改變語法的字元；15 是 Linux 網卡名的上限 */
	private static final String IFACE_REGEX = "[A-Za-z0-9_.-]{1,15}";
	/** keepalived 只用 auth_pass 的前 8 個字元 */
	private static final String AUTH_PASS_REGEX = "[A-Za-z0-9]{8}";

	@Inject
	HomeConfig homeConfig;

	public Path haDir() {
		return Path.of(homeConfig.home + "ha/");
	}

	/** 先寫同目錄的暫存檔再改名，keepalived 容器不會讀到寫一半的內容；失敗時目標維持原狀 */
	public void writeAtomic(Path target, String content) throws IOException {
		Files.createDirectories(target.toAbsolutePath().getParent());
		// 不用 createTempFile：它固定是 0600，另一個容器的使用者可能不同，會讀不到
		Path temp = Files.createFile(target.resolveSibling("." + target.getFileName() + "." + UUID.randomUUID() + ".tmp"));
		try {
			Files.writeString(temp, content, StandardCharsets.UTF_8);
			Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
		} catch (IOException | RuntimeException e) {
			try {
				Files.deleteIfExists(temp);
			} catch (IOException deleteFailure) {
				e.addSuppressed(deleteFailure);
			}
			throw e;
		}
	}

	/** 讀 host.json；不存在、不是完整的 JSON、欄位缺漏或型別不對都回 null。不檢查是否過期，見 {@link #isFresh} */
	public HaHost readHost() {
		JsonNode json = readJson("host.json");
		if (json == null || !json.path("time").isIntegralNumber() || !json.path("time").canConvertToLong()
				|| !json.path("interfaces").isArray()) {
			return null;
		}
		List<HaNic> interfaces = new ArrayList<>();
		for (JsonNode item : json.path("interfaces")) {
			HaNic nic = toNic(item);
			if (nic == null) {
				return null;
			}
			interfaces.add(nic);
		}
		return new HaHost(json.path("time").longValue(), interfaces);
	}

	/** 時間在未來代表有一邊的時鐘不準，差距同樣不能超過 30 秒 */
	public boolean isFresh(HaHost host, long now) {
		if (host == null) {
			return false;
		}
		long age = now - host.time();
		return age <= HOST_MAX_AGE_MS && age >= -HOST_MAX_AGE_MS;
	}

	/** keepalived 最近一次回報的狀態：MASTER、BACKUP 或 FAULT；沒有或讀不懂回 null */
	public String readState() {
		JsonNode json = readJson("state.json");
		// 不是字串時 textValue 回 null，而 Set.of 的 contains 不收 null
		String state = json == null ? null : json.path("state").textValue();
		return state != null && STATES.contains(state) ? state : null;
	}

	/** 和 vip 同網段的網卡，沒有回 null；expectIp 不是 null 時位址還要等於它。本機持有 VIP 時清單裡也有 VIP，要略過 */
	public HaNic nicFor(HaHost host, String vip, String expectIp) {
		if (host == null || host.interfaces() == null || !isIpv4(vip)) {
			return null;
		}
		for (HaNic nic : host.interfaces()) {
			if (isUsable(nic) && !nic.address().equals(vip) && (expectIp == null || nic.address().equals(expectIp))
					&& IpMatch.contains(nic.address() + "/" + nic.prefix(), vip)) {
				return nic;
			}
		}
		return null;
	}

	/** 產生 keepalived.conf；任何一個值不合格就丟 IllegalArgumentException，訊息只寫欄位名，不帶值（authPass 是密碼） */
	public String buildConf(HaConfig c) {
		boolean master = "master".equals(c.role());
		require(master || "backup".equals(c.role()), "role");
		require(isIpv4(c.vip()), "vip");
		require(isIpv4(c.peerIp()), "peerIp");
		require(isIpv4(c.selfIp()), "selfIp");
		require(c.iface() != null && c.iface().matches(IFACE_REGEX), "iface");
		require(c.prefix() != null && c.prefix() >= 1 && c.prefix() <= 32, "prefix");
		require(c.routerId() >= 1 && c.routerId() <= 255, "routerId");
		require(c.authPass() != null && c.authPass().matches(AUTH_PASS_REGEX), "authPass");
		// 兩邊都是 state BACKUP、都不設 nopreempt：由 priority 決定誰持有，主機恢復後 VIP 才會搬回
		return """
				global_defs {
				  router_id nwu_%s
				  script_user root
				  enable_script_security
				}
				vrrp_script chk_nwu {
				  script "%s check"
				  interval 2
				  fall 2
				  rise 2
				}
				vrrp_instance VI_1 {
				  state BACKUP
				  interface %s
				  virtual_router_id %s
				  priority %s
				  advert_int 1
				  unicast_src_ip %s
				  unicast_peer {
				    %s
				  }
				  authentication {
				    auth_type PASS
				    auth_pass %s
				  }
				  virtual_ipaddress {
				    %s/%s dev %s
				  }
				  track_script {
				    chk_nwu
				  }
				  notify "%s notify %s"
				}
				""".formatted(c.role(), KEEPALIVED_SCRIPT, c.iface(), c.routerId(), master ? 150 : 100, c.selfIp(), c.peerIp(),
				c.authPass(), c.vip(), c.prefix(), c.iface(), KEEPALIVED_SCRIPT, confVersion(c.vip(), c.selfIp()));
	}

	/** 寫在 notify 命令裡的版本，keepalived 容器用它查出回呼屬於哪一組 VIP 與本機位址（address 是 selfIp） */
	public static String confVersion(String vip, String address) {
		// 要有分隔：1.1.1.1 接 21.1.1.1 和 1.1.1.12 接 1.1.1.1 直接相連是同一串
		return DigestUtil.sha256Hex(vip + "|" + address).substring(0, 12);
	}

	private static void require(boolean valid, String field) {
		if (!valid) {
			throw new IllegalArgumentException("invalid ha config: " + field);
		}
	}

	/** 遮罩 0 會把任何 VIP 都當成同網段，不採用 */
	private static boolean isUsable(HaNic nic) {
		return nic != null && StrUtil.isNotBlank(nic.name()) && isIpv4(nic.address()) && nic.prefix() >= 1 && nic.prefix() <= 32;
	}

	/** 只認 IPv4 字面值，不做 DNS 查詢；IpMatch 會先去掉前後空白，這裡不接受，否則和 VIP 的字串比對會失準 */
	private static boolean isIpv4(String s) {
		return s != null && s.equals(s.trim()) && s.indexOf(':') < 0 && IpMatch.isSingleIp(s);
	}

	private static HaNic toNic(JsonNode item) {
		JsonNode name = item.path("name");
		JsonNode address = item.path("address");
		JsonNode prefix = item.path("prefix");
		if (!name.isTextual() || !address.isTextual() || !prefix.isIntegralNumber() || !prefix.canConvertToInt()) {
			return null;
		}
		return new HaNic(name.textValue(), address.textValue(), prefix.intValue());
	}

	/** 讀 home/ha/ 裡的 JSON；不存在、讀不到或不是完整的 JSON 回 null */
	private JsonNode readJson(String name) {
		try {
			return JSON.readTree(Files.readString(haDir().resolve(name), StandardCharsets.UTF_8));
		} catch (IOException e) {
			return null;
		}
	}
}
