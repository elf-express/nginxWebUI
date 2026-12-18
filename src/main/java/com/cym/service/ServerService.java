package com.cym.service;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.*;

import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import com.beust.jcommander.internal.Lists;
import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.model.Upstream;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.ConditionOrWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.ConfValueUtils;
import com.cym.utils.SnowFlakeUtils;
import com.github.odiszapc.nginxparser.NgxBlock;
import com.github.odiszapc.nginxparser.NgxConfig;
import com.github.odiszapc.nginxparser.NgxEntry;
import com.github.odiszapc.nginxparser.NgxParam;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.CharsetUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONUtil;

@Component
public class ServerService {
	Logger logger = LoggerFactory.getLogger(this.getClass());

	@Inject
	SqlHelper sqlHelper;

	public Page search(Page page, String keywords) {
		ConditionOrWrapper conditionOrWrapper = new ConditionOrWrapper();
		if (StrUtil.isNotEmpty(keywords)) {
			conditionOrWrapper.like(Server::getDescr, keywords.trim())//
					.like(Server::getServerName, keywords.trim())//
					.like(Server::getListen, keywords.trim());

			List<String> serverIds = sqlHelper.findPropertiesByQuery(new ConditionOrWrapper() //
					.like(Location::getDescr, keywords)//
					.like(Location::getValue, keywords)//
					.like(Location::getPath, keywords), //
					Location.class, Location::getServerId);
			conditionOrWrapper.in(Server::getId, serverIds);
		}

		Sort sort = new Sort().add("seq", Direction.DESC);

		page = sqlHelper.findPage(conditionOrWrapper, sort, page, Server.class);

		return page;
	}

	public void deleteById(String id) {
		String[] ids = id.split(",");
		sqlHelper.deleteByIds(ids, Server.class);
		sqlHelper.deleteByQuery(new ConditionAndWrapper().in("serverId", ids), Location.class);
	}

	public List<Location> getLocationByServerId(String serverId) {
		return sqlHelper.findListByQuery(new ConditionAndWrapper().eq("serverId", serverId), Location.class);
	}

	public void addOver(Server server, String serverParamJson, List<Location> locations) {

//		if (server.getDef() != null && server.getDef() == 1) {
//			clearDef();
//		}

		if (server.getServerName() != null) {
			server.setServerName(ConfValueUtils.normalizeServerName(server.getServerName()));
		}
		sqlHelper.insertOrUpdate(server);

		List<Param> paramList = new ArrayList<Param>();
		if (StrUtil.isNotEmpty(serverParamJson) && JSONUtil.isTypeJSON(serverParamJson)) {
			paramList = JSONUtil.toList(JSONUtil.parseArray(serverParamJson), Param.class);
		}
		List<String> locationIds = sqlHelper.findIdsByQuery(new ConditionAndWrapper().eq("serverId", server.getId()), Location.class);
		sqlHelper.deleteByQuery(new ConditionOrWrapper().eq("serverId", server.getId()).in("locationId", locationIds), Param.class);

		// 反向插入,保证列表与输入框对应
		Collections.reverse(paramList);
		for (Param param : paramList) {
			param.setServerId(server.getId());
			sqlHelper.insert(param);
		}

		List<Location> locationOlds = sqlHelper.findListByQuery(new ConditionAndWrapper().eq("serverId", server.getId()), Location.class);
		sqlHelper.deleteByQuery(new ConditionAndWrapper().eq("serverId", server.getId()), Location.class);

		if (locations != null) {
			// 反向插入,保证列表与输入框对应
			Collections.reverse(locations);

			// 迴圈裡會清掉送來的 id，先收集這次已用 id 認領的舊 location
			Set<String> claimedIds = new HashSet<String>();
			for (Location location : locations) {
				for (Location old : locationOlds) {
					if (StrUtil.isNotBlank(location.getId()) && location.getId().equals(old.getId())) {
						claimedIds.add(old.getId());
					}
				}
			}

			for (Location location : locations) {
				location.setServerId(server.getId());
				location.setDescr(findLocationDescr(locationOlds, claimedIds, location));
				// 送來的 id 只用來對回舊描述，寫入前清掉，避免覆寫別的 location
				location.setId(null);
				sqlHelper.insert(location);

				paramList = new ArrayList<Param>();
				if (StrUtil.isNotEmpty(location.getLocationParamJson()) && JSONUtil.isJson(location.getLocationParamJson())) {
					paramList = JSONUtil.toList(JSONUtil.parseArray(location.getLocationParamJson()), Param.class);
				}

				// 反向插入,保证列表与输入框对应
				Collections.reverse(paramList);
				for (Param param : paramList) {
					param.setLocationId(location.getId());
					sqlHelper.insert(param);
				}
			}
		}
	}

