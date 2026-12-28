package com.cym.service;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.HomeConfig;
import com.cym.ext.AsycPack;
import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
import com.cym.ext.ConfPayload;
import com.cym.model.AsnRule;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.model.Basic;
import com.cym.model.Cert;
import com.cym.model.CertCode;
import com.cym.model.DenyAllow;
import com.cym.model.GeoRule;
import com.cym.model.Http;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Password;
import com.cym.model.Server;
import com.cym.model.Stream;
import com.cym.model.Template;
import com.cym.model.Upstream;
import com.cym.model.UpstreamServer;
import com.cym.sqlhelper.bean.Sort;
import com.cym.sqlhelper.bean.Sort.Direction;
import com.cym.sqlhelper.utils.ConditionAndWrapper;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.ImportFileGuard;
import com.cym.utils.ListenPortRule;
import com.cym.utils.MessageUtils;
import com.cym.utils.ConfDirWriter;
import com.cym.utils.ConfSupportFiles;
import com.cym.utils.NginxPathGuard;
import com.cym.utils.NginxPathGuard.Kind;
import com.cym.utils.SystemTool;
import com.cym.utils.TelnetUtils;
import com.cym.utils.PemFileCheck;
import com.cym.utils.ToolUtils;
import com.cym.utils.RawBlockRenderer;
import com.cym.utils.NginxBlockCodec;
import com.cym.utils.ConfValueUtils;
import com.cym.utils.CountryCodes;
import com.github.odiszapc.nginxparser.NgxBlock;
import com.github.odiszapc.nginxparser.NgxConfig;
import com.github.odiszapc.nginxparser.NgxDumper;
import com.github.odiszapc.nginxparser.NgxEntry;
import com.github.odiszapc.nginxparser.NgxParam;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.io.FileUtil;
import cn.hutool.core.io.IORuntimeException;
import cn.hutool.core.util.RuntimeUtil;
import cn.hutool.core.util.StrUtil;

@Component
public class ConfService {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	UpstreamService upstreamService;
	@Inject
	SettingService settingService;
	@Inject
	MessageUtils m;
	@Inject
	ServerService serverService;
	@Inject
	LocationService locationService;
	@Inject
	ParamService paramService;
	@Inject
	SqlHelper sqlHelper;
	@Inject
	TemplateService templateService;
	@Inject
	OperateLogService operateLogService;
	@Inject
	HomeConfig homeConfig;
	@Inject
	CertService certService;
	@Inject
	DenyAllowService denyAllowService;
	@Inject
	NginxService nginxService;
	@Inject
	CrowdSecNginxConf crowdSecNginxConf;
	/** E-723：替換、校驗暫存與狀態端點暫存區共用的寫檔元件；不是注入的，測試換成帶接點的那一個 */
	ConfDirWriter confDirWriter = new ConfDirWriter();

	public synchronized ConfExt buildConf(Boolean decompose, Boolean check) {
		return buildConf(decompose, check, null);
	}

	/** E-485：明確指定帶或不帶 QPS 監控區塊，不看 qpsMonitorState；供 StatusEndpointApplier 產生套用前後的設定 */
	public synchronized ConfExt buildConf(Boolean decompose, Boolean check, boolean qpsMonitor) {
		return buildConf(decompose, check, null, qpsMonitor);
	}

	private ConfExt buildConf(Boolean decompose, Boolean check, Stream previewDraft) {
		return buildConf(decompose, check, previewDraft, null);
	}

