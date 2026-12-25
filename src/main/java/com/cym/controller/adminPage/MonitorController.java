package com.cym.controller.adminPage;

import java.util.HashMap;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.ModelAndView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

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

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView) {
	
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
