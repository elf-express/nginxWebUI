package com.cym.controller.adminPage;

import java.io.InputStream;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Init;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.GeoRule;
import com.cym.service.NginxService;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.utils.BaseController;
import com.cym.utils.CountryCodes;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageArgs;

import cn.hutool.core.io.IoUtil;
import cn.hutool.core.io.resource.ClassPathResource;
import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONUtil;

@Controller
@Mapping("/adminPage/geo")
public class GeoController extends BaseController {
	Logger logger = LoggerFactory.getLogger(this.getClass());

	@Inject
	NginxService nginxService;

	// 啟動時載入一次，快取到記憶體
	@SuppressWarnings("rawtypes")
	private List<Map> countryList;

	@Init
	public void init() {
		try {
			ClassPathResource resource = new ClassPathResource("countries.json");
			InputStream in = resource.getStream();
			String json = IoUtil.readUtf8(in);
			JSONArray array = JSONUtil.parseArray(json);
			countryList = array.toList(Map.class);
		} catch (Exception e) {
			logger.error("Failed to load countries.json", e);
		}
	}

	@Mapping("list")
	public JsonResult list() {
		List<GeoRule> list = sqlHelper.findAll(GeoRule.class);
		return renderSuccess(list);
	}

	@Mapping("detail")
	public JsonResult detail(String serverId) {
		ConditionAndWrapper condition = new ConditionAndWrapper();
		if (StrUtil.isEmpty(serverId)) {
			condition.isNull("serverId");
		} else {
			condition.eq("serverId", serverId);
		}
		GeoRule geoRule = sqlHelper.findOneByQuery(condition, GeoRule.class);
		return renderSuccess(geoRule);
	}

	/**
	 * 只綁 id／mode／countries／enable 四個欄位（E-554）：serverId 不從請求帶入，
	 * 新增時是 null（全域），編輯時 insertOrUpdate 只更新非 null 欄位而沿用原值。
	 * mode 只接受 "0"／"1"；國家代碼要是 countries.json 裡的兩碼大寫代碼，擋下時不寫 DB。
	 */
	@Mapping("addOver")
	public JsonResult addOver(String id, String mode, String countries, Boolean enable) {
		if (!"0".equals(mode) && !"1".equals(mode)) {
			return renderError(m.get("commonStr.errorInfo"));
		}
		List<String> invalid = CountryCodes.invalidCodes(countries);
		if (!invalid.isEmpty()) {
			String shown = String.join(",", invalid.subList(0, Math.min(5, invalid.size())));
			return renderError(MessageArgs.fillArgs(m.get("geoStr.invalidCountries"), shown));
		}

		GeoRule geoRule = new GeoRule();
		geoRule.setId(id);
		geoRule.setMode(Integer.valueOf(mode));
		geoRule.setCountries(countries);
		geoRule.setEnable(enable);
		sqlHelper.insertOrUpdate(geoRule);
		return renderSuccess();
	}

	@Mapping("del")
	public JsonResult del(String id) {
		sqlHelper.deleteById(id, GeoRule.class);
		return renderSuccess();
	}

	@Mapping("hasGeoIp2")
	public JsonResult hasGeoIp2() {
		return renderSuccess(nginxService.hasGeoIp2Module());
	}

	@Mapping("countries")
	public JsonResult countries() {
		return renderSuccess(countryList);
	}
}