	/** @param qpsMonitor null 表示依 qpsMonitorState 決定是否帶 QPS 監控區塊 */
	private ConfExt buildConf(Boolean decompose, Boolean check, Stream previewDraft, Boolean qpsMonitor) {
		ConfExt confExt = new ConfExt();
		confExt.setFileList(new ArrayList<>());

//		String nginxPath = settingService.get("nginxPath");
//		if (check) {
//			nginxPath = homeConfig.home + "temp/nginx.conf";
//		}
		try {

			NgxConfig ngxConfig = new NgxConfig();
			Map<String, String> rawBlocks = new LinkedHashMap<>();

			// 載入資料庫中已啟用且磁碟上存在的模組（Linux 環境）
			if (SystemTool.isLinux()) {
				List<String> modulePaths = nginxService.getEnabledModulePaths();
				for (String path : modulePaths) {
					NgxParam ngxParam = new NgxParam();
					ngxParam.addValue("load_module " + path);
					ngxConfig.addEntry(ngxParam);
				}
			}

			// 获取基本参数（跳過 load_module，已由自動偵測處理）
			List<Basic> basicList = sqlHelper.findAll(new Sort("seq", Direction.ASC), Basic.class);
			for (Basic basic : basicList) {
				if ("load_module".equals(basic.getName().trim())) {
					continue; // 跳過，由自動偵測處理
				}
				NgxParam ngxParam = new NgxParam();
				ngxParam.addValue(ConfValueUtils.buildParamLine(basic.getName(), basic.getValue()));
				ngxConfig.addEntry(ngxParam);
			}

			// 获取http
			List<Http> httpList = sqlHelper.findAll(new Sort("seq", Direction.ASC), Http.class);
			boolean hasHttp = false;
			NgxBlock ngxBlockHttp = new NgxBlock();
			ngxBlockHttp.addValue("http");
			for (Http http : httpList) {
				if (http.getEnable() == null || !http.getEnable()) {
					continue;
				}

				// 區塊模式 map：原文輸出，不經 legacy formatter
				if (http.isBlockMode()) {
					addRawBlockEntry(ngxBlockHttp, rawBlocks,
							RawBlockRenderer.render(http.getName(), http.getRawContent(), "http-map"));
					hasHttp = true;
					continue;
				}

				// 跳過靜態 ASN map 條目（改由 AsnRule 表動態產生）
				if ("map".equals(http.getName()) && http.getValue() != null && http.getValue().contains("geoip2_data_asn")) {
					continue;
				}

				NgxParam ngxParam = new NgxParam();
				ngxParam.addValue(ConfValueUtils.buildParamLine(http.getName(), http.getValue()));
				ngxBlockHttp.addEntry(ngxParam);

				hasHttp = true;
			}

			// 自動套用 def 含 http 的模板參數到 http{} 頂層（def 可多選）
			boolean templateHasResolver = false;
			for (Template tpl : sqlHelper.findAll(Template.class)) {
				if (!com.cym.utils.TemplateDefUtils.contains(tpl.getDef(), "http")) {
					continue;
				}
				List<Param> tplParams = sqlHelper.findListByQuery(
						new ConditionAndWrapper().eq(Param::getTemplateId, tpl.getId()), Param.class);
				for (Param p : tplParams) {
					if (StrUtil.isEmpty(p.getName())) {
						continue;
					}
					if ("resolver".equals(p.getName().trim())) {
						templateHasResolver = true;
					}
					NgxParam ngxParam = new NgxParam();
					ngxParam.addValue(p.getName().trim() + (StrUtil.isNotEmpty(p.getValue()) ? " " + p.getValue().trim() : ""));
					ngxBlockHttp.addEntry(ngxParam);
					hasHttp = true;
				}
			}

			// 自動補齊缺失的 shared memory zone 定義
			// 當 server/location 使用了 limit_conn 或 limit_req，但 http 區塊沒有對應的 zone 定義時自動注入
			autoInjectMissingZones(httpList, ngxBlockHttp);

			// 黑白名单(中央規則全站生效)
			buildDenyAllow(ngxBlockHttp, "http", confExt);

			// 白名單 geo 與國家存取控制 map — 各自拆成 include 檔，nginx.conf 只留 include
			buildAllowlistGeo(ngxBlockHttp, confExt);
			if (buildGeoMaps(ngxBlockHttp, confExt)) {
				hasHttp = true;
			}

			// CrowdSec Lua bouncer — 金鑰、位址、模組與包裝檔都齊全才寫設定檔並加 include
			// 寫入失敗只略過 CrowdSec，不能讓整份 nginx 設定產生失敗
			boolean crowdSecReady = false;
			if (crowdSecNginxConf != null && crowdSecNginxConf.isActive()) {
				try {
					crowdSecNginxConf.writeBouncerConf();
					crowdSecReady = true;
				} catch (Exception e) {
					logger.error("CrowdSec bouncer config could not be written; skipping CrowdSec for this build: " + e.getMessage());
				}
			}
			if (crowdSecReady) {
				String filename = addConfFile(confExt, "crowdsec_http.conf",
						crowdSecNginxConf.buildHttpLines(!templateHasResolver && !hasEnabledResolver(httpList)));
				NgxParam crowdsecInclude = new NgxParam();
				crowdsecInclude.addValue("include " + filename);
				ngxBlockHttp.addEntry(crowdsecInclude);
				hasHttp = true;
			}

			// ASN 封鎖 map — deprecated primary path; only when asn.nginxMapEnabled=true.
			// Default false: CrowdSec range bans (AsBlockIntent) are the product primary path.
			// Seed templates with if ($blocked_asn) remain for operators who re-enable the map.
			boolean asnNginxMapEnabled = "true".equals(settingService.get("asn.nginxMapEnabled"));
			if (asnNginxMapEnabled) {
				List<AsnRule> asnRules = sqlHelper.findAll(AsnRule.class);
				boolean hasEnabledAsn = false;
				NgxBlock asnMapBlock = new NgxBlock();
				asnMapBlock.addValue("map $geoip2_data_asn $blocked_asn");
				NgxParam asnDefault = new NgxParam();
				asnDefault.addValue("default 0");
				asnMapBlock.addEntry(asnDefault);
				for (AsnRule asnRule : asnRules) {
					if (asnRule.getEnable() != null && asnRule.getEnable() && StrUtil.isNotBlank(asnRule.getAsn())) {
						NgxParam asnParam = new NgxParam();
						asnParam.addValue(asnRule.getAsn().trim() + " 1");
						asnMapBlock.addEntry(asnParam);
						hasEnabledAsn = true;
					}
				}
				if (hasEnabledAsn) {
					ngxBlockHttp.addEntry(asnMapBlock);
					hasHttp = true;
				}
			}

			// 添加upstream
			NgxParam ngxParam;
			List<Upstream> upstreams = upstreamService.getListByProxyType(0);

			for (Upstream upstream : upstreams) {
				if (upstream.isBlockMode()) {
					String rawBlock = RawBlockRenderer.render("upstream " + upstream.getName(), upstream.getRawContent(), "http-upstream");
					hasHttp = true;
					if (decompose) {
						String filename = addRawConfFile(confExt, "upstreams." + upstream.getName() + ".conf", rawBlock);
						ngxParam = new NgxParam();
						ngxParam.addValue("include " + filename);
						ngxBlockHttp.addEntry(ngxParam);
					} else {
						addRawBlockEntry(ngxBlockHttp, rawBlocks, rawBlock);
					}
					continue;
				}
				NgxBlock ngxBlockServer = new NgxBlock();
				ngxBlockServer.addValue("upstream " + upstream.getName().trim());

				if (StrUtil.isNotEmpty(upstream.getDescr())) {
					String[] descrs = upstream.getDescr().split("\n");
					for (String d : descrs) {
						ngxParam = new NgxParam();
						ngxParam.addValue("# " + d);
						ngxBlockServer.addEntry(ngxParam);
					}

				}

				if (StrUtil.isNotEmpty(upstream.getTactics())) {
					ngxParam = new NgxParam();
					ngxParam.addValue(upstream.getTactics());
					ngxBlockServer.addEntry(ngxParam);
				}

				// 自定义参数 - 前置模式 (position=1)
				List<Param> paramList = paramService.getListByTypeId(upstream.getId(), "upstream");
				for (Param param : paramList) {
					if (param.getPosition() != null && param.getPosition() == 1) {
						setSameParam(param, ngxBlockServer);
					}
				}

				List<UpstreamServer> upstreamServers = upstreamService.getUpstreamServers(upstream.getId());
				for (UpstreamServer upstreamServer : upstreamServers) {
					if (upstreamServer.getEnable()  == 1) {
						ngxParam = new NgxParam();
						ngxParam.addValue("server " + buildNodeStr(upstreamServer));
						ngxBlockServer.addEntry(ngxParam);
					}
				}

				// 自定义参数 - 追加模式 (position=0 或 null，默认)
				for (Param param : paramList) {
					if (param.getPosition() == null || param.getPosition() == 0) {
						setSameParam(param, ngxBlockServer);
					}
				}

				hasHttp = true;

				if (decompose) {
					String filename = addConfFile(confExt, "upstreams." + upstream.getName() + ".conf", ngxBlockServer);

					ngxParam = new NgxParam();
					ngxParam.addValue("include " + filename);
					ngxBlockHttp.addEntry(ngxParam);

				} else {
					ngxBlockHttp.addEntry(ngxBlockServer);
				}

			}

			// 添加server
			List<Server> servers = serverService.getListByProxyType(new String[] { "0" });
			for (Server server : servers) {
				if (server.getEnable() == null || !server.getEnable()) {
					continue;
				}

				NgxBlock ngxBlockServer = buildServerOrSkip(server, confExt, ngxConfig);
				if (ngxBlockServer == null) {
					continue;
				}
				hasHttp = true;

				// 是否需要分解
				if (decompose) {
					String name = "all";

					String serverName = ConfValueUtils.normalizeServerName(server.getServerName());
					if (StrUtil.isNotEmpty(serverName)) {
						name = serverName;
					}

					String filename = addConfFile(confExt, name + ".conf", ngxBlockServer);

					ngxParam = new NgxParam();
					ngxParam.addValue("include " + filename);

					if (noContain(ngxBlockHttp, ngxParam)) {
						ngxBlockHttp.addEntry(ngxParam);
					}

				} else {
					ngxBlockHttp.addEntry(ngxBlockServer);
				}

			}
			// E-485：首頁 QPS 監控端點固定放在主設定檔 http 區塊最後，拆分模式也一樣
			QpsMonitorConf.Settings qpsSettings = QpsMonitorConf.read(settingService);
			boolean qps = qpsMonitor != null ? qpsMonitor : QpsMonitorConf.emitsBlock(qpsSettings.state());
			if (qps) {
				if (qpsSettings.endpoint() == null) {
					logger.warn("qps monitor port or token is invalid; the status endpoint block is skipped");
				} else {
					addRawBlockEntry(ngxBlockHttp, rawBlocks,
							QpsMonitorConf.render(qpsSettings.endpoint().port(), qpsSettings.endpoint().token(), crowdSecReady));
					hasHttp = true;
				}
			}

			// TCP/UDP转发
			// 创建stream
			List<Stream> streamList = new ArrayList<>(sqlHelper.findAll(new Sort("seq", Direction.ASC), Stream.class));
			if (previewDraft != null) {
				if (StrUtil.isEmpty(previewDraft.getId())) {
					streamList.add(previewDraft);
				} else {
					int replaceIndex = -1;
					for (int i = 0; i < streamList.size(); i++) {
						if (previewDraft.getId().equals(streamList.get(i).getId())) {
							replaceIndex = i;
							break;
						}
					}
					if (replaceIndex < 0) {
						throw new IllegalArgumentException("stream_not_found");
					}
					streamList.set(replaceIndex, previewDraft);
				}
			}
			boolean hasStream = false;
			NgxBlock ngxBlockStream = new NgxBlock();
			ngxBlockStream.addValue("stream");
			for (Stream stream : streamList) {
				if (stream.isBlockMode()) {
					String rawBlock = RawBlockRenderer.render(stream.getName(), stream.getRawContent(), "stream-child");
					addRawBlockEntry(ngxBlockStream, rawBlocks, rawBlock);
					hasStream = true;
					continue;
				}
				ngxParam = new NgxParam();
				ngxParam.addValue(ConfValueUtils.buildParamLine(stream.getName(), stream.getValue()));
				ngxBlockStream.addEntry(ngxParam);

				hasStream = true;
			}

			// 自動套用 def 含 stream 的模板參數到 stream{} 頂層（def 可多選，逗號分隔）
			// 僅允許 stream 合法頂層指令；禁止 if/add_header 等 HTTP 專用
			// zone 類必須先於 limit_conn 輸出
			List<Param> streamAutoParams = new ArrayList<>();
			for (Template tpl : sqlHelper.findAll(Template.class)) {
				if (!com.cym.utils.TemplateDefUtils.contains(tpl.getDef(), "stream")) {
					continue;
				}
				List<Param> tplParams = sqlHelper.findListByQuery(
						new ConditionAndWrapper().eq(Param::getTemplateId, tpl.getId()), Param.class);
				for (Param p : tplParams) {
					if (StrUtil.isEmpty(p.getName())) {
						continue;
					}
					if (!isSafeStreamTopLevelDirective(p.getName().trim())) {
						logger.warn("skip auto stream template param (not valid in stream{{}}): {} from template {}",
								p.getName(), tpl.getName());
						continue;
					}
					streamAutoParams.add(p);
				}
			}
			streamAutoParams.sort((a, b) -> Integer.compare(streamDirectiveOrder(a.getName()), streamDirectiveOrder(b.getName())));
			for (Param p : streamAutoParams) {
				ngxParam = new NgxParam();
				ngxParam.addValue(p.getName().trim() + (StrUtil.isNotEmpty(p.getValue()) ? " " + p.getValue().trim() : ""));
				ngxBlockStream.addEntry(ngxParam);
				hasStream = true;
			}

			// 黑白名单(中央規則全站生效)
			buildDenyAllow(ngxBlockStream, "stream", confExt);

			// 添加upstream
			upstreams = upstreamService.getListByProxyType(1);
			for (Upstream upstream : upstreams) {
				if (upstream.isBlockMode()) {
					String rawBlock = RawBlockRenderer.render("upstream " + upstream.getName(), upstream.getRawContent(), "stream-upstream");
					hasStream = true;
					if (decompose) {
						String filename = addRawConfFile(confExt, "upstreams." + upstream.getName() + ".conf", rawBlock);
						ngxParam = new NgxParam();
						ngxParam.addValue("include " + filename);
						ngxBlockStream.addEntry(ngxParam);
					} else {
						addRawBlockEntry(ngxBlockStream, rawBlocks, rawBlock);
					}
					continue;
				}
				NgxBlock ngxBlockServer = buildBlockUpstream(upstream);

				if (decompose) {
					String filename = addConfFile(confExt, "upstreams." + upstream.getName() + ".conf", ngxBlockServer);

					ngxParam = new NgxParam();
					ngxParam.addValue("include " + filename);
					ngxBlockStream.addEntry(ngxParam);
				} else {
					ngxBlockStream.addEntry(ngxBlockServer);
				}

				hasStream = true;
			}

			// 添加server
			servers = serverService.getListByProxyType(new String[] { "1", "2" });
			for (Server server : servers) {
				if (server.getEnable() == null || !server.getEnable()) {
					continue;
				}

				// E-527：找不到 TCP/UDP 負載均衡就整個略過，不產生沒有 proxy_pass 的 stream server
				if (findStreamUpstream(server) == null) {
					logger.warn("skip stream server (listen {}, id {}): TCP/UDP upstream {} not found", server.getListen(), server.getId(), server.getProxyUpstreamId());
					ngxParam = new NgxParam();
					ngxParam.addValue(skippedStreamServerComment(server));
					ngxConfig.addEntry(ngxParam);
					continue;
				}

				NgxBlock ngxBlockServer = buildServerOrSkip(server, confExt, ngxConfig);
				if (ngxBlockServer == null) {
					continue;
				}

				if (decompose) {
					String type = "";
					if (server.getProxyType() == 0) {
						type = "http";
					} else if (server.getProxyType() == 1) {
						type = "tcp";
					} else if (server.getProxyType() == 2) {
						type = "udp";
					}

					String filename = addConfFile(confExt, type + "." + server.getListen() + ".conf", ngxBlockServer);

					ngxParam = new NgxParam();
					ngxParam.addValue("include " + filename);
					ngxBlockStream.addEntry(ngxParam);
				} else {
					ngxBlockStream.addEntry(ngxBlockServer);
				}

				hasStream = true;
			}

			// 先收齊兩個迴圈的略過註解，再依序輸出 http 與 stream。
			if (hasHttp) {
				ngxConfig.addEntry(ngxBlockHttp);
			}
			if (hasStream) {
				ngxConfig.addEntry(ngxBlockStream);
			}

			String conf = ToolUtils.formatConf(ToolUtils.handleConf(new NgxDumper(ngxConfig).dump()));
			// 将多个;替换成单一;
			while (conf.contains(";;")) {
				conf = conf.replaceAll(";;", ";");
			}

			confExt.setConf(restoreRawBlocks(conf, rawBlocks));

			// fileList 排序
			Collections.sort(confExt.getFileList(), new Comparator<ConfFile>() {

				@Override
				public int compare(ConfFile o1, ConfFile o2) {
					return o1.getName().compareTo(o2.getName());
				}

			});

			return confExt;
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
		}

		return null;
	}

	/** Build the complete effective Stream context with one unsaved child draft overlaid. */
	public String previewStreamBlock(String id, String header, String rawContent) {
		NginxBlockCodec.validate(header, rawContent, "stream-child");
		Stream draft = new Stream();
		draft.setName(header.trim());
		draft.setRawContent(rawContent == null ? "" : rawContent);
		draft.setConfigMode("block");
		if (StrUtil.isNotEmpty(id)) {
			Stream existing = sqlHelper.findById(id, Stream.class);
			if (existing == null) {
				throw new IllegalArgumentException("stream_not_found");
			}
			draft.setId(existing.getId());
			draft.setSeq(existing.getSeq());
		} else {
			draft.setSeq(Long.MAX_VALUE);
		}
		ConfExt generated = buildConf(false, false, draft);
		if (generated == null) {
			throw new IllegalStateException("stream_preview_generation_failed");
		}
		String streamBlock = findTopLevelStreamBlock(generated.getConf());
		if (streamBlock == null) {
			throw new IllegalStateException("stream_preview_generation_failed");
		}
		return streamBlock;
	}

	/** Render the persisted Stream context for the existing page-level Preview action. */
	public String previewStream() {
		ConfExt generated = buildConf(false, false);
		if (generated == null) {
			throw new IllegalStateException("stream_preview_generation_failed");
		}
		String streamBlock = findTopLevelStreamBlock(generated.getConf());
		return streamBlock == null ? "stream {\n\n}" : streamBlock;
	}

