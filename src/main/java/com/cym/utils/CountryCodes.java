package com.cym.utils;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

import cn.hutool.core.io.IoUtil;
import cn.hutool.core.io.resource.ClassPathResource;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

/**
 * 國家代碼檢查（E-554）。
 * 寫入（GeoController.addOver）只接受 classpath countries.json 裡的兩碼大寫代碼；
 * 讀取資料庫既有資料（ConfService.buildGeoMaps、IpLookupService.ruleBlocks）只要是兩碼英文字母就沿用，不查清單。
 */
public final class CountryCodes {
	private static final Pattern CODE = Pattern.compile("^[A-Z]{2}$");
	private static final Pattern STORED_CODE = Pattern.compile("^[A-Za-z]{2}$");
	private static volatile Set<String> known;

	private CountryCodes() {
	}

	/** countries.json 所有國家的 code；第一次呼叫時讀取並快取。 */
	public static Set<String> known() {
		Set<String> codes = known;
		if (codes == null) {
			synchronized (CountryCodes.class) {
				codes = known;
				if (codes == null) {
					codes = load();
					known = codes;
				}
			}
		}
		return codes;
	}

	private static Set<String> load() {
		Set<String> codes = new LinkedHashSet<>();
		try (InputStream in = new ClassPathResource("countries.json").getStream()) {
			JSONArray continents = JSONUtil.parseArray(IoUtil.readUtf8(in));
			for (Object continent : continents) {
				JSONArray countries = ((JSONObject) continent).getJSONArray("countries");
				if (countries == null) {
					continue;
				}
				for (Object country : countries) {
					String code = ((JSONObject) country).getStr("code");
					if (code != null) {
						codes.add(code);
					}
				}
			}
		} catch (java.io.IOException e) {
			throw new IllegalStateException("Failed to load countries.json", e);
		}
		return Collections.unmodifiableSet(codes);
	}

	/** 兩碼大寫，而且是 countries.json 裡的國家。 */
	public static boolean isValid(String code) {
		return code != null && CODE.matcher(code).matches() && known().contains(code);
	}

	/** 逗號分隔清單中不合格的代碼（trim 後、略過空段），依原順序；null 或空字串回空清單。 */
	public static List<String> invalidCodes(String countries) {
		List<String> invalid = new ArrayList<>();
		if (countries == null || countries.isEmpty()) {
			return invalid;
		}
		for (String part : countries.split(",")) {
			String code = part.trim();
			if (!code.isEmpty() && !isValid(code)) {
				invalid.add(code);
			}
		}
		return invalid;
	}

	/** 既有資料可用的代碼：兩碼英文字母（不查 countries.json），轉大寫後依原順序去重；null 或沒有可用的回空清單。 */
	public static List<String> storedCodes(String countries) {
		Set<String> codes = new LinkedHashSet<>();
		if (countries != null) {
			for (String part : countries.split(",")) {
				String code = part.trim();
				if (STORED_CODE.matcher(code).matches()) {
					codes.add(code.toUpperCase(Locale.ROOT));
				}
			}
		}
		return new ArrayList<>(codes);
	}

	/** 既有資料中非空但不是兩碼英文字母的段數；重複的可用代碼不算。 */
	public static int unusableCount(String countries) {
		int count = 0;
		if (countries != null) {
			for (String part : countries.split(",")) {
				String code = part.trim();
				if (!code.isEmpty() && !STORED_CODE.matcher(code).matches()) {
					count++;
				}
			}
		}
		return count;
	}
}
