package com.cym.service;

import java.io.IOException;
import java.net.URL;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.DenyAllow;
import com.cym.model.Server;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.OutboundUrlGuard;

import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;

@Component
public class DenyAllowService {
	/** 抓取來源 URL 時最多跟幾次轉址 */
	public static final int MAX_REDIRECTS = 5;

	Logger logger = LoggerFactory.getLogger(DenyAllowService.class);

	@Inject
	SqlHelper sqlHelper;

	public Page search(Page page) {
		page = sqlHelper.findPage(page, DenyAllow.class);

		return page;
	}

	/**
	 * 檢查 csv 字串（"id1,id2,id3"）內是否包含目標 id。供 server.denyId / allowId 多選 CSV
	 * 後、controller 計算 usedBy 與 conf 生成端比對使用。
	 */
	public static boolean csvContainsId(String csv, String id) {
		if (csv == null || csv.isEmpty() || id == null) {
			return false;
		}
		for (String s : csv.split(",")) {
			if (id.equals(s.trim())) {
				return true;
			}
		}
		return false;
	}

	/**
	 * 預設惡意 IP 黑名單(seed-on-empty:InitConfig 首次啟動播種,使用者可自行刪改)。
	 * ip 先空,播種後由 InitConfig 非同步首抓 + ScheduleTask 每日排程更新;
	 * fetchTime 錯開避免同一分鐘齊發。來源皆為純文字 IP/CIDR 清單,parser(fetchAndUpdate)可解析。
	 */
	public static List<DenyAllow> defaultBlocklistRules() {
		String[][] defs = {
				{ "Spamhaus DROP", "https://www.spamhaus.org/drop/drop.txt", "03:10" },
				{ "Blocklist.de All", "https://lists.blocklist.de/lists/all.txt", "03:20" },
				{ "ET Compromised IPs", "https://rules.emergingthreats.net/blockrules/compromised-ips.txt", "03:30" },
				{ "CINS Army Bad Guys", "https://cinsscore.com/list/ci-badguys.txt", "03:40" },
				{ "Feodo Tracker Botnet C2", "https://feodotracker.abuse.ch/downloads/ipblocklist.txt", "03:50" },
				{ "GreenSnow", "https://blocklist.greensnow.co/greensnow.txt", "04:00" },
		};
		List<DenyAllow> rules = new ArrayList<>();
		for (String[] d : defs) {
			DenyAllow da = new DenyAllow();
			da.setName(d[0]);
			da.setSourceUrl(d[1]);
			da.setFetchTime(d[2]);
			da.setType("deny");
			rules.add(da);
		}
		return rules;
	}

	/** 依 type 取全部(非分頁),供引用端下拉。 */
	public List<DenyAllow> listByType(String type) {
		return sqlHelper.findListByQuery(new ConditionAndWrapper().eq("type", type), DenyAllow.class);
	}

	/**
	 * 反查引用決定 type(純函式):被任一 allowId(server / http global / stream global)引用且未被 denyId 引用 → allow;
	 * 否則(含被 denyId 引用、矛盾同時被兩者引用、未被引用)→ deny。
	 */
	public static String resolveTypeByReference(String daId, List<Server> servers,
			String httpDenyId, String httpAllowId, String streamDenyId, String streamAllowId) {
		boolean referencedByDeny = csvContainsId(httpDenyId, daId) || csvContainsId(streamDenyId, daId);
		boolean referencedByAllow = csvContainsId(httpAllowId, daId) || csvContainsId(streamAllowId, daId);
		if (servers != null) {
			for (Server s : servers) {
				if (csvContainsId(s.getDenyId(), daId)) {
					referencedByDeny = true;
				}
				if (csvContainsId(s.getAllowId(), daId)) {
					referencedByAllow = true;
				}
			}
		}
		if (referencedByAllow && !referencedByDeny) {
			return "allow";
		}
		return "deny";
	}

	/**
	 * 存檔前黑白衝突檢查:回傳此名單中「已存在於另一 type 名單」的 IP 清單(空=無衝突)。
	 * type=deny 時查所有 allow 名單、反之亦然;排除自己(同 id)。
	 */
	public List<String> findConflictIps(DenyAllow da, String type) {
		List<String> conflicts = new java.util.ArrayList<>();
		if (da == null || StrUtil.isBlank(da.getIp()) || StrUtil.isBlank(type)) {
			return conflicts;
		}
		String otherType = "deny".equals(type) ? "allow" : "deny";
		List<DenyAllow> others = sqlHelper.findListByQuery(new ConditionAndWrapper().eq("type", otherType), DenyAllow.class);
		LinkedHashSet<String> otherIps = new LinkedHashSet<>();
		for (DenyAllow o : others) {
			if (da.getId() != null && da.getId().equals(o.getId())) {
				continue;
			}
			if (StrUtil.isNotBlank(o.getIp())) {
				for (String ip : o.getIp().split("\n")) {
					otherIps.add(ip.trim());
				}
			}
		}
		for (String ip : da.getIp().split("\n")) {
			if (otherIps.contains(ip.trim())) {
				conflicts.add(ip.trim());
			}
		}
		return conflicts;
	}

	public void removeSame(DenyAllow denyAllow) {
		if (StrUtil.isNotEmpty(denyAllow.getIp())) {
			LinkedHashSet<String> set = new LinkedHashSet<String>();

			String[] ips = denyAllow.getIp().split("\n");

			for (String ip : ips) {
				set.add(ip.trim());
			}

			denyAllow.setIp(StrUtil.join("\n", set));
		}
	}