	/** Locate the generated top-level stream block without parsing and re-dumping raw child text. */
	private String findTopLevelStreamBlock(String conf) {
		int candidate = -1;
		int depth = 0;
		char quote = 0;
		boolean escaped = false;
		boolean comment = false;
		boolean tokenBoundary = true;
		for (int i = 0; i < conf.length(); i++) {
			char ch = conf.charAt(i);
			if (comment) {
				if (ch == '\n' || ch == '\r') {
					comment = false;
					tokenBoundary = true;
				}
				continue;
			}
			if (quote != 0) {
				if (escaped) escaped = false;
				else if (ch == '\\') escaped = true;
				else if (ch == quote) {
					quote = 0;
					tokenBoundary = false;
				}
				continue;
			}
			if (ch == '\\') {
				if (i + 1 < conf.length()) i++;
				tokenBoundary = false;
				continue;
			}
			if (tokenBoundary && ch == '#') {
				comment = true;
				continue;
			}
			if (ch == '\'' || ch == '"') {
				quote = ch;
				tokenBoundary = false;
				continue;
			}
			if (ch == '$' && i + 1 < conf.length() && conf.charAt(i + 1) == '{') {
				int end = conf.indexOf('}', i + 2);
				if (end >= 0) i = end;
				tokenBoundary = false;
				continue;
			}
			if (tokenBoundary && depth == 0 && conf.startsWith("stream", i)
					&& (i + 6 == conf.length() || !isNginxWordChar(conf.charAt(i + 6)))) {
				int next = i + 6;
				while (next < conf.length() && Character.isWhitespace(conf.charAt(next))) next++;
				if (next < conf.length() && conf.charAt(next) == '{') candidate = i;
			}
			if (Character.isWhitespace(ch)) {
				tokenBoundary = true;
				continue;
			}
			if (ch == '{') {
				depth++;
				tokenBoundary = true;
			}
			else if (tokenBoundary && ch == '}' && depth > 0) {
				depth--;
				tokenBoundary = true;
				if (depth == 0 && candidate >= 0) return conf.substring(candidate, i + 1);
			} else if (ch == ';') tokenBoundary = true;
			else tokenBoundary = false;
		}
		return null;
	}

	private boolean isNginxWordChar(char ch) {
		return Character.isLetterOrDigit(ch) || ch == '_' || ch == '$' || ch == '-';
	}

	/** precheckConf 等校驗鎖與等 nginx -t 的秒數，逾時都算 SKIPPED；測試可調短 */
	long precheckTimeoutSeconds = NginxTestService.precheckTimeoutSeconds();
	Function<String, String> precheckExec = cmd -> {
		try {
			return NginxTestService.execWithTimeout(cmd, precheckTimeoutSeconds);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new NginxTestService.NginxTimeoutException("nginx precheck interrupted", "");
		}
	};

	/**
	 * 用「目前 DB 狀態」build 出 nginx.conf，寫臨時檔後跑 nginx -t 語法預檢。
	 * @return null=預檢通過；"SKIPPED"=nginxExe 未設定、無法執行、逾時或等不到校驗鎖，略過；其他字串=nginx -t 錯誤訊息。
	 * E-538：不 synchronized。呼叫端 HttpController.saveEnable 已是 synchronized，buildConf 也自己取鎖；
	 * 等校驗鎖時若握著 ConfService 的鎖，會讓所有 buildConf 跟著卡住。
	 */
	public String precheckConf() {
		String savedExe = settingService.get("nginxExe");
		if (StrUtil.isEmpty(savedExe)) {
			return "SKIPPED";
		}
		String savedDir = StrUtil.nullToEmpty(settingService.get("nginxDir"));
		if (checkedPrecheckPaths(savedExe, savedDir) == null) {
			return "SKIPPED";
		}

		String decompose = settingService.get("decompose");
		boolean decomposeFlag = StrUtil.isNotEmpty(decompose) && decompose.equals("true");
		ConfExt confExt = buildConf(decomposeFlag, false);
		if (confExt == null) {
			return "buildConf failed";
		}

		// E-538：寫 temp 與 nginx -t 要和其他校驗入口共用同一把鎖（buildConf 已在鎖外做完）
		// 等鎖最多 precheckTimeoutSeconds 秒；等不到視同「無法驗證」→ SKIPPED，不回滾使用者設定
		return NginxTestService.tryWithTempLock(precheckTimeoutSeconds, () -> precheckTempLocked(savedExe, savedDir, confExt), () -> {
			logger.warn("其他校驗正在執行，等待逾時({}s),略過語法預檢", precheckTimeoutSeconds);
			return "SKIPPED";
		});
	}

	private record PrecheckPaths(String exe, String dir) {}

	private PrecheckPaths checkedPrecheckPaths(String savedExe, String savedDir) {
		String exe = NginxPathGuard.check(Kind.EXE, savedExe).orElse(null);
		String dir = NginxPathGuard.check(Kind.DIR, savedDir).orElse(null);
		if (exe == null || dir == null) {
			logger.warn("{} is not a safe nginx path, skip precheck", exe == null ? "nginxExe" : "nginxDir");
			return null;
		}
		return new PrecheckPaths(exe, dir);
	}

	private String precheckTempLocked(String savedExe, String savedDir, ConfExt confExt) {
		// 建構設定與等待鎖期間，原本有效的路徑可能已消失。
		if (checkedPrecheckPaths(savedExe, savedDir) == null) {
			return "SKIPPED";
		}
		// 寫臨時檔（共用 writeTempConf，不備份）
		List<String> subContent = new ArrayList<>();
		List<String> subName = new ArrayList<>();
		for (ConfFile cf : confExt.getFileList()) {
			subContent.add(cf.getConf());
			subName.add(cf.getName());
		}
		String fileTemp;
		try {
			fileTemp = writeTempConf(homeConfig.home, confExt.getConf(), subContent, subName);
		} catch (ConfPayload.Invalid e) {
			return m.get("confStr.subNameInvalid");
		}

		// writeTempConf 會重建 temp/，原本在該目錄下的執行檔或 prefix 可能已消失。
		PrecheckPaths paths = checkedPrecheckPaths(savedExe, savedDir);
		if (paths == null) {
			return "SKIPPED";
		}
		String cmd = paths.exe() + " -t -c " + fileTemp;
		if (StrUtil.isNotEmpty(paths.dir())) {
			cmd += " -p " + paths.dir();
		}
		// 「無法驗證」≠「驗證失敗」:nginx 跑不起來(binary 不存在/無權限)或逾時一律 SKIPPED,
		// 不能因此 rollback 使用者設定 — 否則 nginx 異常環境下所有儲存永久被駁回(死鎖)。
		// 執行與逾時共用 NginxTestService.execWithTimeout（E-538）。
		String rs;
		try {
			rs = precheckExec.apply(cmd);
		} catch (NginxTestService.NginxTimeoutException e) {
			logger.warn("nginx -t 逾時({}s),略過語法預檢: {}", precheckTimeoutSeconds, cmd);
			return "SKIPPED";
		} catch (Exception e) {
			logger.warn("nginx 無法執行,略過語法預檢: {}", e.getMessage());
			return "SKIPPED";
		}
		return rs.contains("test is successful") ? null : rs;
	}

	/**
	 * 自動補齊缺失的 shared memory zone 定義。
	 * 當 server/location params 使用了 limit_conn 或 limit_req，
	 * 但 http 區塊沒有對應的 limit_conn_zone / limit_req_zone 時，自動注入預設值。
	 */
	private void autoInjectMissingZones(List<Http> httpList, NgxBlock ngxBlockHttp) {
		// 檢查已啟用的 http 參數中是否已有 zone 定義
		boolean hasConnZone = false;
		boolean hasReqZone = false;
		for (Http http : httpList) {
			if (http.getEnable() != null && http.getEnable()) {
				if ("limit_conn_zone".equals(http.getName().trim())) {
					hasConnZone = true;
				}
				if ("limit_req_zone".equals(http.getName().trim())) {
					hasReqZone = true;
				}
			}
		}

		// 檢查 server/location params 是否引用了 limit_conn 或 limit_req
		if (!hasConnZone) {
			ConditionAndWrapper cond = new ConditionAndWrapper();
			cond.eq("name", "limit_conn");
			Long count = sqlHelper.findCountByQuery(cond, Param.class);
			if (count > 0) {
				NgxParam ngxParam = new NgxParam();
				ngxParam.addValue("limit_conn_zone $binary_remote_addr zone=conn_limit:10m");
				ngxBlockHttp.addEntry(ngxParam);
			}
		}

		if (!hasReqZone) {
			ConditionAndWrapper cond = new ConditionAndWrapper();
			cond.eq("name", "limit_req");
			Long count = sqlHelper.findCountByQuery(cond, Param.class);
			if (count > 0) {
				NgxParam ngxParam = new NgxParam();
				ngxParam.addValue("limit_req_zone $binary_remote_addr zone=req_limit:10m rate=10r/s");
				ngxBlockHttp.addEntry(ngxParam);
			}
		}
	}

	/**
	 * stream{} 頂層允許自動注入的指令白名單（其餘多為 HTTP 專用，誤標 def=stream 時會讓 nginx -t 失敗）。
	 */
	private static boolean isSafeStreamTopLevelDirective(String name) {
		if (name == null) {
			return false;
		}
		String n = name.toLowerCase();
		// 明確禁止
		if ("if".equals(n) || "add_header".equals(n) || "auth_request".equals(n)
				|| "auth_basic".equals(n) || "root".equals(n) || "index".equals(n)
				|| "try_files".equals(n) || "rewrite".equals(n) || "proxy_set_header".equals(n)
				|| "fastcgi_pass".equals(n) || "return".equals(n)) {
			return false;
		}
		// 允許常見 stream 頂層 / 可出現在 stream 的宣告
		return n.startsWith("limit_conn")
				|| n.startsWith("log_format")
				|| n.startsWith("access_log")
				|| n.startsWith("error_log")
				|| n.startsWith("proxy_")
				|| n.startsWith("ssl_")
				|| n.startsWith("geoip2")
				|| n.startsWith("js_")
				|| n.startsWith("keyval")
				|| n.equals("map")
				|| n.equals("geo")
				|| n.equals("split_clients")
				|| n.equals("resolver")
				|| n.equals("resolver_timeout")
				|| n.equals("variables_hash_max_size")
				|| n.equals("variables_hash_bucket_size")
				|| n.equals("preread_buffer_size")
				|| n.equals("preread_timeout")
				|| n.equals("tcp_nodelay")
				|| n.equals("server") // 理論上不應出現在 template param name
				|| n.equals("allow")
				|| n.equals("deny")
				|| n.equals("set")
				|| n.equals("include");
	}

	/** 越小越先輸出：zone 宣告必須在 limit_conn 之前。 */
	private static int streamDirectiveOrder(String name) {
		if (name == null) {
			return 100;
		}
		String n = name.toLowerCase();
		if (n.equals("limit_conn_zone") || n.equals("map") || n.equals("geo") || n.startsWith("geoip2")
				|| n.equals("keyval_zone") || n.equals("js_import") || n.equals("js_path")
				|| n.equals("log_format") || n.startsWith("variables_hash")) {
			return 10;
		}
		if (n.equals("limit_conn_log_level") || n.equals("limit_conn_status") || n.equals("limit_conn_dry_run")) {
			return 20;
		}
		if (n.equals("limit_conn")) {
			return 30;
		}
		return 50;
	}

	/** http 參數中是否已有啟用的 resolver（nginx 不允許同層重複） */
	private boolean hasEnabledResolver(List<Http> httpList) {
		for (Http http : httpList) {
			if (http.getEnable() != null && http.getEnable() && http.getName() != null && "resolver".equals(http.getName().trim())) {
				return true;
			}
		}
		return false;
	}