	// 找到location的描述：先用舊 id 對回（描述是 null 也不再往下比），再用 path + type（跳過已被別列用 id 認領的舊 location）
	private String findLocationDescr(List<Location> locationOlds, Set<String> claimedIds, Location locationNew) {
		if (StrUtil.isNotBlank(locationNew.getId())) {
			for (Location location : locationOlds) {
				if (locationNew.getId().equals(location.getId())) {
					return location.getDescr();
				}
			}
		}

		for (Location location : locationOlds) {
			if (claimedIds.contains(location.getId())) {
				continue;
			}
			if (Objects.equals(location.getPath(), locationNew.getPath()) && Objects.equals(location.getType(), locationNew.getType())) {
				return location.getDescr();
			}
		}

		return null;
	}

//	private void clearDef() {
//		List<Server> servers = sqlHelper.findListByQuery(new ConditionAndWrapper().eq("def", 1), Server.class);
//		for (Server server : servers) {
//			server.setDef(0);
//			sqlHelper.updateById(server);
//		}
//	}

	/**
	 * E-529：反向代理的 proxyType 只有 0（HTTP）、1（TCP）、2（UDP），ConfService 也只產生這三種；
	 * 其他值存進去後會在產生設定時被靜默略過。null 代表請求沒帶，由呼叫端決定是否允許。
	 */
	public boolean isValidProxyType(Integer proxyType) {
		return proxyType == null || proxyType == 0 || proxyType == 1 || proxyType == 2;
	}

	/**
	 * E-527／E-528：TCP/UDP 反向代理（proxyType 不為 0）必須指向存在且類型為 TCP/UDP 的負載均衡，
	 * 否則會產生沒有 proxy_pass 的 stream server。HTTP（proxyType 為 0 或未指定）不檢查。
	 * 後台存檔與對外 API 共用；部分欄位更新時由呼叫端先補上既有值再傳進來。
	 */
	public boolean lacksStreamUpstream(Integer proxyType, String proxyUpstreamId) {
		// 呼叫端已先用 isValidProxyType 擋掉 0、1、2 以外的值

		if (proxyType == null || proxyType == 0) {
			return false;
		}
		Upstream upstream = StrUtil.isEmpty(proxyUpstreamId) ? null : sqlHelper.findById(proxyUpstreamId, Upstream.class);
		return upstream == null || upstream.getProxyType() == null || upstream.getProxyType() != 1;
	}

	public void addOverTcp(Server server, String serverParamJson) {
		if (server.getServerName() != null) {
			server.setServerName(ConfValueUtils.normalizeServerName(server.getServerName()));
		}
		sqlHelper.insertOrUpdate(server);

		List<String> locationIds = sqlHelper.findIdsByQuery(new ConditionAndWrapper().eq("serverId", server.getId()), Location.class);
		sqlHelper.deleteByQuery(new ConditionOrWrapper().eq("serverId", server.getId()).in("locationId", locationIds), Param.class);
		List<Param> paramList = new ArrayList<Param>();
		if (StrUtil.isNotEmpty(serverParamJson) && JSONUtil.isTypeJSON(serverParamJson)) {
			paramList = JSONUtil.toList(JSONUtil.parseArray(serverParamJson), Param.class);
		}
		
		// 反向插入,保证列表与输入框对应
		Collections.reverse(paramList);
		for (Param param : paramList) {
			param.setServerId(server.getId());
			sqlHelper.insert(param);
		}

		sqlHelper.deleteByQuery(new ConditionAndWrapper().eq("serverId", server.getId()), Location.class);
	}

