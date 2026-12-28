package com.cym.controller.adminPage;

import java.io.IOException;
import java.text.MessageFormat;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.ModelAndView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.ServerExt;
import com.cym.model.Cert;
import com.cym.model.Location;
import com.cym.model.Password;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.service.ConfService;
import com.cym.service.ParamService;
import com.cym.service.RemoteService;
import com.cym.service.ServerCertFiles;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.ListenPortRule;
import com.cym.utils.ServerInputValidator;
import com.cym.utils.SnowFlakeUtils;
import com.cym.utils.StreamUpstreamLock;
import com.cym.utils.TelnetUtils;
import com.cym.utils.UpstreamInputValidator;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONUtil;

@Controller
@Mapping("/adminPage/server")
public class ServerController extends BaseController {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	ServerService serverService;
	@Inject
	ServerCertFiles serverCertFiles;
	@Inject
	UpstreamService upstreamService;
	@Inject
	ParamService paramService;
	@Inject
	SettingService settingService;
	@Inject
	ConfService confService;

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView) {
		modelAndView.view("/adminPage/server/spa.html");
		return modelAndView;
	}

	@Mapping("pageData")
	@SuppressWarnings("unchecked")
	public JsonResult pageData(Page page, String keywords) {
		setPage(page);
		page = serverService.search(page, keywords);
		Map<String, Object> data = new LinkedHashMap<>();
		data.put("records", toRows(page.getRecords()));
		data.put("count", page.getCount());
		data.put("curr", page.getCurr());
		data.put("limit", page.getLimit());
		data.put("upstreamList", upstreamOptions(0));
		data.put("upstreamTcpList", upstreamOptions(1));
		List<Map<String, String>> certs = new ArrayList<>();
		for (Cert cert : sqlHelper.findAll(Cert.class)) {
			String domain = cert.getDomain();
			if (Integer.valueOf(0).equals(cert.getType()) || Integer.valueOf(2).equals(cert.getType())) {
				domain += "(" + cert.getEncryption() + ")";
			}
			certs.add(option(cert.getId(), "domain", domain));
		}
		data.put("certList", certs);
		data.put("passwordList", sqlHelper.findAll(Password.class).stream()
				.map(password -> option(password.getId(), "name", password.getName())).toList());
		data.put("superAdmin", RemoteService.isSuperAdmin(getAdmin()));
		return renderSuccess(data);
	}

	private List<Map<String, String>> upstreamOptions(int type) {
		return upstreamService.getListByProxyType(type).stream()
				.map(upstream -> option(upstream.getId(), "name", upstream.getName())).toList();
	}

	private Map<String, String> option(String id, String field, String value) {
		Map<String, String> option = new LinkedHashMap<>();
		option.put("id", id);
		option.put(field, value);
		return option;
	}

	List<Map<String, Object>> toRows(List<Server> servers) {
		List<Map<String, Object>> rows = new ArrayList<>();
		for (Server server : servers) {
			Map<String, Object> row = new LinkedHashMap<>();
			row.put("id", server.getId());
			row.put("proxyType", server.getProxyType());
			row.put("listen", server.getListen());
			row.put("def", server.getDef());
			row.put("serverName", server.getServerName());
			row.put("ssl", server.getSsl());
			row.put("rewrite", server.getRewrite());
			row.put("http2", server.getHttp2());
			row.put("enable", Boolean.TRUE.equals(server.getEnable()));
			row.put("descr", server.getDescr());
			row.put("listenValid", confService.listenValid(server));
			if (Integer.valueOf(0).equals(server.getProxyType())) {
				// 舊頁在過濾已刪除的 upstream 前計算收合門檻。
				row.put("locationCount", sqlHelper.findCountByQuery(new ConditionAndWrapper()
						.eq("enable", 1).eq("serverId", server.getId()), Location.class));
				row.put("locations", locationRows(server.getId()));
			} else {
				Upstream upstream = sqlHelper.findById(server.getProxyUpstreamId(), Upstream.class);
				row.put("upstreamName", upstream == null ? "" : upstream.getName());
				row.put("locationCount", 0L);
				row.put("locations", List.of());
			}
			rows.add(row);
		}
		return rows;
	}

	private List<Map<String, Object>> locationRows(String serverId) {
		List<Map<String, Object>> rows = new ArrayList<>();
		for (Location location : serverService.getLocationByServerId(serverId)) {
			if (!Integer.valueOf(1).equals(location.getEnable())) continue;
			Map<String, Object> row = new LinkedHashMap<>();
			row.put("id", location.getId());
			row.put("path", location.getPath());
			row.put("type", location.getType());
			row.put("descr", location.getDescr());
			row.put("value", location.getValue());
			row.put("rootPath", location.getRootPath());
			row.put("returnUrl", location.getReturnUrl());
			row.put("upstreamType", location.getUpstreamType());
			if (Integer.valueOf(2).equals(location.getType())) {
				Upstream upstream = sqlHelper.findById(location.getUpstreamId(), Upstream.class);
				if (upstream == null) continue;
				row.put("upstreamName", upstream.getName());
			}
			row.put("upstreamPath", location.getUpstreamPath());
			rows.add(row);
		}
		return rows;
	}

	@Mapping("addOver")
	public JsonResult addOver(String serverJson, String serverParamJson, String locationJson) {
		// E-530：檢查與寫入在同一把鎖內完成（見 StreamUpstreamLock）
		synchronized (StreamUpstreamLock.LOCK) {
			return saveServer(serverJson, serverParamJson, locationJson);
		}
	}

	private JsonResult saveServer(String serverJson, String serverParamJson, String locationJson) {
		Server server = JSONUtil.toBean(serverJson, Server.class);
		List<Location> locations = JSONUtil.toList(JSONUtil.parseArray(locationJson), Location.class);

		// E-529：後台表單一定會帶 proxyType，只接受 0（HTTP）、1（TCP）、2（UDP）
		if (server.getProxyType() == null || !serverService.isValidProxyType(server.getProxyType())) {
			return renderError(m.get("serverStr.invalidProxyType"));
		}

		// E-527：TCP/UDP 必須指向存在且類型為 TCP/UDP 的負載均衡，否則會產生沒有 proxy_pass 的 stream server
		if (serverService.lacksStreamUpstream(server.getProxyType(), server.getProxyUpstreamId())) {
			return renderError(m.get("serverStr.noTcpUpstream"));
		}
		if (!ListenPortRule.isValid(server.getListen())) {
			return renderError(m.get("serverStr.listenInvalid"));
		}
		if (Integer.valueOf(0).equals(server.getProxyType()) && Integer.valueOf(1).equals(server.getSsl())
				&& Integer.valueOf(1).equals(server.getRewrite()) && StrUtil.isNotEmpty(server.getRewriteListen())
				&& !ListenPortRule.isValid(server.getRewriteListen())) {
			return renderError(m.get("serverStr.listenInvalid"));
		}
		if (ListenPortRule.countPorts(server.getListen()) > ListenPortRule.MAX_PORTS) {
			return renderError(m.get("serverStr.listenTooMany"));
		}

		// E-628：欄位規則在現有檢查之後、指定 seq 與寫入之前
		String invalidField = ServerInputValidator.firstInvalidServerField(server, ServerInputValidator.rewriteActive(server));
		if (invalidField == null && locations != null) {
			for (int i = 0; i < locations.size() && invalidField == null; i++) {
				String locationField = ServerInputValidator.firstInvalidLocationField(locations.get(i), false);
				if (locationField != null) {
					invalidField = "location[" + (i + 1) + "]." + locationField;
				}
			}
		}
		if (invalidField != null) {
			return renderError(m.get("serverStr.invalidField") + " " + invalidField);
		}
		if (server.getDescr() != null) {
			server.setDescr(UpstreamInputValidator.normalizeDescr(server.getDescr()));
		}

		// E-630：pem／key 為上傳代號時安裝到 <home>/cert/；兩欄都空白就完全不碰 serverCertFiles
		ServerCertFiles.Plan certPlan = null;
		if (StrUtil.isNotEmpty(server.getPem()) || StrUtil.isNotEmpty(server.getKey())) {
			Server existing = StrUtil.isEmpty(server.getId()) ? null : sqlHelper.findById(server.getId(), Server.class);
			certPlan = serverCertFiles.check(server.getPem(), server.getKey(), existing, true);
			if (certPlan.errorKey() != null) {
				return renderError(certPlan.message(m));
			}
		}

		// E-846：isValid 接受 80,81、90-80，但設定產生端不收；要在搬憑證檔之前擋下
		if (ServerInputValidator.rewriteActive(server)
				&& !ListenPortRule.rewriteListenValid(server.getRewriteListen(), Integer.valueOf(1).equals(server.getIpv6()))) {
			return renderError(m.get("serverStr.rewriteListenInvalid"));
		}

		if (certPlan != null) {
			try {
				serverCertFiles.install(certPlan);
			} catch (IOException e) {
				return renderError(m.get("certStr.uploadInvalid"));
			}
			server.setPem(certPlan.pem());
			server.setKey(certPlan.key());
		}

		boolean saved = false;
		try {
			if (StrUtil.isEmpty(server.getId())) {
				server.setSeq(SnowFlakeUtils.getId());
			}
			if (server.getProxyType() == 0) {
				serverService.addOver(server, serverParamJson, locations);
			} else {
				serverService.addOverTcp(server, serverParamJson);
			}
			saved = true;
		} finally {
			if (certPlan != null) {
				if (saved) {
					serverCertFiles.commit(certPlan);
				} else {
					serverCertFiles.rollback(certPlan);
				}
			}
		}

		return renderSuccess();
	}

	@Mapping("setEnable")
	public JsonResult setEnable(Server server) {
		if (sqlHelper.findById(server.getId(), Server.class) == null) {
			return renderError(m.get("serverStr.notExist"));
		}
		// E-530：只更新 enable；請求夾帶的其他欄位（proxyType、proxyUpstreamId…）一律忽略，避免繞過 addOver 的檢查
		Server update = new Server();
		update.setId(server.getId());
		update.setEnable(server.getEnable());
		sqlHelper.updateById(update);
		return renderSuccess();
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		Server server = sqlHelper.findById(id, Server.class);
		if (server == null) {
			return renderError(m.get("serverStr.notExist"));
		}

		ServerExt serverExt = new ServerExt();
		serverExt.setServer(server);
		List<Location> list = serverService.getLocationByServerId(id);
		for (Location location : list) {
			String json = paramService.getJsonByTypeId(location.getId(), "location");
			location.setLocationParamJson(json);
		}
		serverExt.setLocationList(list);
		String json = paramService.getJsonByTypeId(server.getId(), "server");
		serverExt.setParamJson(json);

		return renderSuccess(serverExt);
	}

	@Mapping("del")
	public JsonResult del(String id) {

		serverService.deleteById(id);

		return renderSuccess();
	}

	@Mapping("importServer")
	public JsonResult importServer(String nginxPath) {

		if (StrUtil.isEmpty(nginxPath) || !FileUtil.exist(nginxPath)) {
			return renderError(m.get("serverStr.fileNotExist"));
		}

		try {
			ServerService.ImportResult result = serverService.importServer(nginxPath);
			// 以字串代入，避免 MessageFormat 把 1234 排成 1,234
			return renderSuccess(MessageFormat.format(m.get("serverStr.importResult"), String.valueOf(result.imported),
					String.valueOf(result.skipped()), String.valueOf(result.duplicate), String.valueOf(result.invalid),
					String.valueOf(result.unusedListens)));
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			return renderError(m.get("serverStr.importFail"));
		}
	}

	@Mapping("testPort")
	public JsonResult testPort() {
		List<String> used = new ArrayList<>();
		List<String> unparsable = new ArrayList<>();
		// 同一組主機與埠只測一次
		Set<String> tested = new HashSet<>();

		for (Server server : sqlHelper.findAll(Server.class)) {
			boolean httpOrTcp = server.getProxyType() != null && (server.getProxyType() == 0 || server.getProxyType() == 1);
			if (!Boolean.TRUE.equals(server.getEnable()) || !httpOrTcp || StrUtil.isEmpty(server.getListen())) {
				continue;
			}

			String listen = server.getListen();
			String portPart = ListenPortRule.portPart(listen);
			String host = "127.0.0.1";
			boolean hasHost = false;
			if (portPart.length() < listen.length()) {
				String hostPart = listen.substring(0, listen.length() - portPart.length() - 1);
				if (!hostPart.isEmpty()) {
					host = hostPart;
					hasHost = true;
				}
			}

			for (String segment : portPart.split(",", -1)) {
				Integer port = firstPort(segment);
				if (port == null) {
					if (!unparsable.contains(listen)) {
						unparsable.add(listen);
					}
					continue;
				}

				// 範圍只測第一個端點。E-666：「*」不能解析成位址，改測本機；回報仍列原本的主機
				if (tested.add(host + ":" + port) && TelnetUtils.isRunning("*".equals(host) ? "127.0.0.1" : host, port)) {
					used.add(hasHost ? host + ":" + port : String.valueOf(port));
				}
			}
		}

		if (used.isEmpty() && unparsable.isEmpty()) {
			return renderSuccess();
		}

		List<String> sections = new ArrayList<>();
		if (!used.isEmpty()) {
			sections.add(m.get("serverStr.portUserdList") + ": " + StrUtil.join(" , ", used));
		}
		if (!unparsable.isEmpty()) {
			sections.add(m.get("serverStr.portUnparsable") + ": " + StrUtil.join(" , ", unparsable));
		}
		return renderError(StrUtil.join(" ; ", sections));
	}

	/** 解析單一埠或 a-b 範圍；兩個端點都要是 1–65535，回第一個端點，不合格回 null。 */
	private Integer firstPort(String segment) {
		String[] ends = segment.split("-", -1);
		if (ends.length > 2) {
			return null;
		}
		Integer first = null;
		for (String end : ends) {
			int value;
			try {
				value = Integer.parseInt(end);
			} catch (NumberFormatException e) {
				return null;
			}
			if (value < 1 || value > 65535) {
				return null;
			}
			if (first == null) {
				first = value;
			}
		}
		return first;
	}

	@Mapping("editDescr")
	public JsonResult editDescr(String id, String descr) {
		// E-628：descr 逐行寫成 nginx.conf 的註解，先正規化換行再檢查
		String normalized = UpstreamInputValidator.normalizeDescr(descr);
		if (!ServerInputValidator.isValidServerDescr(normalized)) {
			return renderError(m.get("serverStr.invalidField") + " descr");
		}
		if (sqlHelper.findById(id, Server.class) == null) {
			return renderError(m.get("serverStr.notExist"));
		}
		Server server = new Server();
		server.setId(id);
		server.setDescr(normalized);
		sqlHelper.updateById(server);

		return renderSuccess();
	}

	@Mapping("setOrder")
	public JsonResult setOrder(String id, Integer count) {
		if (count == null) {
			return renderError("count" + m.get("apiStr.notFill"));
		}
		if (sqlHelper.findById(id, Server.class) == null) {
			return renderError(m.get("serverStr.notExist"));
		}
		serverService.setSeq(id, count);
		return renderSuccess();
	}

	@Mapping("getDescr")
	public JsonResult getDescr(String id) {
		Server server = sqlHelper.findById(id, Server.class);
		if (server == null) {
			return renderError(m.get("serverStr.notExist"));
		}
		return renderSuccess(server.getDescr());
	}

	@Mapping("getLocationDescr")
	public JsonResult getLocationDescr(String id) {
		Location location = sqlHelper.findById(id, Location.class);
		if (location == null) {
			return renderError(m.get("serverStr.notExist"));
		}
		return renderSuccess(location.getDescr());
	}

	@Mapping("setLocationDescr")
	public JsonResult setLocationDescr(String id, String descr) {
		String normalized = UpstreamInputValidator.normalizeDescr(descr);
		if (!ServerInputValidator.isValidServerDescr(normalized)) {
			return renderError(m.get("serverStr.invalidField") + " descr");
		}
		if (sqlHelper.findById(id, Location.class) == null) {
			return renderError(m.get("serverStr.notExist"));
		}
		Location location = new Location();
		location.setId(id);
		location.setDescr(normalized);
		sqlHelper.updateById(location);

		return renderSuccess();
	}
}