	/**
	 * 白名單 geo：產生 conf.d/allowlist_http.conf（每次都產生，即使沒有白名單），
	 * 讓 $nwu_allowlist 永遠有定義（"1" 為白名單 IP，其餘 "0"）。
	 */
	private void buildAllowlistGeo(NgxBlock http, ConfExt confExt) {
		List<String> strs = new ArrayList<>();
		strs.add("geo $nwu_allowlist {");
		strs.add("    default 0;");
		for (String ip : collectIps(denyAllowService.listByType("allow"))) {
			strs.add("    " + ip + " 1;");
		}
		strs.add("}");

		String filename = addConfFile(confExt, "allowlist_http.conf", strs);
		NgxParam ngxParam = new NgxParam();
		ngxParam.addValue("include " + filename);
		http.addEntry(ngxParam);
	}

	/**
	 * 國家存取控制 map：產生 conf.d/geo_http.conf。每條規則兩個 map：
	 * $geo_block_xxx（依國家判斷）與 $geo_deny_xxx（白名單 IP 一律不封鎖）。
	 * 沒有任何啟用且有國家的規則時不產生檔案也不加 include。
	 *
	 * @return 是否有加入 include
	 */
	private boolean buildGeoMaps(NgxBlock http, ConfExt confExt) {
		List<String> strs = new ArrayList<>();
		for (GeoRule rule : sqlHelper.findAll(GeoRule.class)) {
			if (rule.getEnable() == null || !rule.getEnable() || StrUtil.isEmpty(rule.getCountries())) {
				continue;
			}

			// 生成唯一的 map 變數名
			String idPart = StrUtil.isEmpty(rule.getServerId()) ? "global" : rule.getServerId().replace("-", "");
			if (idPart.length() > 12) idPart = idPart.substring(0, 12);
			String blockVar = "geo_block_" + idPart;
			String denyVar = "geo_deny_" + idPart;
			boolean allowMode = rule.getMode() == 0;

			// map $geoip2_data_country_code $geo_block_xxx { ... }
			strs.add("map $geoip2_data_country_code $" + blockVar + " {");
			// 白名單模式：預設封鎖(1)，列出的允許(0)；黑名單模式：預設允許(0)，列出的封鎖(1)
			strs.add("    default " + (allowMode ? "1" : "0") + ";");
			// E-554：既有資料照抄可能重複鍵或被注入而讓 nginx 設定壞掉，只輸出兩碼英文字母（轉大寫、去重），其餘略過（不改 DB）
			for (String code : CountryCodes.storedCodes(rule.getCountries())) {
				strs.add("    " + code + (allowMode ? " 0;" : " 1;"));
			}
			int skipped = CountryCodes.unusableCount(rule.getCountries());
			if (skipped > 0) {
				// 只記規則 id 與個數，不寫代碼原文
				logger.warn("GeoRule {} has {} invalid country code(s), skipped in geo_http.conf", rule.getId(), skipped);
			}
			strs.add("}");

			// 白名單 IP 一律放行：只有「不在白名單(0)且國家判定封鎖(1)」才封鎖
			strs.add("map \"$nwu_allowlist:$" + blockVar + "\" $" + denyVar + " {");
			strs.add("    default 0;");
			strs.add("    \"0:1\" 1;");
			strs.add("}");
		}
		if (strs.isEmpty()) {
			return false;
		}

		String filename = addConfFile(confExt, "geo_http.conf", strs);
		NgxParam ngxParam = new NgxParam();
		ngxParam.addValue("include " + filename);
		http.addEntry(ngxParam);
		return true;
	}

	/**
	 * 中央黑白名單全站自動生效:防護頁維護的規則直接套用在 http/stream 層級(涵蓋所有 server),
	 * 零綁定操作。先 allow(白名單)再 deny(黑名單),且不加 deny all; — nginx 預設放行,
	 * 效果 = 白名單覆蓋黑名單、名單外不受影響。
	 * 舊的 Settings CSV 模式(denyAllow/denyId/allowId/…Stream)與逐 server 綁定已淘汰,
	 * 資料列保留但不再讀取。
	 */
	public void buildDenyAllow(NgxBlock ngxBlock, String id, ConfExt confExt) {
		List<String> strs = new ArrayList<>();
		for (String ip : collectIps(denyAllowService.listByType("allow"))) {
			strs.add("allow " + ip + ";");
		}
		for (String ip : collectIps(denyAllowService.listByType("deny"))) {
			strs.add("deny " + ip + ";");
		}
		if (strs.isEmpty()) {
			return;
		}
		String filename = addConfFile(confExt, "deny_" + id + ".conf", strs);
		NgxParam ngxParam = new NgxParam();
		ngxParam.addValue("include " + filename);
		ngxBlock.addEntry(ngxParam);
	}

	/**
	 * 合併多個清單的 IP(行分隔),跨清單去重。略過 "all" — 遠端 feed 若混入 all 會產生
	 * deny all; 直接鎖死全站,這裡防禦性排除(白名單模式已淘汰,all 無正當用途)。
	 * 非法 token(截斷殘行、雜訊)一律略過:寫進 deny_*.conf 會讓 nginx -t 真失敗 →
	 * saveEnable 全數 rollback,一行壞 feed 資料就重現全站存檔死鎖。
	 */
	private List<String> collectIps(List<DenyAllow> list) {
		LinkedHashSet<String> ips = new LinkedHashSet<>();
		int skipped = 0;
		for (DenyAllow da : list) {
			if (da.getIp() == null || da.getIp().isEmpty()) {
				continue;
			}
			for (String ipLine : da.getIp().split("\n")) {
				String ip = ipLine.trim();
				if (ip.isEmpty() || "all".equalsIgnoreCase(ip)) {
					continue;
				}
				if (!isValidIpOrCidr(ip)) {
					skipped++;
					continue;
				}
				ips.add(ip);
			}
		}
		if (skipped > 0) {
			logger.warn("collectIps: 略過 {} 個非法 IP/CIDR token(feed 雜訊防護)", skipped);
		}
		return new ArrayList<>(ips);
	}

	/**
	 * 站台實際套用的國家規則：先找該站台啟用的規則，沒有才用全域啟用規則（serverId 為 null）；都沒有回 null。
	 * 選到的規則 countries 為空時，呼叫端不產生國家封鎖（不再回退全域規則）。
	 */
	static GeoRule effectiveGeoRule(SqlHelper sql, String serverId) {
		ConditionAndWrapper geoCondition = new ConditionAndWrapper();
		geoCondition.eq("serverId", serverId).eq("enable", true);
		GeoRule geoRule = sql.findOneByQuery(geoCondition, GeoRule.class);
		if (geoRule == null) {
			ConditionAndWrapper globalCondition = new ConditionAndWrapper();
			globalCondition.isNull("serverId").eq("enable", true);
			geoRule = sql.findOneByQuery(globalCondition, GeoRule.class);
		}
		return geoRule;
	}

	/**
	 * 嚴格驗證 IPv4/IPv6(可帶 CIDR prefix)。/0(封鎖全世界)一律拒絕 — feed 沒有正當理由包含它。
	 */
	static boolean isValidIpOrCidr(String s) {
		String ip = s;
		int slash = s.indexOf('/');
		if (slash >= 0) {
			ip = s.substring(0, slash);
			int prefix;
			try {
				prefix = Integer.parseInt(s.substring(slash + 1));
			} catch (NumberFormatException e) {
				return false;
			}
			int max = ip.indexOf(':') >= 0 ? 128 : 32;
			if (prefix < 1 || prefix > max) {
				return false;
			}
		}
		return ip.indexOf(':') >= 0 ? isValidIpv6(ip) : isValidIpv4(ip);
	}

	private static boolean isValidIpv4(String ip) {
		String[] parts = ip.split("\\.", -1);
		if (parts.length != 4) {
			return false;
		}
		for (String p : parts) {
			if (p.isEmpty() || p.length() > 3 || !p.chars().allMatch(Character::isDigit)) {
				return false;
			}
			if (Integer.parseInt(p) > 255) {
				return false;
			}
			if (p.length() > 1 && p.charAt(0) == '0') {
				return false; // 拒絕前導零(部分解析器視為八進位)
			}
		}
		return true;
	}

	private static boolean isValidIpv6(String ip) {
		if (ip.chars().anyMatch(c -> Character.digit(c, 16) < 0 && c != ':')) {
			return false;
		}
		int doubleColon = ip.indexOf("::");
		if (doubleColon >= 0 && ip.indexOf("::", doubleColon + 1) >= 0) {
			return false; // "::" 至多一次
		}
		String[] groups = ip.split(":", -1);
		if (groups.length > 8) {
			return false;
		}
		boolean hasEmpty = false;
		for (String g : groups) {
			if (g.isEmpty()) {
				hasEmpty = true;
				continue;
			}
			if (g.length() > 4) {
				return false;
			}
		}
		return doubleColon >= 0 || (groups.length == 8 && !hasEmpty);
	}

	public NgxBlock buildBlockUpstream(Upstream upstream) {
		NgxParam ngxParam = null;

		NgxBlock ngxBlockServer = new NgxBlock();

		ngxBlockServer.addValue("upstream " + upstream.getName());

		if (StrUtil.isNotEmpty(upstream.getDescr())) {
			String[] descrs = upstream.getDescr().split("\n");
			for (String d : descrs) {
				ngxParam = new NgxParam();
				ngxParam.addValue("# " + d);
				ngxBlockServer.addEntry(ngxParam);
			}

		}

		if (StrUtil.isNotEmpty(upstream.getTactics())) {
			ngxParam = new NgxParam();
			ngxParam.addValue(upstream.getTactics());
			ngxBlockServer.addEntry(ngxParam);
		}

		List<UpstreamServer> upstreamServers = upstreamService.getUpstreamServers(upstream.getId());
		for (UpstreamServer upstreamServer : upstreamServers) {
			if (upstreamServer.getEnable() == 1) {
				ngxParam = new NgxParam();
				ngxParam.addValue("server " + buildNodeStr(upstreamServer));
				ngxBlockServer.addEntry(ngxParam);
			}
		}

		// 自定义参数
		List<Param> paramList = paramService.getListByTypeId(upstream.getId(), "upstream");
		for (Param param : paramList) {
			setSameParam(param, ngxBlockServer);
		}

		return ngxBlockServer;
	}

