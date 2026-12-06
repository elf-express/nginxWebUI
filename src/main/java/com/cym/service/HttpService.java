package com.cym.service;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.model.Http;
import com.cym.model.Param;
import com.cym.model.Template;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.NginxBlockCodec;
import com.cym.utils.SnowFlakeUtils;

@Component
public class HttpService {
	@Inject
	SqlHelper sqlHelper;

	public List<Http> findAll() {
		return sqlHelper.findAll(new Sort("seq", Direction.ASC), Http.class);
	}

	public void setAll(List<Http> https) {
		Http logFormat = null;
		Http accessLog = null;
		for (Http http : https) {
			if (http.getName().equals("log_format")) {
				logFormat = http;
			}
			if (http.getName().equals("access_log")) {
				accessLog = http;
			}
		}
		if (logFormat != null) {
			https.remove(logFormat);
			https.add(logFormat);
		}
		if (accessLog != null) {
			https.remove(accessLog);
			https.add(accessLog);
		}

		for (Http http : https) {
			// 精靈傳入的 id 一律忽略，只依名稱配對既有單行參數
			http.setId(null);
			// map 區的列（區塊模式與未分組的 name=map）不依名稱配對，避免覆蓋使用者自訂的 map
			Http httpOrg = null;
			if (!"map".equals(http.getName() == null ? null : http.getName().trim())) {
				for (Http candidate : findAll()) {
					if (!candidate.isBlockMode() && Objects.equals(candidate.getName(), http.getName())) {
						httpOrg = candidate;
						break;
					}
				}
			}

			if (httpOrg != null) {
				http.setId(httpOrg.getId());
			}

			// 精靈只寫單行參數；區塊模式欄位一律清除
			http.setConfigMode(null);
			http.setRawContent(null);
			http.setSeq(SnowFlakeUtils.getId());
			http.setValue(http.getValue() + http.getUnit());

			sqlHelper.insertOrUpdate(http);

		}

	}

	/** 系統自己產生的 map／geo 輸出變數（白名單、國家存取控制、ASN 封鎖），使用者 map 不可使用。 */
	public static boolean isReservedMapVariable(String variable) {
		if (variable == null) {
			return false;
		}
		return "nwu_allowlist".equals(variable) || "blocked_asn".equals(variable)
				|| variable.startsWith("geo_block_") || variable.startsWith("geo_deny_");
	}

	/** map 區的所有列（區塊模式與未分組的 name=map 舊列），依 seq 排序。 */
	public List<Http> findMaps() {
		List<Http> maps = new ArrayList<>();
		for (Http http : findAll()) {
			if (http.isMapEntry()) {
				maps.add(http);
			}
		}
		return maps;
	}

	/** 取得 map 列的輸出變數名（不含 $）；無法辨識時回傳 null。 */
	public static String mapOutputVariable(Http http) {
		if (http == null) {
			return null;
		}
		if (http.isBlockMode()) {
			return NginxBlockCodec.mapOutputVariable(http.getName());
		}
		if (http.getName() == null || !"map".equals(http.getName().trim()) || http.getValue() == null) {
			return null;
		}
		return NginxBlockCodec.mapOutputVariable(legacyMapHeader(http.getValue()));
	}

	/** 舊的 name=map 列：以 codec 解析出標題（map $來源 $輸出）；無法解析時以第一個 { 前的文字代替。 */
	public static String legacyMapHeader(String value) {
		value = value == null ? "" : value;
		try {
			return NginxBlockCodec.parseSingleBlock("map " + value, "http-map").getHeader();
		} catch (NginxBlockCodec.BlockException ex) {
			int brace = value.indexOf('{');
			return ("map " + (brace >= 0 ? value.substring(0, brace) : value)).trim();
		}
	}

	/**
	 * 儲存區塊模式 map。header 為完整標題（map $來源 $輸出）。
	 * 輸出變數不可與系統保留變數或其他 map 重複。
	 */
	public synchronized Http saveMap(String id, String header, String rawContent) {
		Http http = id == null || id.isBlank() ? null : sqlHelper.findById(id, Http.class);
		if (id != null && !id.isBlank() && (http == null || !http.isMapEntry())) {
			throw new IllegalArgumentException("map_not_found");
		}
		header = header == null ? "" : header.trim();
		NginxBlockCodec.validate(header, rawContent, "http-map");
		String variable = NginxBlockCodec.mapOutputVariable(header);
		if (isReservedMapVariable(variable)) {
			throw new MapConflictException("reserved", variable);
		}
		for (Http other : findAll()) {
			if (http != null && Objects.equals(other.getId(), http.getId())) {
				continue;
			}
			if (Objects.equals(variable, mapOutputVariable(other))) {
				throw new MapConflictException("duplicate", variable);
			}
		}
		if (http == null) {
			http = new Http();
			http.setSeq(SnowFlakeUtils.getId());
			http.setEnable(true);
		}
		http.setName(header);
		http.setValue(null);
		http.setUnit(null);
		http.setGroupName(null);
		http.setConfigMode("block");
		http.setRawContent(rawContent == null ? "" : rawContent);
		sqlHelper.insertOrUpdate(http);
		return http;
	}

