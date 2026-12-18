package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.ext.CertView;
import com.cym.ext.DenyAllowExt;
import com.cym.model.Admin;
import com.cym.model.Cert;
import com.cym.model.DenyAllow;
import com.cym.service.CertService;
import com.cym.service.DenyAllowService;
import com.cym.service.GeoipService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Page;
import com.cym.utils.AsnSourceUrls;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.util.StrUtil;

@Controller
@Mapping("/adminPage/protectionCert")
public class ProtectionCertController extends BaseController {
	@Inject
	DenyAllowService denyAllowService;
	@Inject
	SettingService settingService;
	@Inject
	CertService certService;
	@Inject
	GeoipService geoipService;

	/**
	 * E-554 中間階段分流：只有 spa=1、沒有 legacy=1、沒有 certKeywords 時回 Vue 殼（不查資料）；
	 * 其餘（預設網址、legacy=1、帶 certKeywords 的憑證搜尋）照舊回舊頁。最終分流由 E-618 改。
	 */
	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, String certKeywords, String spa, String legacy) {
		if ("1".equals(spa) && !"1".equals(legacy) && certKeywords == null) {
			modelAndView.view("/adminPage/protectionCert/spa.html");
			return modelAndView;
		}

		// DenyAllow data (full list) — 黑白名單全列（與 ASN tab 一致，無需分頁）
		// 黑名單全列(type=deny)
		List<DenyAllowExt> blackList = buildExts(denyAllowService.listByType("deny"));
		modelAndView.put("blackList", blackList);

		// 白名單全列(type=allow)
		List<DenyAllowExt> whiteList = buildExts(denyAllowService.listByType("allow"));
		modelAndView.put("whiteList", whiteList);

		// GeoIP 資料庫資訊（Tab 1 黑名單表格前面的版本 / 排程 / 下載表格）
		modelAndView.put("geoipDbInfos", geoipService.getDbInfos());

		// Cert data
		Page certPage = new Page();
		certPage.setCurr(1);
		certPage.setLimit(100);
		certPage = certService.getPage(certKeywords, certPage);
		for (Cert cert : (List<Cert>) certPage.getRecords()) {
			if (cert.getType() == 0 || cert.getType() == 2) {
				cert.setDomain(cert.getDomain() + "(" + cert.getEncryption() + ")");
			}
			if (cert.getMakeTime() != null && cert.getType() != 1) {
				cert.setEndTime(cert.getMakeTime() + 90 * 24 * 60 * 60 * 1000l);
			}
		}
		modelAndView.put("certPage", certPage);
		modelAndView.put("certKeywords", certKeywords);

		// ASN tab: single-source external links (AsnSourceUrls)
		Map<String, String> asnSourceUrls = asnSourceUrls();
		modelAndView.put("asnSourceUrls", asnSourceUrls);

		modelAndView.view("/adminPage/protectionCert/index.html");
		return modelAndView;
	}

	/** ASN 分頁外部連結（單一來源 AsnSourceUrls），key 順序固定。 */
	private static Map<String, String> asnSourceUrls() {
		Map<String, String> urls = new LinkedHashMap<>();
		urls.put("lens", AsnSourceUrls.LENS_HOME);
		urls.put("meta", AsnSourceUrls.REPO_AS_METADATA);
		urls.put("blocks", AsnSourceUrls.REPO_AS_IP_BLOCKS);
		urls.put("tools", AsnSourceUrls.REPO_TOOLS);
		return urls;
	}

	/** 黑白名單列：只回 id、name、ipCount、lastFetchAtStr（沒有值時 null），不含 ip、來源網址、抓取時間。 */
	List<Map<String, Object>> listRows(String type) {
		List<Map<String, Object>> rows = new ArrayList<>();
		for (DenyAllowExt ext : buildExts(denyAllowService.listByType(type))) {
			Map<String, Object> row = new LinkedHashMap<>();
			row.put("id", ext.getDenyAllow().getId());
			row.put("name", ext.getDenyAllow().getName());
			row.put("ipCount", ext.getIpCount());
			row.put("lastFetchAtStr", ext.getLastFetchAtStr());
			rows.add(row);
		}
		return rows;
	}

	@Mapping("pageData")
	public JsonResult pageData() {
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("geoipDbInfos", geoipService.getDbInfos());
		obj.put("blackList", listRows("deny"));
		obj.put("whiteList", listRows("allow"));
		obj.put("asnSourceUrls", asnSourceUrls());
		return renderSuccess(obj);
	}

	@Mapping("certPage")
	public JsonResult certPage(Page page, String keywords) {
		setPage(page);
		Page<Cert> result = certService.getPage(keywords, page);
		List<CertView> records = new ArrayList<>();
		for (Cert cert : (List<Cert>) result.getRecords()) {
			if (cert.getType() != null && cert.getType() != 1 && cert.getMakeTime() != null) {
				cert.setEndTime(cert.getMakeTime() + 7776000000L);
			}
			records.add(CertView.of(cert));
		}
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("records", records);
		obj.put("count", result.getCount());
		obj.put("curr", result.getCurr());
		obj.put("limit", result.getLimit());
		return renderSuccess(obj);
	}

	/** 目前本機登入帳號是否為超管：只看本機 session，不看 creditKey 或 token（AppFilter 也不轉發）。 */
	@Mapping("role")
	public JsonResult role() {
		Map<String, Object> obj = new LinkedHashMap<>();
		obj.put("superAdmin", RemoteService.isSuperAdmin((Admin) Context.current().session("admin")));
		return renderSuccess(obj);
	}

	/** DenyAllow → DenyAllowExt(含 ipCount / lastFetchAtStr;規則一律全站生效,無逐項綁定)。 */
	private List<DenyAllowExt> buildExts(List<DenyAllow> list) {
		List<DenyAllowExt> exts = new ArrayList<DenyAllowExt>();
		for (DenyAllow denyAllow : list) {
			DenyAllowExt ext = new DenyAllowExt();
			ext.setDenyAllow(denyAllow);
			ext.setIpCount(StrUtil.isBlankIfStr(denyAllow.getIp()) ? 0 : denyAllow.getIp().split("\n").length);

			if (denyAllow.getLastFetchAt() != null) {
				ext.setLastFetchAtStr(DateUtil.format(new java.util.Date(denyAllow.getLastFetchAt()), "yyyy-MM-dd HH:mm"));
			}
			exts.add(ext);
		}
		return exts;
	}
}