	/** Build one upstream block for preview, matching the effective HTTP generation order. */
	public String previewUpstream(Upstream upstream) {
		String context = Integer.valueOf(1).equals(upstream.getProxyType()) ? "stream-upstream" : "http-upstream";
		if (upstream.isBlockMode()) {
			return RawBlockRenderer.render("upstream " + upstream.getName(), upstream.getRawContent(), context);
		}

		NgxBlock block = new NgxBlock();
		block.addValue("upstream " + upstream.getName().trim());
		if (StrUtil.isNotEmpty(upstream.getDescr())) {
			for (String description : upstream.getDescr().split("\n")) {
				NgxParam comment = new NgxParam();
				comment.addValue("# " + description);
				block.addEntry(comment);
			}
		}
		if (StrUtil.isNotEmpty(upstream.getTactics())) {
			NgxParam tactic = new NgxParam();
			tactic.addValue(upstream.getTactics());
			block.addEntry(tactic);
		}

		List<Param> params = paramService.getListByTypeId(upstream.getId(), "upstream");
		boolean http = !Integer.valueOf(1).equals(upstream.getProxyType());
		if (http) {
			for (Param param : params) {
				if (Integer.valueOf(1).equals(param.getPosition())) addPreviewParam(param, block);
			}
		}
		for (UpstreamServer server : upstreamService.getUpstreamServers(upstream.getId())) {
			if (Integer.valueOf(1).equals(server.getEnable())) {
				NgxParam serverParam = new NgxParam();
				serverParam.addValue("server " + buildNodeStr(server));
				block.addEntry(serverParam);
			}
		}
		for (Param param : params) {
			if (!http || param.getPosition() == null || Integer.valueOf(0).equals(param.getPosition())) {
				addPreviewParam(param, block);
			}
		}
		NgxConfig config = new NgxConfig();
		config.addEntry(block);
		String preview = ToolUtils.formatConf(ToolUtils.handleConf(new NgxDumper(config).dump()));
		while (preview.contains(";;")) preview = preview.replace(";;", ";");
		return preview;
	}

	/** Add a Param's rendered values without mutating the ORM objects used by later generation. */
	private void addPreviewParam(Param param, NgxBlock block) {
		if (StrUtil.isEmpty(param.getTemplateValue())) {
			NgxParam value = new NgxParam();
			value.addValue(ConfValueUtils.buildParamLine(param.getName(), param.getValue()));
			block.addEntry(value);
		} else {
			for (Param templateParam : templateService.getParamList(param.getTemplateValue())) {
				NgxParam value = new NgxParam();
				value.addValue(ConfValueUtils.buildParamLine(templateParam.getName(), templateParam.getValue()));
				block.addEntry(value);
			}
		}
	}

	/** 舊資料只判斷能否產生設定，不套用存檔時較嚴格的規則。 */
	public boolean listenValid(Server server) {
		return ListenPortRule.canGenerate(server);
	}

	public List<Integer> processPort(String listenString) {
		List<Integer> numbers = new ArrayList<>();
		parsePorts(listenString, numbers);
		return numbers;
	}

	/** numbers 為 null 時只解析各端點，列表檢查不展開舊資料中的大範圍。 */
	private void parsePorts(String listenString, List<Integer> numbers) {
		if (ListenPortRule.countPorts(listenString) > ListenPortRule.MAX_PORTS) {
			throw new IllegalArgumentException("listen expands to too many ports");
		}
		// 使用逗号分割字符串
		String[] partsByComma = listenString.split(",");

		for (String part : partsByComma) {
			String[] range = part.split("-");
			if (range.length == 2) {
				// 处理为范围的情况
				int start = Integer.parseInt(range[0]);
				int end = Integer.parseInt(range[1]);
				if (numbers == null) {
					continue;
				}

				if (start <= end) {
					for (int i = start; i <= end; i++) {
						numbers.add(i);
					}
				} else {
					for (int i = start; i >= end; i--) {
						numbers.add(i);
					}
				}
			} else {
				// 处理单个数字的情况
				int num = Integer.parseInt(part);
				if (numbers != null) {
					numbers.add(num);
				}
			}
		}
	}

	public void httpListenPort(Server server, NgxBlock ngxBlockServer, Boolean isIpv6) {
		String host = null;
		List<Integer> ports = null;
		// 分离host和port
		if (server.getListen().contains(":")) {
			int lastColonIndex = server.getListen().lastIndexOf(":");
			host = server.getListen().substring(0, lastColonIndex);
			ports = processPort(server.getListen().substring(lastColonIndex + 1));
		} else {
			ports = processPort(server.getListen());
		}

		String listenKey = null;
		if (isIpv6) {
			listenKey = "listen [::]:";
		} else if (host != null) {
			listenKey = "listen " + host + ":";
		} else {
			listenKey = "listen ";
		}

		String value = "";
		for (Integer port : ports) {
			NgxParam ngxParam = new NgxParam();
			value = listenKey + port;
			if (server.getDef() == 1) {
				value += " default_server";
			}
			if (server.getProxyProtocol() == 1) {
				value += " proxy_protocol";
			}

			if (server.getSsl() == 1) {
				value += " ssl";
				if (server.getHttp2() == 1) { // http2旧版写法
					value += " http2";
				}
			}
			ngxParam.addValue(value);
			ngxBlockServer.addEntry(ngxParam);
		}

	}

	public void tcpListenPort(Server server, NgxBlock ngxBlockServer, Boolean isIpv6) {
		String host = null;
		List<Integer> ports = null;
		// 分离host和port
		if (server.getListen().contains(":")) {
			int lastColonIndex = server.getListen().lastIndexOf(":");
			host = server.getListen().substring(0, lastColonIndex);
			ports = processPort(server.getListen().substring(lastColonIndex + 1));
		} else {
			ports = processPort(server.getListen());
		}

		String listenKey = null;
		if (isIpv6) {
			listenKey = "listen [::]:";
		} else if (host != null) {
			listenKey = "listen " + host + ":";
		} else {
			listenKey = "listen ";
		}

		String value = "";
		for (Integer port : ports) {
			NgxParam ngxParam = new NgxParam();
			value = listenKey + port;
			if (server.getProxyProtocol() == 1) {
				value += " proxy_protocol";
			}
			if (server.getProxyType() == 2) {
				value += " udp";
			}
			if (server.getSsl() != null && server.getSsl() == 1) {
				value += " ssl";
			}
			ngxParam.addValue(value);
			ngxBlockServer.addEntry(ngxParam);
		}

	}

	/** E-527：TCP/UDP server 指向的負載均衡；不存在或不是 TCP/UDP 類型時回傳 null。 */
	Upstream findStreamUpstream(Server server) {
		if (StrUtil.isEmpty(server.getProxyUpstreamId())) {
			return null;
		}
		Upstream upstream = sqlHelper.findById(server.getProxyUpstreamId(), Upstream.class);
		if (upstream == null || upstream.getProxyType() == null || upstream.getProxyType() != 1) {
			return null;
		}
		return upstream;
	}

	static String skippedStreamServerComment(Server server) {
		String type = server.getProxyType() != null && server.getProxyType() == 2 ? "UDP" : "TCP";
		return "# nginxWebUI: skipped " + type + " server listen " + server.getListen() + " - TCP/UDP upstream not found, edit this reverse proxy and select one";
	}

	static String skippedServerComment(Server server) {
		return "# nginxWebUI: skipped reverse proxy id " + server.getId()
				+ " - its listen port cannot be generated, edit and save it again";
	}

	private NgxBlock buildServerOrSkip(Server server, ConfExt confExt, NgxConfig ngxConfig) {
		try {
			return bulidBlockServer(server, confExt);
		} catch (Exception e) {
			// 例外訊息可能包含使用者輸入，只記錄 id 與錯誤類型。
			logger.warn("skip server id {}: {}", server.getId(), e.getClass().getSimpleName());
			NgxParam skipped = new NgxParam();
			skipped.addValue(skippedServerComment(server));
			ngxConfig.addEntry(skipped);
			return null;
		}
	}