	public List<Server> getListByProxyType(String[] proxyType) {
		Sort sort = new Sort().add("seq", Direction.DESC);
		return sqlHelper.findListByQuery(new ConditionAndWrapper().in("proxyType", proxyType), sort, Server.class);
	}

	public void importServer(String nginxPath) throws Exception {
		NgxConfig conf;
		try {
			conf = NgxConfig.read(filteredConfig(nginxPath));
		} catch (IOException e) {
			logger.error(e.getMessage(), e);
			throw new Exception("文件读取失败");
		}

		List<NgxEntry> servers = conf.findAll(NgxConfig.BLOCK, "server");
		servers.addAll(conf.findAll(NgxConfig.BLOCK, "http", "server"));

		// 翻转一下,便于插入顺序和生成时一样
		Collections.reverse(servers);

		for (NgxEntry ngxEntry : servers) {
			NgxBlock serverNgx = (NgxBlock) ngxEntry;
			NgxParam serverName = serverNgx.findParam("server_name");
			Server server = new Server();
			if (serverName == null) {
				server.setServerName("");
			} else {
				server.setServerName(serverName.getValue());
			}

			server.setProxyType(0);

			// 设置server
			List<NgxEntry> listens = serverNgx.findAll(NgxConfig.PARAM, "listen");
			for (NgxEntry item : listens) {
				NgxParam param = (NgxParam) item;

				if (server.getListen() == null) {
					server.setListen((String) param.getValues().toArray()[0]);
				}

				if (param.getTokens().stream().anyMatch(item2 -> "ssl".equals(item2.getToken()))) {
					server.setSsl(1);
					NgxParam key = serverNgx.findParam("ssl_certificate_key");
					NgxParam perm = serverNgx.findParam("ssl_certificate");
					server.setKey(key == null ? "" : key.getValue());
					server.setPem(perm == null ? "" : perm.getValue());
				}

				if (param.getTokens().stream().anyMatch(item2 -> "http2".equals(item2.getToken()))) {
					server.setHttp2(1);
				}
			}

			long rewriteCount = serverNgx.getEntries().stream().filter(item -> {
				if (item instanceof NgxBlock) {
					NgxBlock itemNgx = (NgxBlock) item;
					if (itemNgx.getEntries().toString().contains("rewrite")) {
						return true;
					}
					return false;
				}
				return false;
			}).count();

			if (rewriteCount > 0) {
				server.setRewrite(1);
			} else {
				server.setRewrite(0);
			}

			// 设置location
			List<Location> locations = new ArrayList<>();
			List<NgxEntry> locationBlocks = serverNgx.findAll(NgxBlock.class, "location");
            NgxBlock locationBlockTemp;
			for (NgxEntry item : locationBlocks) {
				Location location = new Location();
				// 目前只支持http段的 proxy_pass
				locationBlockTemp = (NgxBlock) item;
				
				NgxParam proxyPassParam = locationBlockTemp.findParam("proxy_pass");

				location.setPath(((NgxBlock) item).getValue());
				// 如果没有proxy_pass type 0,说明可能是静态文件夹映射 type 1
				if (proxyPassParam != null) {
					location.setValue(proxyPassParam.getValue());
					location.setType(0);
				} else {
					NgxParam rootParam = ((NgxBlock) item).findParam("root");
					if (rootParam == null) {
						rootParam = ((NgxBlock) item).findParam("alias");
					}
					if (rootParam == null) {
						continue;
					}

					location.setRootType(rootParam.getName());
					location.setRootPath(rootParam.getValue());

					NgxParam indexParam = ((NgxBlock) item).findParam("index");
					if (indexParam != null) {
						location.setRootPage(indexParam.getValue());
					}

					location.setType(1);
				}
				location.setLocationParamJson(getParamJsonFromLocationBlock(locationBlockTemp));
				location.setHeader(0);
				locations.add(location);
			}

			server.setDef(0);
			server.setSeq(SnowFlakeUtils.getId());
			addOver(server, "", locations);
		}
	}
	
