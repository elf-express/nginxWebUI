package com.cym.testsupport;

import java.io.File;
import java.io.IOException;
import java.io.StringWriter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;

import com.cym.ext.GeoipDbInfo;
import com.cym.model.Admin;
import com.cym.model.Message;

import freemarker.cache.FileTemplateLoader;
import freemarker.template.Configuration;
import freemarker.template.TemplateException;

/** 測試用的 Freemarker 渲染：設定與 ViewConfig、Solon FreemarkerRender 一致，直接讀 src/main/resources/WEB-INF/view。 */
public final class TemplateRenderer {
	private static final Configuration CONFIG = build();

	private TemplateRenderer() {
	}

	private static Configuration build() {
		// Solon FreemarkerRender 以 VERSION_2_3_28 建立 provider（讀 solon-view-freemarker 3.10.7 jar 確認）
		Configuration cfg = new Configuration(Configuration.VERSION_2_3_28);
		try {
			cfg.setTemplateLoader(new FileTemplateLoader(new File("src/main/resources/WEB-INF/view")));
			cfg.setSetting("classic_compatible", "true");
			cfg.setSetting("number_format", "0.##");
		} catch (IOException | TemplateException e) {
			throw new IllegalStateException(e);
		}
		cfg.setDefaultEncoding("UTF-8");
		return cfg;
	}

	/** 渲染 view 目錄下的模板，例如 {@code adminPage/menu.html} */
	public static String render(String template, Map<String, Object> model) {
		try (StringWriter out = new StringWriter()) {
			CONFIG.getTemplate(template).process(model, out);
			return out.toString();
		} catch (IOException | TemplateException e) {
			throw new IllegalStateException(e);
		}
	}

	/**
	 * 放 AppFilter.frontInterceptor 一律會設的屬性：ctx、jsrandom、版本、admin（root、type 0）、lang、langType、
	 * geoipDbInfos（一筆與 GeoipService.getDbInfos() 同形狀的資料）、messageHeaders、messages，
	 * 以及每個字典前綴對應的 map（例如 menuStr）。
	 * 有條件才設的 brandLogoUrl、newVersion、hasNewVersion、showAdmin 不放，需要的測試自己加進 model。
	 */
	public static Map<String, Object> model(String lang) {
		Map<String, Object> model = new HashMap<>();
		model.put("ctx", "");
		model.put("jsrandom", "0.0.0");
		model.put("currentVersion", "0.0.0");
		model.put("projectName", "nginxWebUI");
		model.put("lang", lang);
		model.put("langType", "zh_TW".equals(lang) ? "繁体中文" : "en_US".equals(lang) ? "English" : "简体中文");
		Admin admin = new Admin();
		admin.setName("root");
		admin.setType(0);
		model.put("admin", admin);

		Properties properties = "en_US".equals(lang) ? TestMessages.load().getPropertiesEN()
				: "zh_TW".equals(lang) ? TestMessages.load().getPropertiesTW() : TestMessages.load().getProperties();
		Set<String> messageHeaders = new HashSet<>();
		List<Message> messages = new ArrayList<>();
		for (String key : properties.stringPropertyNames()) {
			Message message = new Message();
			message.setKey(key);
			message.setValue(properties.getProperty(key));
			messages.add(message);
			messageHeaders.add(key.split("\\.")[0]);
		}
		model.put("messageHeaders", messageHeaders);
		model.put("messages", messages);

		GeoipDbInfo geoip = new GeoipDbInfo();
		geoip.setKey("country");
		geoip.setDisplayName("GeoLite2-Country");
		geoip.setVersion("2026.12.01");
		geoip.setExists(true);
		geoip.setCloudflare(false);
		model.put("geoipDbInfos", List.of(geoip));

		for (String key : properties.stringPropertyNames()) {
			int dot = key.indexOf('.');
			if (dot < 0) {
				continue;
			}
			@SuppressWarnings("unchecked")
			Map<String, String> dict = (Map<String, String>) model.computeIfAbsent(key.substring(0, dot),
					k -> new HashMap<String, String>());
			dict.put(key.substring(dot + 1), properties.getProperty(key));
		}
		return model;
	}
}