	/**
	 * WebSocket 精靈：已有任何 map 定義 $connection_upgrade 就不動；否則新增一筆區塊模式 map。
	 *
	 * @return 是否有新增
	 */
	public synchronized boolean ensureConnectionUpgradeMap() {
		for (Http http : findAll()) {
			if ("connection_upgrade".equals(mapOutputVariable(http))) {
				return false;
			}
		}
		saveMap(null, "map $http_upgrade $connection_upgrade", "\n    default upgrade;\n    '' close;\n");
		return true;
	}

	/**
	 * 遠端同步匯入：區塊模式 map 必須通過與 saveMap 相同的結構、保留變數與重複檢查，不合格的列略過不匯入。
	 */
	public static List<Http> filterImportedMaps(List<Http> imported) {
		// 先收集舊格式 map 的輸出變數，區塊 map 不論出現順序都不可與其重複
		java.util.Set<String> variables = new java.util.HashSet<>();
		for (Http http : imported) {
			if (!http.isBlockMode()) {
				String variable = mapOutputVariable(http);
				if (variable != null) {
					variables.add(variable);
				}
			}
		}
		List<Http> accepted = new ArrayList<>();
		for (Http http : imported) {
			if (!http.isBlockMode()) {
				if (http.getConfigMode() == null || "legacy".equals(http.getConfigMode())) {
					accepted.add(http);
				}
				continue;
			}
			try {
				NginxBlockCodec.validate(http.getName(), http.getRawContent(), "http-map");
			} catch (IllegalArgumentException ex) {
				continue;
			}
			String variable = mapOutputVariable(http);
			if (variable == null || isReservedMapVariable(variable) || !variables.add(variable)) {
				continue;
			}
			accepted.add(http);
		}
		return accepted;
	}

	/** map 輸出變數衝突；kind 為 reserved 或 duplicate。 */
	public static class MapConflictException extends IllegalArgumentException {
		private final String kind;
		private final String variable;

		public MapConflictException(String kind, String variable) {
			super(kind + ":" + variable);
			this.kind = kind;
			this.variable = variable;
		}

		public String getKind() {
			return kind;
		}

		public String getVariable() {
			return variable;
		}
	}

	public void setSeq(String httpId, Integer seqAdd) {
		Http http = sqlHelper.findById(httpId, Http.class);

		List<Http> httpList = sqlHelper.findAll(new Sort("seq", Direction.ASC), Http.class);
		if (httpList.size() > 0) {
			Http tagert = null;
			if (seqAdd < 0) {
				// 上移
				for (int i = 0; i < httpList.size(); i++) {
					if (httpList.get(i).getSeq() < http.getSeq()) {
						tagert = httpList.get(i);
					}
				}
			} else {
				// 下移
				for (int i = httpList.size() - 1; i >= 0; i--) {
					if (httpList.get(i).getSeq() > http.getSeq()) {
						tagert = httpList.get(i);
					}
				}
			}

			if (tagert != null) {
				// 交换seq
				Long seq = tagert.getSeq();
				tagert.setSeq(http.getSeq());
				http.setSeq(seq);

				sqlHelper.updateById(tagert);
				sqlHelper.updateById(http);
			}

		}

	}

	public Http getName(String name) {
		Http http = sqlHelper.findOneByQuery(new ConditionAndWrapper().eq("name", name), Http.class);

		return http;
	}

	public void addTemplate(String templateId) {
		Template template = sqlHelper.findById(templateId, Template.class);
		String groupName = template != null ? template.getName() : null;

		List<Param> parmList = sqlHelper.findListByQuery(new ConditionAndWrapper().eq(Param::getTemplateId, templateId), Param.class);

		for (Param param : parmList) {
			Http http = new Http();
			http.setName(param.getName());
			http.setValue(param.getValue());
			http.setSeq(SnowFlakeUtils.getId());
			http.setGroupName(groupName);

			sqlHelper.insert(http);
		}
	}

}