	private String getParamJsonFromLocationBlock(NgxBlock locationBlock){
		
		List<String>  proxyConfigList = Lists.newArrayList("proxy_http_version", "proxy_redirect",
				"proxy_set_header", "proxy_cache", "proxy_cache_valid", "proxy_cache_key", "proxy_connect_timeout",
				"proxy_read_timeout", "proxy_send_timeout", "proxy_buffer_size", "proxy_buffers",
				"proxy_busy_buffers_size", "proxy_cookie_path","proxy_intercept_errors","proxy_request_buffering",
				"proxy_buffering",
				"proxy_ignore_client_abort","expires","add_header","client_max_body_size"
		);
		
		Collection<NgxEntry> entries = locationBlock.getEntries();
		List<NgxEntry> paramsTemp;
		JSONObject paramJsonTemp = null;
		JSONArray paramJsonArray = new JSONArray();
		NgxParam ngxParamTemp;
		for (String proxyConfig : proxyConfigList) {
			paramsTemp = locationBlock.findAll(NgxParam.class,proxyConfig);
			if (paramsTemp != null && !paramsTemp.isEmpty()){
				
				for (NgxEntry paramEntry : paramsTemp) {
					ngxParamTemp = (NgxParam) paramEntry;
					ngxParamTemp.getName();
					paramJsonTemp = new JSONObject();
					paramJsonTemp.put("name",ngxParamTemp.getName());
					paramJsonTemp.put("value",ngxParamTemp.getValue());
					paramJsonArray.add(paramJsonTemp);
				}
			}
			
		}
		if (!paramJsonArray.isEmpty()){
			return paramJsonArray.toString();
		}else {
			return null;
		}
		
	}

	// 保留原本的整行註解過濾，直接交給解析器，避免依賴暫存目錄的寫入權限。
	private ByteArrayInputStream filteredConfig(String nginxPath) {
		StringBuilder config = new StringBuilder();
		for (String line : FileUtil.readLines(nginxPath, CharsetUtil.CHARSET_UTF_8)) {
			if (!line.trim().startsWith("#")) {
				config.append(line).append('\n');
			}
		}
		return new ByteArrayInputStream(config.toString().getBytes(CharsetUtil.CHARSET_UTF_8));
	}

	public void setSeq(String serverId, Integer seqAdd) {
		Server server = sqlHelper.findById(serverId, Server.class);

		List<Server> serverList = sqlHelper.findAll(new Sort("seq", Direction.DESC), Server.class);
		if (serverList.size() > 0) {
			Server tagert = null;
			if (seqAdd < 0) {
				// 下移
				for (int i = 0; i < serverList.size(); i++) {
					if (serverList.get(i).getSeq() < server.getSeq()) {
						tagert = serverList.get(i);
						break;
					}
				}
			} else {
				// 上移
				//System.out.println(server.getSeq());
				for (int i = serverList.size() - 1; i >= 0; i--) {
					//System.out.println(serverList.get(i).getSeq());
					if (serverList.get(i).getSeq() > server.getSeq()) {
						tagert = serverList.get(i);
						break;
					}
				}
			}

			if (tagert != null) {

				System.err.println("tagert:" + tagert.getServerName() + tagert.getListen());
				System.err.println("server:" + server.getServerName() + server.getListen());

				// 交换seq
				Long seq = tagert.getSeq();
				tagert.setSeq(server.getSeq());
				server.setSeq(seq);

				sqlHelper.updateById(tagert);
				sqlHelper.updateById(server);
			}
		}
	}
}