	public NgxBlock bulidBlockServer(Server server, ConfExt confExt) {
		NgxParam ngxParam = null;

		NgxBlock ngxBlockServer = new NgxBlock();
		if (server.getProxyType() == 0) {
			ngxBlockServer.addValue("server");

			if (StrUtil.isNotEmpty(server.getDescr())) {
				String[] descrs = server.getDescr().split("\n");
				for (String d : descrs) {
					ngxParam = new NgxParam();
					ngxParam.addValue("# " + d);
					ngxBlockServer.addEntry(ngxParam);
				}
			}

			// 自定义参数 - 前置模式 (position=1)，其餘留在原位
			String type = "server";
			if (server.getProxyType() != 0) {
				type += server.getProxyType();
			}
			List<Param> paramList = paramService.getListByTypeId(server.getId(), type);
			// 開頭參數可能是 rewrite、return，會讓後面的轉址與國家檢查失效，所以這兩段先輸出
			boolean hasFrontParam = paramList.stream().anyMatch(ConfService::isFrontPosition);
			if (hasFrontParam) {
				addHttpsRedirect(server, ngxBlockServer);
				addGeoCheck(server, ngxBlockServer);
			}
			for (Param param : paramList) {
				if (isFrontPosition(param)) {
					setSameParam(param, ngxBlockServer);
				}
			}

			// 监听域名
			String serverName = ConfValueUtils.normalizeServerName(server.getServerName());
			if (StrUtil.isNotEmpty(serverName)) {
				ngxParam = new NgxParam();
				ngxParam.addValue("server_name " + serverName);
				ngxBlockServer.addEntry(ngxParam);
			}

			// 监听端口
			httpListenPort(server, ngxBlockServer, false);
			if (server.getIpv6() == 1) {
				httpListenPort(server, ngxBlockServer, true);
			}

			if (server.getSsl() == 1 && server.getHttp2() == 2) { // http2新版写法
				ngxParam = new NgxParam();
				ngxParam.addValue("http2 on");
				ngxBlockServer.addEntry(ngxParam);
			}

			// 密码配置
			if (StrUtil.isNotEmpty(server.getPasswordId())) {
				Password password = sqlHelper.findById(server.getPasswordId(), Password.class);

				if (password != null) {
					ngxParam = new NgxParam();
					ngxParam.addValue("auth_basic \"" + password.getDescr() + "\"");
					ngxBlockServer.addEntry(ngxParam);

					ngxParam = new NgxParam();
					ngxParam.addValue("auth_basic_user_file " + password.getPath());
					ngxBlockServer.addEntry(ngxParam);
				}
			}

			// ssl配置
			setServerSsl(server, ngxBlockServer);

			if (!hasFrontParam) {
				addHttpsRedirect(server, ngxBlockServer);
				addGeoCheck(server, ngxBlockServer);
			}

			// 自定义参数
			for (Param param : paramList) {
				if (!isFrontPosition(param)) {
					setSameParam(param, ngxBlockServer);
				}
			}

			// location参数配置
			List<Location> locationList = serverService.getLocationByServerId(server.getId());
			for (Location location : locationList) {
				if (location.getEnable() == 1) {
					NgxBlock ngxBlockLocation = new NgxBlock();
					ngxBlockLocation.addValue("location");
					ngxBlockLocation.addValue(location.getPath());

					if (StrUtil.isNotEmpty(location.getDescr())) {
						String[] descrs = location.getDescr().split("\n");
						for (String d : descrs) {
							ngxParam = new NgxParam();
							ngxParam.addValue("# " + d);
							ngxBlockLocation.addEntry(ngxParam);
						}
					}

					// 自定义参数 - 前置模式 (position=1)
					paramList = paramService.getListByTypeId(location.getId(), "location");
					for (Param param : paramList) {
						if (param.getPosition() != null && param.getPosition() == 1) {
							setSameParam(param, ngxBlockLocation);
						}
					}

					if (location.getType() == 0 || location.getType() == 2) { // 动态代理或负载均衡

						if (location.getType() == 0) {
							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_pass " + location.getValue());
							ngxBlockLocation.addEntry(ngxParam);
						} else if (location.getType() == 2) {
							Upstream upstream = sqlHelper.findById(location.getUpstreamId(), Upstream.class);
							if (upstream != null) {
								ngxParam = new NgxParam();
								ngxParam.addValue("proxy_pass " + location.getUpstreamType() + "://" + upstream.getName() + (location.getUpstreamPath() != null ? location.getUpstreamPath() : ""));
								ngxBlockLocation.addEntry(ngxParam);
							}
						}

						if (location.getHeader() == 1) { // 设置header参数
							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_set_header Host " + location.getHeaderHost());
							ngxBlockLocation.addEntry(ngxParam);

							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_set_header X-Real-IP $remote_addr");
							ngxBlockLocation.addEntry(ngxParam);

							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for");
							ngxBlockLocation.addEntry(ngxParam);

							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_set_header X-Forwarded-Host $http_host");
							ngxBlockLocation.addEntry(ngxParam);

							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_set_header X-Forwarded-Port $server_port");
							ngxBlockLocation.addEntry(ngxParam);

							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_set_header X-Forwarded-Proto $scheme");
							ngxBlockLocation.addEntry(ngxParam);
						}

						if (location.getWebsocket() == 1) { // 设置websocket
							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_http_version 1.1");
							ngxBlockLocation.addEntry(ngxParam);

							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_set_header Upgrade $http_upgrade");
							ngxBlockLocation.addEntry(ngxParam);

							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_set_header Connection \"upgrade\"");
							ngxBlockLocation.addEntry(ngxParam);
						}

						if (location.getCros() == 1) { // 设置跨域
							ngxParam = new NgxParam();
							ngxParam.addValue("add_header Access-Control-Allow-Origin *");
							ngxBlockLocation.addEntry(ngxParam);

							ngxParam = new NgxParam();
							ngxParam.addValue("add_header Access-Control-Allow-Methods *");
							ngxBlockLocation.addEntry(ngxParam);

							ngxParam = new NgxParam();
							ngxParam.addValue("add_header Access-Control-Allow-Headers *");
							ngxBlockLocation.addEntry(ngxParam);

							ngxParam = new NgxParam();
							ngxParam.addValue("add_header Access-Control-Allow-Credentials true");
							ngxBlockLocation.addEntry(ngxParam);

							NgxBlock ngxBlock = new NgxBlock();
							ngxBlock.addValue("if ($request_method = 'OPTIONS')");
							ngxParam = new NgxParam();

							ngxParam.addValue("return 204");
							ngxBlock.addEntry(ngxParam);

							ngxBlockLocation.addEntry(ngxBlock);

						}

						if (server.getSsl() == 1 && server.getRewrite() == 1) { // redirect http转https
							ngxParam = new NgxParam();
							ngxParam.addValue("proxy_redirect http:// https://");
							ngxBlockLocation.addEntry(ngxParam);
						}

					} else if (location.getType() == 1) { // 静态html
						if (location.getRootType() != null && location.getRootType().equals("alias")) {
							ngxParam = new NgxParam();
							ngxParam.addValue("alias " + ToolUtils.handlePath(location.getRootPath()));
							ngxBlockLocation.addEntry(ngxParam);
						} else {
							ngxParam = new NgxParam();
							ngxParam.addValue("root " + ToolUtils.handlePath(location.getRootPath()));
							ngxBlockLocation.addEntry(ngxParam);
						}

						if (StrUtil.isNotEmpty(location.getRootPage())) {
							ngxParam = new NgxParam();
							ngxParam.addValue("index " + location.getRootPage());
							ngxBlockLocation.addEntry(ngxParam);
						}

					} else if (location.getType() == 4) { // 重定向
						ngxParam = new NgxParam();
						ngxParam.addValue("return 301 " + location.getReturnUrl() + (location.getReturnPath() == 1 ? "$request_uri" : ""));
						ngxBlockLocation.addEntry(ngxParam);
					}

					// 自定义参数 - 追加模式 (position=0 或 null，默认)
					for (Param param : paramList) {
						if (param.getPosition() == null || param.getPosition() == 0) {
							setSameParam(param, ngxBlockLocation);
						}
					}

					ngxBlockServer.addEntry(ngxBlockLocation);
				}
			}

		} else {
			ngxBlockServer.addValue("server");

			// 自定义参数 - 前置模式 (position=1)，其餘留在原位
			String type = "server";
			if (server.getProxyType() != 0) {
				type += server.getProxyType();
			}
			List<Param> paramList = paramService.getListByTypeId(server.getId(), type);
			for (Param param : paramList) {
				if (isFrontPosition(param)) {
					setSameParam(param, ngxBlockServer);
				}
			}

			// 监听端口
			tcpListenPort(server, ngxBlockServer, false);
			if (server.getIpv6() == 1) {
				tcpListenPort(server, ngxBlockServer, true);
			}

			// 指向负载均衡
			Upstream upstream = findStreamUpstream(server);
			if (upstream != null) {
				ngxParam = new NgxParam();
				ngxParam.addValue("proxy_pass " + upstream.getName());
				ngxBlockServer.addEntry(ngxParam);
			} else {
				// 單筆預覽也看得到原因；buildConf 會直接略過這種 server
				ngxParam = new NgxParam();
				ngxParam.addValue(skippedStreamServerComment(server));
				ngxBlockServer.addEntry(ngxParam);
			}

			// ssl配置
			setServerSsl(server, ngxBlockServer);

			// 自定义参数
			for (Param param : paramList) {
				if (!isFrontPosition(param)) {
					setSameParam(param, ngxBlockServer);
				}
			}
		}

