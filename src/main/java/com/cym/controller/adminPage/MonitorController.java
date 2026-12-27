package com.cym.controller.adminPage;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.noear.snack4.Feature;
import org.noear.snack4.ONode;
import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.DiskInfo;
import com.cym.ext.DiskSummary;
import com.cym.ext.MonitorInfo;
import com.cym.ext.NetworkInfo;
import com.cym.service.MonitorService;
import com.cym.service.NginxService;
import com.cym.service.SettingService;
import com.cym.utils.NginxPathGuard;
import com.cym.utils.NginxPathGuard.Kind;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

import cn.hutool.core.util.StrUtil;

@Mapping("/adminPage/monitor")
@Controller
public class MonitorController extends BaseController {
	@Inject
	MonitorService monitorService;
	@Inject
	SettingService settingService;
	@Inject
	NginxService nginxService;
	Logger logger = LoggerFactory.getLogger(this.getClass());

	/** 預設回 Vue 殼，不讀磁碟與設定；?legacy=1 才走舊頁（E-739）。 */
	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, String legacy) {
		if (!"1".equals(legacy)) {
			modelAndView.view("/adminPage/monitor/spa.html");
			return modelAndView;
		}

		modelAndView.put("list", monitorService.getDiskInfo());
		String nginxPath = settingService.get("nginxPath");
		String nginxExe = settingService.get("nginxExe");
		String nginxDir = settingService.get("nginxDir");

		modelAndView.put("nginxDir", nginxDir);
		modelAndView.put("nginxExe", nginxExe);
		modelAndView.put("nginxPath", nginxPath);

		boolean isInit = StrUtil.isNotEmpty(nginxExe);
		modelAndView.put("isInit", Boolean.toString(isInit));

		modelAndView.view("/adminPage/monitor/index.html");
		return modelAndView;
	}

	/** 監控首頁的讀取端點：磁碟、是否已設定 nginx 路徑與兩個路徑，null 轉空字串（E-739）。 */
	@Mapping("pageData")
	public void pageData(Context ctx) {
		ctx.outputAsJson(pageDataJson());
		ctx.setRendered(true);
	}

	/** snack4 預設丟掉值為 null 的鍵；diskSummary 要保留鍵，所以寫出 null（E-835）。 */
	String pageDataJson() {
		return ONode.serialize(renderSuccess(pageDataMap()), Feature.Write_Nulls);
	}

	/** pageData 的內容；diskSummary 是硬碟整體用量，算不出來時為 null（E-835）。 */
	Map<String, Object> pageDataMap() {
		List<Map<String, Object>> disks = new ArrayList<>();
		for (DiskInfo disk : monitorService.getDiskInfo()) {
			Map<String, Object> row = new LinkedHashMap<>();
			row.put("path", StrUtil.nullToEmpty(disk.getPath()));
			row.put("used", StrUtil.nullToEmpty(disk.getUseSpace()));
			row.put("total", StrUtil.nullToEmpty(disk.getTotalSpace()));
			row.put("percent", disk.getPercentValue() == null ? 0d : disk.getPercentValue());
			disks.add(row);
		}
		DiskSummary diskSummary = monitorService.getDiskSummary();
		Map<String, Object> summary = null;
		if (diskSummary != null) {
			summary = new LinkedHashMap<>();
			summary.put("used", diskSummary.getUsed());
			summary.put("total", diskSummary.getTotal());
			summary.put("percent", diskSummary.getPercent());
		}
		String nginxExe = StrUtil.nullToEmpty(settingService.get("nginxExe"));
		String nginxDir = StrUtil.nullToEmpty(settingService.get("nginxDir"));

		Map<String, Object> data = new LinkedHashMap<>();
		data.put("disks", disks);
		data.put("diskSummary", summary);
		data.put("isInit", StrUtil.isNotEmpty(nginxExe));
		data.put("nginxExe", nginxExe);
		data.put("nginxDir", nginxDir);
		return data;
	}

	@Mapping("load")
	public JsonResult load() {
		try {
			MonitorInfo monitorInfo = monitorService.getMonitorInfoOshi();
			return renderSuccess(monitorInfo);
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			return renderError(m.get("commonStr.errorInfo"));
		}
	}

	/** 除程序啟動後第一次外都立刻回應，距上次取樣不到 1 秒回上次結果（E-739）。 */
	@Mapping("network")
	public JsonResult network() {
		NetworkInfo networkInfo = monitorService.getNetworkInfo();
		return renderSuccess(networkInfo);
	}

	@Mapping("addNginxGiudeOver")
	public JsonResult addNginxGiudeOver(String nginxDir, String nginxExe) {

		if (StrUtil.isNotEmpty(nginxDir)) {
			nginxDir = NginxPathGuard.check(Kind.DIR, nginxDir).orElse(null);
			if (nginxDir == null) {
				return renderError(m.get("confStr.nginxPathInvalid"));
			}
		}
		if (StrUtil.isNotEmpty(nginxExe)) {
			nginxExe = NginxPathGuard.check(Kind.EXE, nginxExe).orElse(null);
			if (nginxExe == null) {
				return renderError(m.get("confStr.nginxPathInvalid"));
			}
		}
		settingService.set("nginxDir", nginxDir);
		settingService.set("nginxExe", nginxExe);
		return renderSuccess();
	}

	@Mapping("nginxInfo")
	public JsonResult nginxInfo() {
		Map<String, Object> info = new HashMap<>();
		info.put("version", nginxService.getNginxVersion());
		info.put("modules", nginxService.getAllModules());
		info.put("hasGeoIp2", nginxService.hasGeoIp2Module());
		return renderSuccess(info);
	}

}