	/** 來源 URL 可不可以連：只收 http／https，且不指向 link-local、metadata 等位址 */
	public static boolean sourceUrlAllowed(String url) {
		return OutboundUrlGuard.check(url, OutboundUrlGuard.Parser.URL) == OutboundUrlGuard.Verdict.OK;
	}

	/** 送出一次請求，不跟轉址；帶 UA（部分 CDN / Cloudflare 對空 UA 或 hutool 預設 UA 會拒絕） */
	HttpResponse requestOnce(String url) {
		return HttpRequest.get(url)
				.setFollowRedirects(false)
				.timeout(30000)
				.header("User-Agent", "nginxWebUI/DenyAllow-fetcher")
				.execute();
	}

	/** 從 da.sourceUrl 開始自己跟轉址；有一跳被擋或超過 MAX_REDIRECTS 時回 null */
	private HttpResponse requestFollowingRedirects(DenyAllow da) throws IOException {
		String url = da.getSourceUrl();
		for (int redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
			if (!sourceUrlAllowed(url)) {
				logger.warn("DenyAllow fetch blocked: {} ({})", da.getName(), url);
				return null;
			}
			HttpResponse response = requestOnce(url);
			String location = response.header("Location");
			if (!isRedirect(response.getStatus()) || StrUtil.isBlank(location)) {
				return response;
			}
			response.close();
			url = new URL(new URL(url), location).toString();
		}
		logger.warn("DenyAllow fetch exceeded {} redirects: {} ({})", MAX_REDIRECTS, da.getName(), da.getSourceUrl());
		return null;
	}

	private static boolean isRedirect(int status) {
		return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
	}

	/**
	 * 排程抓取一份名單並寫回 DB。抓回的 IP 與另一類型名單衝突時保留原 IP、不寫 DB。
	 *
	 * @return 已更新並寫回 DB 時回 true
	 */
	public boolean refreshForSchedule(DenyAllow da) {
		String originalIp = da.getIp();
		Long originalFetchAt = da.getLastFetchAt();
		if (!fetchAndUpdate(da)) {
			return false;
		}
		List<String> conflicts = findConflictIps(da, da.getType());
		if (!conflicts.isEmpty()) {
			da.setIp(originalIp);
			da.setLastFetchAt(originalFetchAt);
			logger.warn("DenyAllow scheduled fetch not saved, IPs already in the opposite-type list: {} ({}): {}",
					da.getName(), da.getSourceUrl(), String.join(", ", conflicts));
			return false;
		}
		sqlHelper.updateById(da);
		return true;
	}

	/**
	 * 從 da.sourceUrl 抓黑名單清單、parse IP、覆寫 da.ip 與 da.lastFetchAt。
	 * 不執行 DB write — 呼叫端決定何時 insertOrUpdate / updateById。
	 *
	 * 由 DenyAllowController.addOver()（即時抓）、InitConfig（首抓）與 refreshForSchedule()
	 * （每日定時抓）共用。轉址自己跟，每一跳送出前都先過 sourceUrlAllowed。
	 *
	 * @return 抓取成功且 ip 已更新時回 true；URL 空或被擋、HTTP 失敗、轉址過多、或解析後 0 個 IP 時回 false
	 */
	public boolean fetchAndUpdate(DenyAllow da) {
		if (da == null || StrUtil.isBlank(da.getSourceUrl())) {
			return false;
		}
		try {
			HttpResponse response = requestFollowingRedirects(da);
			if (response == null) {
				return false;
			}
			if (!response.isOk()) {
				logger.warn("DenyAllow fetch HTTP {}: {} ({})", response.getStatus(), da.getName(), da.getSourceUrl());
				return false;
			}
			String body = response.body();
			if (StrUtil.isBlank(body)) {
				logger.warn("DenyAllow fetch returned empty body: {} ({})", da.getName(), da.getSourceUrl());
				return false;
			}

			// 用 LinkedHashSet 同步去重、保留首次出現的順序
			LinkedHashSet<String> ips = new LinkedHashSet<>();
			int rawCount = 0;
			for (String line : body.split("\r?\n")) {
				String s = line.trim();
				if (s.isEmpty() || s.startsWith("#") || s.startsWith(";")) {
					continue;
				}
				int spaceIdx = s.indexOf(' ');
				if (spaceIdx > 0) {
					s = s.substring(0, spaceIdx);
				}
				int tabIdx = s.indexOf('\t');
				if (tabIdx > 0) {
					s = s.substring(0, tabIdx);
				}
				if (s.matches("^[0-9a-fA-F:.\\/]+$") || s.equalsIgnoreCase("all")) {
					rawCount++;
					ips.add(s);
				}
			}

			if (ips.isEmpty()) {
				logger.warn("DenyAllow fetch parsed 0 IPs: {} ({})", da.getName(), da.getSourceUrl());
				return false;
			}

			da.setIp(String.join("\n", ips));
			da.setLastFetchAt(System.currentTimeMillis());
			int dupes = rawCount - ips.size();
			if (dupes > 0) {
				logger.info("Fetched DenyAllow list '{}' from {} → {} IPs ({} duplicates removed)",
						da.getName(), da.getSourceUrl(), ips.size(), dupes);
			} else {
				logger.info("Fetched DenyAllow list '{}' from {} → {} IPs", da.getName(), da.getSourceUrl(), ips.size());
			}
			return true;
		} catch (Exception e) {
			logger.error("Failed to fetch DenyAllow list " + da.getName() + " (" + da.getSourceUrl() + ")", e);
			return false;
		}
	}

}