		return ngxBlockServer;
	}

	/**
	 * 配置ssl
	 *
	 * @param server
	 * @param ngxBlockServer
	 */
	private void setServerSsl(Server server, NgxBlock ngxBlockServer) {
		NgxParam ngxParam = null;
		if (server.getSsl() == 1) {
			if (StrUtil.isNotEmpty(server.getPem()) && StrUtil.isNotEmpty(server.getKey())) {
				ngxParam = new NgxParam();
				ngxParam.addValue("ssl_certificate " + ToolUtils.handlePath(server.getPem()));
				ngxBlockServer.addEntry(ngxParam);

				ngxParam = new NgxParam();
				ngxParam.addValue("ssl_certificate_key " + ToolUtils.handlePath(server.getKey()));
				ngxBlockServer.addEntry(ngxParam);

				if (StrUtil.isNotEmpty(server.getProtocols())) {
					ngxParam = new NgxParam();
					ngxParam.addValue("ssl_protocols " + server.getProtocols());
					ngxBlockServer.addEntry(ngxParam);
				}

			}

			// https添加80端口重写
			if (server.getProxyType() == 0 && server.getRewrite() == 1) {
				if (StrUtil.isNotEmpty(server.getRewriteListen())) {
					if (!ListenPortRule.rewriteListenValid(server.getRewriteListen(), server.getIpv6() == 1)) {
						throw new IllegalArgumentException("rewrite listen is invalid");
					}
					ngxParam = new NgxParam();
					String reValue = "listen " + server.getRewriteListen();
					ngxParam.addValue(reValue);
					ngxBlockServer.addEntry(ngxParam);

					// ipv6
					if (server.getIpv6() == 1) {
						ngxParam = new NgxParam();
						reValue = "listen [::]:" + ListenPortRule.portPart(server.getRewriteListen());
						ngxParam.addValue(reValue);
						ngxBlockServer.addEntry(ngxParam);
					}
				}
			}
		}
	}

	/** HTTP 站台開啟轉址時，加上 if ($scheme = http) { return 301 …; } */
	private void addHttpsRedirect(Server server, NgxBlock ngxBlockServer) {
		if (server.getSsl() == 1 && server.getProxyType() == 0 && server.getRewrite() == 1) {
			String port = processPort(ListenPortRule.portPart(server.getListen())).get(0).toString();

			NgxBlock ngxBlock = new NgxBlock();
			ngxBlock.addValue("if ($scheme = http)");
			NgxParam ngxParam = new NgxParam();
			ngxParam.addValue("return 301 https://$host:" + port + "$request_uri");
			ngxBlock.addEntry(ngxParam);
			ngxBlockServer.addEntry(ngxBlock);
		}
	}

	/** 國家存取控制：有生效且選了國家的規則時，加上 if ($geo_deny_xxx = 1) { return 403; } */
	private void addGeoCheck(Server server, NgxBlock ngxBlockServer) {
		GeoRule geoRule = effectiveGeoRule(sqlHelper, server.getId());

		if (geoRule != null && StrUtil.isNotEmpty(geoRule.getCountries())) {
			String idPart = StrUtil.isEmpty(geoRule.getServerId()) ? "global" : geoRule.getServerId().replace("-", "");
			if (idPart.length() > 12) idPart = idPart.substring(0, 12);
			String mapVarName = "geo_deny_" + idPart;

			NgxBlock ifBlock = new NgxBlock();
			ifBlock.addValue("if ($" + mapVarName + " = 1)");
			NgxParam returnParam = new NgxParam();
			returnParam.addValue("return 403");
			ifBlock.addEntry(returnParam);
			ngxBlockServer.addEntry(ifBlock);
		}
	}

	/**
	 * include防止重复
	 *
	 * @param ngxBlockHttp
	 * @param ngxParam
	 * @return
	 */
	private boolean noContain(NgxBlock ngxBlockHttp, NgxParam ngxParam) {
		for (NgxEntry ngxEntry : ngxBlockHttp.getEntries()) {
			if (ngxEntry.toString().equals(ngxParam.toString())) {
				return false;
			}
		}

		return true;
	}

	public String buildNodeStr(UpstreamServer upstreamServer) {
		String host = upstreamServer.getServer();
		if (host.contains(":" ) && !(host.startsWith("[") && host.endsWith("]"))) {
			host = "[" + host + "]";
		}
		String conf = host + ":" + upstreamServer.getPort();
		if (upstreamServer.getWeight() != null) {
			conf += " weight=" + upstreamServer.getWeight();
		}
		if (upstreamServer.getFailTimeout() != null) {
			conf += " fail_timeout=" + upstreamServer.getFailTimeout() + "s";
		}
		if (upstreamServer.getMaxFails() != null) {
			conf += " max_fails=" + upstreamServer.getMaxFails();
		}
		if (upstreamServer.getMaxConns() != null) {
			conf += " max_conns=" + upstreamServer.getMaxConns();
		}
		if (!"none".equals(upstreamServer.getStatus())) {
			conf += " " + upstreamServer.getStatus();
		}
		if (upstreamServer.getParam() != null) {
			conf += " " + upstreamServer.getParam();
		}
		return conf;
	}

	private static boolean isFrontPosition(Param param) {
		return Integer.valueOf(1).equals(param.getPosition());
	}

	private void setSameParam(Param param, NgxBlock ngxBlock) {
		if (StrUtil.isEmpty(param.getTemplateValue())) {
			NgxParam ngxParam = new NgxParam();
			ngxParam.addValue(ConfValueUtils.buildParamLine(param.getName(), param.getValue()));
			ngxBlock.addEntry(ngxParam);
		} else {
			List<Param> params = templateService.getParamList(param.getTemplateValue());
			for (Param paramSub : params) {
				NgxParam ngxParam = new NgxParam();
				ngxParam.addValue(ConfValueUtils.buildParamLine(paramSub.getName(), paramSub.getValue()));
				ngxBlock.addEntry(ngxParam);
			}
		}
	}

	private String addConfFile(ConfExt confExt, String name, List<String> strs) {
		name = name.replace(" ", "_").replaceAll("[!@#$%^&*()_+=\\{\\}\\[\\]\"<>,/;':\\\\|`~]+", "_");

		boolean hasSameName = false;
		for (ConfFile confFile : confExt.getFileList()) {
			if (confFile.getName().equals(name)) {
				confFile.setConf(confFile.getConf() + "\n" + buildStr(strs));
				hasSameName = true;
			}
		}

		if (!hasSameName) {
			ConfFile confFile = new ConfFile();
			confFile.setName(name);
			confFile.setConf(buildStr(strs));
			confExt.getFileList().add(confFile);
		}

//		return new File(nginxPath).getParent().replace("\\", "/") + "/conf.d/" + name;

		return "conf.d/" + name;
	}

	/** Store an already-rendered raw block without passing it through NgxDumper. */
	private String addRawConfFile(ConfExt confExt, String name, String rawBlock) {
		name = name.replace(" ", "_").replaceAll("[!@#$%^&*()_+=\\{\\}\\[\\]\"<>,/;':\\\\|`~]+", "_");
		for (ConfFile confFile : confExt.getFileList()) {
			if (confFile.getName().equals(name)) {
				confFile.setConf(confFile.getConf() + "\n" + rawBlock);
				return "conf.d/" + name;
			}
		}
		ConfFile confFile = new ConfFile();
		confFile.setName(name);
		confFile.setConf(rawBlock);
		confExt.getFileList().add(confFile);
		return "conf.d/" + name;
	}

	private void addRawBlockEntry(NgxBlock parent, Map<String, String> rawBlocks, String renderedBlock) {
		String marker;
		boolean collision;
		do {
			marker = "__NGX_RAW_BLOCK_" + UUID.randomUUID().toString().replace("-", "") + "__";
			collision = renderedBlock.contains(marker) || rawBlocks.containsKey(marker);
			for (String raw : rawBlocks.values()) collision |= raw.contains(marker);
		} while (collision);
		NgxParam placeholder = new NgxParam();
		placeholder.addValue(marker);
		parent.addEntry(placeholder);
		rawBlocks.put(marker, renderedBlock);
	}

	/** Restore only registered, per-build placeholders after the legacy formatter has finished. */
	private String restoreRawBlocks(String conf, Map<String, String> rawBlocks) {
		for (Map.Entry<String, String> entry : rawBlocks.entrySet()) {
			String markerLine = entry.getKey() + ";";
			int at = conf.indexOf(markerLine);
			if (at < 0 || conf.indexOf(markerLine, at + markerLine.length()) >= 0) {
				throw new IllegalStateException("raw block placeholder was lost or duplicated");
			}
			int lineStart = conf.lastIndexOf('\n', at) + 1;
			String indent = conf.substring(lineStart, at);
			if (indent.chars().anyMatch(ch -> ch != ' ' && ch != '\t')) {
				throw new IllegalStateException("raw block placeholder is not on its own line");
			}
			String rendered = entry.getValue();
			int close = rendered.length() - 1;
			if (close < 0 || rendered.charAt(close) != '}') {
				throw new IllegalStateException("raw block renderer returned an invalid block");
			}
			rendered = rendered.substring(0, close) + indent + rendered.substring(close);
			conf = conf.substring(0, at) + rendered + conf.substring(at + markerLine.length());
		}
		for (String marker : rawBlocks.keySet()) {
			if (conf.contains(marker)) {
				throw new IllegalStateException("unresolved raw block placeholder");
			}
		}
		return conf;
	}

	private String addConfFile(ConfExt confExt, String name, NgxBlock ngxBlockServer) {
		name = name.replace(" ", "_").replaceAll("[!@#$%^&*()_+=\\{\\}\\[\\]\"<>,/;':\\\\|`~]+", "_");

		boolean hasSameName = false;
		for (ConfFile confFile : confExt.getFileList()) {
			if (confFile.getName().equals(name)) {
				confFile.setConf(confFile.getConf() + "\n" + buildStr(ngxBlockServer));
				hasSameName = true;
			}
		}

		if (!hasSameName) {
			ConfFile confFile = new ConfFile();
			confFile.setName(name);
			confFile.setConf(buildStr(ngxBlockServer));
			confExt.getFileList().add(confFile);
		}

//		return new File(nginxPath).getParent().replace("\\", "/") + "/conf.d/" + name;
		return "conf.d/" + name;
	}

	private String buildStr(NgxBlock ngxBlockServer) {

		NgxConfig ngxConfig = new NgxConfig();
		ngxConfig.addEntry(ngxBlockServer);

		return ToolUtils.formatConf(ToolUtils.handleConf(new NgxDumper(ngxConfig).dump()));
	}

	private String buildStr(List<String> strs) {

		return StrUtil.join("\n", strs);
	}

	/**
	 * 把設定寫到 {home}temp/ 供 nginx -t 驗證，回傳主檔路徑。temp 每次整個重建。
	 * E-537：一併建立 temp/logs/，帶 -p temp/ 驗證時 nginx 才開得了預設的 logs/error.log。
	 */
	public String writeTempConf(String home, String nginxContent, List<String> subContent, List<String> subName) {
		return writeTemp(home, nginxContent, subContent, subName, false);
	}

	/** E-883：子檔照原名寫進 temp/conf.d，用來校驗備份（還原寫回的就是原名）。 */
	public String writeTempConfKeepingNames(String home, String nginxContent, List<String> subContent, List<String> subName) {
		return writeTemp(home, nginxContent, subContent, subName, true);
	}

	private String writeTemp(String home, String nginxContent, List<String> subContent, List<String> subName, boolean keepNames) {
		String fileTemp = home + "temp/nginx.conf";
		List<Child> children = checkedChildren(fileTemp, subContent, subName);
		FileUtil.del(home + "temp");
		writeConfiguration(fileTemp, nginxContent, children, false, null, keepNames);
		FileUtil.mkdir(home + "temp/logs");
		return fileTemp;
	}

	public void replace(String nginxPath, String nginxContent, List<String> subContent, List<String> subName, Boolean isReplace, String adminName) {
		writeConfiguration(nginxPath, nginxContent, checkedChildren(nginxPath, subContent, subName), isReplace, adminName, false);
	}

	private record Child(String name, String content) {}

	private List<Child> checkedChildren(String nginxPath, List<String> contents, List<String> names) {
		if (names == null || contents == null || names.size() != contents.size()) {
			throw new ConfPayload.Invalid();
		}
		String parent = new File(nginxPath).getAbsoluteFile().getParent();
		List<Child> children = new ArrayList<>(names.size());
		for (int i = 0; i < names.size(); i++) {
			String name = names.get(i);
			String content = contents.get(i);
			if (content == null || !NginxPathGuard.isConfdChild(parent, name)) {
				throw new ConfPayload.Invalid();
			}
			children.add(new Child(name, content));
		}
		return children;
	}

	private void writeConfiguration(String nginxPath, String nginxContent, List<Child> children, boolean isReplace, String adminName,
			boolean keepNames) {
		String beforeConf = null;
		if (isReplace) {
			// 先读取已有的配置
			beforeConf = FileUtil.readString(nginxPath, StandardCharsets.UTF_8);
		}

		File mainFile = new File(nginxPath).getAbsoluteFile();
		// E-723：子檔、主檔、清除的順序與原子換檔都在 ConfDirWriter；這裡只先把檔名的空格換成底線（E-883：校驗備份時保留原名）
		List<ConfDirWriter.Entry> entries = children.stream()
				.map(child -> new ConfDirWriter.Entry(keepNames ? child.name() : child.name().replace(' ', '_'), child.content()))
				.toList();
		try {
			confDirWriter.write(mainFile, nginxContent, entries);
		} catch (IOException e) {
			throw new IORuntimeException(e);
		}

		// 写入周边配置文件（E-634：只补缺，不覆写使用者改过的）
		ConfSupportFiles.writeMissing(mainFile.getParentFile());

		// 备份文件
		if (isReplace) {
			Bak bak = new Bak();
			bak.setTime(DateUtil.format(new Date(), "yyyy-MM-dd HH:mm:ss"));
			bak.setContent(nginxContent);
			sqlHelper.insert(bak);

			// 备份子文件（E-844：名稱與剛寫進 conf.d 的檔名相同，還原後主檔引用的檔才在）
			for (ConfDirWriter.Entry entry : entries) {
				BakSub bakSub = new BakSub();
				bakSub.setBakId(bak.getId());

				bakSub.setName(entry.name());
				bakSub.setContent(entry.content());
				sqlHelper.insert(bakSub);
			}

			// 写入操作日志
			if (StrUtil.isNotEmpty(adminName)) {
				operateLogService.addLog(beforeConf, nginxContent, adminName);
			}
		}
	}

	/** 站台憑證檔先過檔案檢查才讀；不合格回 null 並記一行警告（不印路徑與內容） */
	private String readCertContent(Server server, String field, String path, PemFileCheck.Kind kind) {
		PemFileCheck.Result result = PemFileCheck.inspect(path, kind);
		if (result == PemFileCheck.Result.VALID) {
			try {
				// 與檢查用同一個解析方式（Paths.get），避免 hutool 改寫路徑後讀到不同的檔
				return new String(java.nio.file.Files.readAllBytes(java.nio.file.Paths.get(path)), StandardCharsets.UTF_8);
			} catch (java.io.IOException | RuntimeException e) {
				result = PemFileCheck.Result.INVALID;
			}
		}
		if (result == PemFileCheck.Result.INVALID) {
			logger.warn("skip cert content of server {} field {}", server.getId(), field);
		}
		return null;
	}

	public AsycPack getAsycPack(String[] asycData) {
		AsycPack asycPack = new AsycPack();
		if (hasStr(asycData, "basic") || hasStr(asycData, "all")) {
			asycPack.setBasicList(sqlHelper.findAll(Basic.class));
		}

		if (hasStr(asycData, "http") || hasStr(asycData, "all")) {
			asycPack.setHttpList(sqlHelper.findAll(Http.class));
		}

		if (hasStr(asycData, "server") || hasStr(asycData, "all")) {
			List<Server> serverList = sqlHelper.findAll(Server.class);
			for (Server server : serverList) {
				if (StrUtil.isNotEmpty(server.getPem()) && FileUtil.exist(server.getPem())) {
					server.setPemStr(readCertContent(server, "pem", server.getPem(), PemFileCheck.Kind.CERTIFICATE));
				}

				if (StrUtil.isNotEmpty(server.getKey()) && FileUtil.exist(server.getKey())) {
					server.setKeyStr(readCertContent(server, "key", server.getKey(), PemFileCheck.Kind.PRIVATE_KEY));
				}
			}
			asycPack.setServerList(serverList);
			asycPack.setLocationList(sqlHelper.findAll(Location.class));
		}

		if (hasStr(asycData, "password") || hasStr(asycData, "all")) {
			List<Password> passwordList = sqlHelper.findAll(Password.class);
			for (Password password : passwordList) {
				if (StrUtil.isNotEmpty(password.getPath()) && FileUtil.exist(password.getPath())) {
					password.setPathStr(FileUtil.readString(password.getPath(), StandardCharsets.UTF_8));
				}

			}
			asycPack.setPasswordList(passwordList);
		}

		if (hasStr(asycData, "upstream") || hasStr(asycData, "all")) {
			asycPack.setUpstreamList(sqlHelper.findAll(Upstream.class));
			asycPack.setUpstreamServerList(sqlHelper.findAll(UpstreamServer.class));
		}

		if (hasStr(asycData, "stream") || hasStr(asycData, "all")) {
			asycPack.setStreamList(sqlHelper.findAll(Stream.class));
		}

		if (hasStr(asycData, "param") || hasStr(asycData, "all")) {
			asycPack.setTemplateList(sqlHelper.findAll(Template.class));
			asycPack.setParamList(sqlHelper.findAll(Param.class));
		}

		if (hasStr(asycData, "cert") || hasStr(asycData, "all")) {
			asycPack.setCertList(sqlHelper.findAll(Cert.class));
			asycPack.setCertCodeList(sqlHelper.findAll(CertCode.class));
			asycPack.setAcmeZip(certService.getAcmeZipBase64());
			asycPack.setCertZip(certService.getCertZipBase64());
		}

		if (hasStr(asycData, "denyAllow") || hasStr(asycData, "all")) {
			asycPack.setDenyAllowList(sqlHelper.findAll(DenyAllow.class));
		}

		return asycPack;
	}

	private boolean hasStr(String[] asycData, String data) {
		for (String str : asycData) {
			if (str.equals(data)) {
				return true;
			}
		}
		return false;
	}

	private record CertPlan(Path target, String newPath) {
	}

	/**
	 * Plan for one certificate field (pem or key); changes nothing. target is null when nothing is written.
	 * A path outside the fixed directories gets newPath = importCert/id.pem|key, applied after every row has passed.
	 */
	private CertPlan planCert(Server server, boolean pem, int row) {
		String path = pem ? server.getPem() : server.getKey();
		String content = pem ? server.getPemStr() : server.getKeyStr();
		if (StrUtil.isEmpty(path) || StrUtil.isEmpty(content)) {
			return new CertPlan(null, null);
		}
		Path inside = ImportFileGuard.insideTarget(homeConfig.home, ImportFileGuard.certWritePath(path), ImportFileGuard.CERT_DIRS);
		if (inside != null) {
			return new CertPlan(inside, null);
		}
		if (!ImportFileGuard.validServerId(server.getId())) {
			throw new IllegalArgumentException("serverList item " + row + " rejected");
		}
		String relocated = homeConfig.home + ImportFileGuard.IMPORT_CERT_DIR + server.getId() + (pem ? ".pem" : ".key");
		return new CertPlan(ImportFileGuard.resolve(relocated), relocated);
	}

	private void writeCertFile(Path target, String content) throws IOException {
		if (target == null) {
			return;
		}
		if (Files.isSymbolicLink(target)) {
			throw new IOException("certificate target is a symbolic link");
		}
		FileUtil.writeString(content, target.toString(), StandardCharsets.UTF_8);
	}

	public void setAsycPack(AsycPack asycPack) {
		String segment = "basicList";
		try {
			if (asycPack.getBasicList() != null) {
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), Basic.class);
				sqlHelper.insertAll(asycPack.getBasicList());
			}

			segment = "httpList";
			if (asycPack.getHttpList() != null) {
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), Http.class);
				sqlHelper.insertAll(HttpService.filterImportedMaps(asycPack.getHttpList()));
			}

			segment = "serverList";
			if (asycPack.getServerList() != null) {
				// Decide every target before the table is emptied; a rejected id throws with the table untouched
				Map<Server, CertPlan[]> certPlans = new IdentityHashMap<>();
				int row = 0;
				for (Server server : asycPack.getServerList()) {
					row++;
					certPlans.put(server, new CertPlan[] { planCert(server, true, row), planCert(server, false, row) });
				}
				for (Server server : asycPack.getServerList()) {
					CertPlan[] plans = certPlans.get(server);
					if (plans[0].newPath() != null) {
						server.setPem(plans[0].newPath());
					}
					if (plans[1].newPath() != null) {
						server.setKey(plans[1].newPath());
					}
				}
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), Server.class);
				sqlHelper.insertAll(asycPack.getServerList());
				segment = "locationList";
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), Location.class);
				sqlHelper.insertAll(asycPack.getLocationList());

				for (Server server : asycPack.getServerList()) {
					CertPlan[] plans = certPlans.get(server);
					try {
						writeCertFile(plans[0].target(), server.getPemStr());
						writeCertFile(plans[1].target(), server.getKeyStr());
					} catch (Exception e) {
						e.printStackTrace();
					}
				}
			}

			segment = "upstreamList";
			if (asycPack.getUpstreamList() != null) {
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), Upstream.class);
				sqlHelper.insertAll(asycPack.getUpstreamList());
				segment = "upstreamServerList";
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), UpstreamServer.class);
				sqlHelper.insertAll(asycPack.getUpstreamServerList());
			}

			segment = "streamList";
			if (asycPack.getStreamList() != null) {
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), Stream.class);
				sqlHelper.insertAll(asycPack.getStreamList());
			}

			segment = "templateList";
			if (asycPack.getTemplateList() != null) {
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), Template.class);
				sqlHelper.insertAll(asycPack.getTemplateList());
				segment = "paramList";
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), Param.class);
				sqlHelper.insertAll(asycPack.getParamList());
			}

			segment = "denyAllowList";
			if (asycPack.getDenyAllowList() != null) {
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), DenyAllow.class);
				sqlHelper.insertAll(asycPack.getDenyAllowList());
			}

			segment = "passwordList";
			if (asycPack.getPasswordList() != null) {
				// Paths are recomputed from the name before the table is emptied; each written one is resolved once and used for check and write
				Map<Password, Path> passwordTargets = new IdentityHashMap<>();
				int passwordRow = 0;
				for (Password password : asycPack.getPasswordList()) {
					passwordRow++;
					if (!ImportFileGuard.validPasswordName(password.getName())) {
						throw new IllegalArgumentException("passwordList item " + passwordRow + " rejected");
					}
					if (StrUtil.isEmpty(password.getPathStr())) {
						// Nothing is written, so the path is neither resolved nor checked
						continue;
					}
					Path target = ImportFileGuard.passwordTarget(homeConfig.home, password.getName());
					if (Files.isSymbolicLink(target)) {
						throw new IllegalArgumentException("passwordList item " + passwordRow + " rejected");
					}
					passwordTargets.put(password, target);
				}
				for (Password password : asycPack.getPasswordList()) {
					password.setPath(homeConfig.home + ImportFileGuard.PASSWORD_DIR + password.getName());
				}
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), Password.class);
				sqlHelper.insertAll(asycPack.getPasswordList());

				for (Password password : asycPack.getPasswordList()) {
					if (StrUtil.isNotEmpty(password.getPathStr())) {
						FileUtil.writeString(password.getPathStr(), passwordTargets.get(password).toFile(), StandardCharsets.UTF_8);
					}
				}
			}

			// 导入证书
			segment = "certList";
			if (asycPack.getCertList() != null) {
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), Cert.class);
				sqlHelper.insertAll(asycPack.getCertList());
			}
			segment = "certCodeList";
			if (asycPack.getCertCodeList() != null) {
				sqlHelper.deleteByQuery(new ConditionAndWrapper(), CertCode.class);
				sqlHelper.insertAll(asycPack.getCertCodeList());
			}
			segment = "acmeZip";
			if (asycPack.getAcmeZip() != null) {
				certService.writeAcmeZipBase64(asycPack.getAcmeZip());
			}
			segment = "certZip";
			if (asycPack.getCertZip() != null) {
				certService.writeCertZipBase64(asycPack.getCertZip());
			}

		} catch (Exception e) {
			logger.error("setAsycPack failed at {}", segment, e);
			throw new AsycPackWriteException(segment, e);
		}

	}

	/**
	 * 測試所有代理目標的 TCP 連通性
	 */
	public List<Map<String, String>> testAllDestinations() {
		List<Map<String, String>> results = new ArrayList<>();

		// HTTP Server (proxyType=0)
		List<Server> httpServers = serverService.getListByProxyType(new String[] { "0" });
		for (Server server : httpServers) {
			if (server.getEnable() == null || !server.getEnable()) {
				continue;
			}
			String serverLabel = buildServerLabel(server);
			List<Location> locations = serverService.getLocationByServerId(server.getId());
			for (Location location : locations) {
				if (location.getEnable() != null && location.getEnable() == 0) {
					continue;
				}
				if (location.getType() == 0) {
					addProxyTestResult(results, serverLabel, location.getPath(), location.getValue());
				} else if (location.getType() == 2) {
					addUpstreamTestResults(results, serverLabel, location.getPath(), location.getUpstreamId());
				}
			}
		}

		// TCP/UDP Server (proxyType=1,2)
		List<Server> tcpUdpServers = serverService.getListByProxyType(new String[] { "1", "2" });
		for (Server server : tcpUdpServers) {
			if (server.getEnable() == null || !server.getEnable()) {
				continue;
			}
			String serverLabel = buildServerLabel(server);
			if (StrUtil.isNotEmpty(server.getProxyUpstreamId())) {
				addUpstreamTestResults(results, serverLabel, "stream", server.getProxyUpstreamId());
			}
		}

		return results;
	}

	private String buildServerLabel(Server server) {
		String label = "";
		if (StrUtil.isNotEmpty(server.getServerName())) {
			label = server.getServerName();
		}
		if (StrUtil.isNotEmpty(server.getListen())) {
			label += (label.isEmpty() ? "" : " ") + ":" + server.getListen();
		}
		if (label.isEmpty()) {
			label = server.getId();
		}
		return label;
	}

	private void addProxyTestResult(List<Map<String, String>> results, String serverLabel, String locationPath, String proxyPassUrl) {
		if (StrUtil.isEmpty(proxyPassUrl)) {
			return;
		}
		try {
			java.net.URL url = new java.net.URL(proxyPassUrl);
			String host = url.getHost();
			int port = url.getPort();
			if (port == -1) {
				port = "https".equalsIgnoreCase(url.getProtocol()) ? 443 : 80;
			}
			String destination = host + ":" + port;
			boolean ok = TelnetUtils.isRunning(host, port);

			Map<String, String> row = new LinkedHashMap<>();
			row.put("server", serverLabel);
			row.put("location", locationPath);
			row.put("destination", destination);
			row.put("status", ok ? "OK" : "FAIL");
			results.add(row);
		} catch (Exception e) {
			Map<String, String> row = new LinkedHashMap<>();
			row.put("server", serverLabel);
			row.put("location", locationPath);
			row.put("destination", proxyPassUrl);
			row.put("status", "FAIL");
			results.add(row);
		}
	}

	private void addUpstreamTestResults(List<Map<String, String>> results, String serverLabel, String locationPath, String upstreamId) {
		if (StrUtil.isEmpty(upstreamId)) {
			return;
		}
		Upstream upstream = sqlHelper.findById(upstreamId, Upstream.class);
		if (upstream == null || upstream.isBlockMode()) {
			return;
		}
		List<UpstreamServer> servers = upstreamService.getUpstreamServers(upstreamId);
		for (UpstreamServer us : servers) {
			if (us.getEnable() != null && us.getEnable() == 0) {
				continue;
			}
			String destination = us.getServer() + ":" + us.getPort();
			boolean ok = TelnetUtils.isRunning(us.getServer(), us.getPort());

			Map<String, String> row = new LinkedHashMap<>();
			row.put("server", serverLabel);
			row.put("location", locationPath + " -> " + upstream.getName());
			row.put("destination", destination);
			row.put("status", ok ? "OK" : "FAIL");
			results.add(row);
		}
	}

}
