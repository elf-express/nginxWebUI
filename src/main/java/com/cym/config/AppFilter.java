package com.cym.config;

import java.io.File;
import java.io.UnsupportedEncodingException;
import java.net.InetAddress;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.noear.solon.Solon;
import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Init;
import org.noear.solon.annotation.Inject;
import org.noear.solon.core.exception.StatusException;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.Cookie;
import org.noear.solon.core.handle.Filter;
import org.noear.solon.core.handle.FilterChain;
import org.noear.solon.core.handle.UploadedFile;
import org.noear.solon.core.util.KeyValues;
import org.noear.solon.core.util.MultiMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.mcp.NginxDocMcpServer;
import com.cym.model.Admin;
import com.cym.model.Message;
import com.cym.model.Remote;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.GeoipService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.service.UpgradeLock;
import com.cym.service.UploadTicketService;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.PropertiesUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;
import cn.hutool.json.JSONUtil;

@Component
public class AppFilter implements Filter {
	/**
	 * MCP 端點的比對前綴。
	 *
	 * 這裡的 path 是 {@code ctx.path().toLowerCase()},所以常數也要小寫才比得中 ——
	 * {@link NginxDocMcpServer#ENDPOINT} 的 javadoc 已要求全小寫,這裡再 toLowerCase() 一次
	 * 當作第二道保險:萬一有人把常數改成含大寫,認證閘會失效成 fail-open(端點掛著但沒人守)。
	 * 只算一次,不要在請求路徑上重複呼叫。
	 */
	private static final String MCP_PATH_PREFIX = NginxDocMcpServer.ENDPOINT.toLowerCase();

	/** 主控端轉發時附上的標頭：操作者在主控端是不是超管，值是 true 或 false（E-974） */
	public static final String OPERATOR_SUPER_HEADER = "X-NWUI-Operator-Super";

	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	AdminService adminService;
	@Inject
	MessageUtils m;
	@Inject
	CreditService creditService;
	@Inject("${solon.app.name}")
	String projectName;

	@Inject("${project.trustedTlsProxies:}")
	String trustedTlsProxies;

	@Inject("${project.hstsMaxAge:31536000}")
	int hstsMaxAge;

	private Set<InetAddress> tlsPeers = Set.of();

	@Init
	void initTransport() {
		tlsPeers = SameSiteCookies.parseProxies(trustedTlsProxies);
	}

	@Inject
	VersionConfig versionConfig;

	@Inject
	PropertiesUtils propertiesUtils;
	@Inject
	SettingService settingService;

	@Inject
	GeoipService geoipService;

	@Inject
	SqlHelper sqlHelper;

	@Inject
	NodeVersionGate nodeVersionGate;

	@Inject
	UpgradeLock upgradeLock = new UpgradeLock();

	/** 靜態檔的 ?v=，每次啟動換一個；匿名頁看得到，所以不能是版號 */
	final String jsrandom = newJsRandom();

	static String newJsRandom() {
		return String.format("%08x", new SecureRandom().nextInt());
	}

	@Override
	public void doFilter(Context ctx, FilterChain chain) throws Throwable {
		// todo: 原异常处理改为正常的上抛了
		try {
			doFilterDo(ctx, chain);
		} catch (StatusException e) {
			// 4xx 相关状态异常
			ctx.status(e.getCode());

			if (404 != e.getCode()) {
				logger.error(e.getMessage(), e);
			}
		} catch (Throwable e) {
			logger.error(e.getMessage(), e);
		}
	}

	private void doFilterDo(Context ctx, FilterChain chain) throws Throwable {
		String path = ctx.path().toLowerCase();

		// session cookie 與 CSRF token cookie 一律 SameSite=Strict（E-161）
		SameSiteCookies.install(ctx, tlsPeers, hstsMaxAge);

		// MCP 端點:未設定 mcp.token 一律 404(opt-in,既有部署升級後行為不變);
		// 設定了則檢查 Authorization: Bearer <token>。
		//
		// === 這一段必須留在 doFilterDo 的最前面,不要為了「過濾器分類整齊」把它往下搬 ===
		// 理由不是「早點擋比較快」,而是:未通過認證的請求不得觸發任何 DB 讀取與 i18n 建表。
		// 下面第一件事 frontInterceptor 就會做 1 次 settingService.get()、
		// 再把整份 properties 組成 messages/messageHeaders 表。
		// 搬到它後面等於讓任何人未經認證就能靠打 /mcp 逼出這些 DB 查詢。
		//
		// 讀取方式必須與 NginxDocMcpServer 的 @Condition 一致(同一個常數、同一個 getByExpr)。
		// Solon 的 cfg().get() 不查環境變數而 getByExpr() 會 —— 兩邊用不同讀法時,
		// 若有人用環境變數設 token,會變成 bean 有註冊、log 也印了端點,但這裡認為沒設而永遠回 404。
		if (path.startsWith(MCP_PATH_PREFIX)) {
			String expected = Solon.cfg().getByExpr(NginxDocMcpServer.TOKEN_KEY);
			if (StrUtil.isEmpty(expected)) {
				ctx.status(404);
				// 只說「未啟用」,不吐旗標名:匿名一次 GET 就能問出「這台是什麼、有什麼功能、
				// 旗標叫什麼」是不必要的資訊揭露。啟用方式屬於文件,不屬於匿名回應。
				ctx.contentType("text/plain;charset=utf-8");
				ctx.output("MCP 端點未啟用。\n");
				ctx.setHandled(true);
				return;
			}
			String auth = ctx.header("Authorization");
			// 常數時間比對:String.equals 一遇到不同的 byte 就回頭,理論上會洩漏「猜對幾個字元」。
			// 網路環境下這種時序差幾乎不可利用,但這是新增的認證路徑,寫對的成本只有一行。
			if (auth == null || !MessageDigest.isEqual(
					auth.getBytes(StandardCharsets.UTF_8),
					("Bearer " + expected).getBytes(StandardCharsets.UTF_8))) {
				ctx.status(401);
				// 401 保留說明:對方既然走到這裡就已經知道端點存在,告訴他該帶什麼 header
				// 是標準做法,而空 body 的 401 極難查(brief 自己就吐槽過)。
				// contentType 必須明寫:ctx.output(String) 只做 getBytes(charset),完全不設
				// content type,瀏覽器與非 UTF-8 主控台(例如 Windows cmd)會把中文顯示成亂碼,
				// 正好抵銷掉加 body 的用意。
				ctx.contentType("text/plain;charset=utf-8");
				ctx.output("MCP 端點需要認證:請帶 header `Authorization: Bearer <token>`。\n");
				ctx.setHandled(true);
				return;
			}
		}

		// 全局过滤器
		// 排除 /mcp:通過認證後執行會落到這裡,而 frontInterceptor 準備的是 Freemarker 頁面要的
		// ctx 屬性(DB 查詢 + O(messageHeaders × messages) 的 i18n 建表),JSON-RPC 回應一個都用不到
		// (反編譯 solon-ai-mcp 全部 class 掃過 Context.attr(單鍵),命中 0)。
		// 也順帶讓 /mcp 不會走到 :330 那個既有陷阱(lang 為非預期值時 properties 為 null → NPE)。
		//
		// 註:這裡省不掉 session。SOLONID 是 Solon 對「沒帶有效 session cookie 的請求」一律發的,
		// 與走不走 frontInterceptor 無關 —— 實測 /css/ 這種本來就跳過 frontInterceptor 的路徑
		// 同樣會收到 Set-Cookie。要讓 /mcp 真的不發 session cookie 得另外處理,不在本次範圍。
		if (!path.contains("/lib/") //
				&& !path.toLowerCase().contains("/js/") //
				&& !path.toLowerCase().contains("/doc/") //
				&& !path.toLowerCase().contains("/img/") //
				&& !path.toLowerCase().contains("/css/") //
				&& !path.startsWith(MCP_PATH_PREFIX)) {
			frontInterceptor(ctx);
		}

		// 沒有經過下面兩個檢查的（靜態檔的路徑）不套升版中的鎖，匿名的人才不會知道正在升版
		boolean accessChecked = false;

		// 登录过滤器
		if ((path.toLowerCase().contains("/adminPage/".toLowerCase()) || path.toLowerCase().contains("/doc.html") || path.toLowerCase().contains("/doc/api.html"))//
				&& !path.contains("/lib/") //
				&& !path.contains("/js/") //
				&& !path.contains("/img/") //
				&& !path.contains("/css/")) {
			if (!adminInterceptor(ctx)) {
				// 设置为已处理
				ctx.setHandled(true);
				return;
			}
			accessChecked = true;
		}

		// api过滤器
		if (path.toLowerCase().contains("/api/") //
				&& !path.contains("/lib/") //
				&& !path.contains("/doc/") //
				&& !path.contains("/js/") //
				&& !path.contains("/img/") //
				&& !path.contains("/css/")) {
			if (!apiInterceptor(ctx)) {
				// 设置为已处理
				ctx.setHandled(true);
				return;
			}
			accessChecked = true;
		}

		// 分页保存过滤
		if (StrUtil.isNotEmpty(ctx.param("limit"))) {
			ctx.sessionSet("limit", ctx.param("limit"));
		}

		// 管理员过滤器：只看 session 裡的帳號類型，只有超管（type=0）放行。
		// 接收端不採用請求參數 showAdmin，也不參與授權。
		if (requiresSuperAdmin(path) && !isPublicLogoRead(ctx.method(), path)) {
			Admin admin = (Admin) ctx.session("admin");

			if (admin == null || !Integer.valueOf(0).equals(admin.getType())) {
				JsonResult result = new JsonResult();
				result.setSuccess(false);
				result.setStatus("401");
				result.setMsg(m.get("loginStr.notPermission"));

				ctx.output(JSONUtil.toJsonPrettyStr(result));

				// 设置为已处理
				ctx.setHandled(true);
				return;
			}
		}

		if (!accessChecked || !isBlockedDuringUpgrade(path)) {
			chain.doFilter(ctx);
			return;
		}
		if (!upgradeLock.beginWrite()) {
			rejectUpgrading(ctx);
			ctx.setHandled(true);
			return;
		}
		try {
			chain.doFilter(ctx);
		} finally {
			upgradeLock.endWrite();
		}
	}

	/** 品牌 logo 的唯讀請求：所有登入帳號都要能載入外框，只放行這一條精確路徑的 GET／HEAD */
	static boolean isPublicLogoRead(String method, String path) {
		return AdminCsrfGuard.isSafeMethod(method) && "/adminpage/admin/logo".equals(AdminCsrfGuard.normalize(path));
	}

	/** API 說明頁的唯讀請求（E-900）：登入後由本機處理，只放行這兩條精確路徑的 GET／HEAD */
	static boolean isApiDocRead(String method, String path) {
		String normalized = AdminCsrfGuard.normalize(path);
		return AdminCsrfGuard.isSafeMethod(method) && ("/doc/api.html".equals(normalized) || "/doc.html".equals(normalized));
	}

	static boolean requiresSuperAdmin(String lowerPath) {
		if (lowerPath.contains("/adminpage/admin")) {
			return true;
		}
		// SSO 登入入口和回呼公開，其餘設定只允許超管存取。
		return (lowerPath.equals("/adminpage/sso") || lowerPath.startsWith("/adminpage/sso/"))
				&& !lowerPath.equals("/adminpage/sso/redirect")
				&& !lowerPath.equals("/adminpage/sso/code");
	}

	/** 匯出／匯入端點需要本機 super admin 判定（遠端模式下 controller 不會在主控端執行） */
	static boolean requiresLocalSuperAdmin(String path) {
		String normalized = normalizedPath(path);
		return "/adminpage/export/dataexport".equals(normalized)
				|| "/adminpage/export/dataimport".equals(normalized);
	}

	/**
	 * E-554：只給超管的寫入／下載端點（{@link #normalizedPath} 之後的小寫路徑）。
	 * 判斷的帳號依序是 session 帳號 → 沒有 session 時 creditKey 的帳號 → /api/* 的 token 帳號。
	 * 後續 Plan 只往這裡加路徑。E-647：四頁（upstream、stream、basic、template）與 /api/upstream、
	 * /api/basic、/api/param 的寫入共 29 條；upstreamStatus、upstreamOver 的 controller 檢查保留，
	 * 收進清單是為了在轉發前擋下。
	 */
	static final Set<String> SUPER_ADMIN_WRITE_PATHS = Set.of("/adminpage/geoip/download",
			"/adminpage/geoip/downloadcloudflare", "/adminpage/geo/addover", "/adminpage/geo/del",
			"/adminpage/denyallow/addover", "/adminpage/denyallow/del", "/api/denyallow/insertorupdate",
			"/api/denyallow/del", "/adminpage/asn/setprofile", "/adminpage/asn/syncmeta", "/adminpage/asn/addintent",
			"/adminpage/asn/pushintent", "/adminpage/asn/revokeintent", "/adminpage/asn/suggestcandidates",
			"/adminpage/asn/addover", "/adminpage/asn/del", "/adminpage/asn/setenable", "/adminpage/cert/addover",
			"/adminpage/cert/del", "/adminpage/cert/setautorenew", "/adminpage/cert/apply", "/adminpage/cert/gettxtvalue",
			"/adminpage/cert/download", "/api/cert/addover", "/api/cert/del", "/api/cert/setautorenew", "/api/cert/apply",
			"/api/cert/gettxtvalue", "/api/cert/download", "/adminpage/upstream/addover",
			"/adminpage/upstream/saveblock", "/adminpage/upstream/del", "/adminpage/upstream/setmonitor",
			"/adminpage/upstream/setorder", "/adminpage/upstream/editdescr", "/adminpage/upstream/upstreamstatus",
			"/adminpage/upstream/upstreamover", "/adminpage/stream/addover", "/adminpage/stream/saveblock",
			"/adminpage/stream/addtemplate", "/adminpage/stream/del", "/adminpage/stream/setorder",
			"/adminpage/stream/addgiudeover", "/adminpage/basic/addover", "/adminpage/basic/setorder",
			"/adminpage/basic/del", "/adminpage/basic/setmoduleenable", "/adminpage/template/addover",
			"/adminpage/template/del", "/api/upstream/insertorupdate", "/api/upstream/delete",
			"/api/upstream/insertorupdateserver", "/api/basic/insertorupdatebasic", "/api/basic/delbasic",
			"/api/basic/insertorupdatestream", "/api/basic/delstream", "/api/param/insertorupdate",
			"/api/param/del",
			// E-739：nginx 路徑設定與 QPS 停用／重試
			"/adminpage/monitor/addnginxgiudeover", "/adminpage/dashboard/qpsretry", "/adminpage/dashboard/qpsdisable",
			// E-746：反向代理寫入、主機檔案樹與 /api/server 寫入
			"/adminpage/server/addover", "/adminpage/server/setenable", "/adminpage/server/del",
			"/adminpage/server/importserver", "/adminpage/server/editdescr", "/adminpage/server/setorder",
			"/adminpage/server/setlocationdescr", "/adminpage/root/getlist", "/adminpage/root/mkdir",
			"/api/server/insertorupdate", "/api/server/delete", "/api/server/insertorupdatelocation",
			"/api/server/deletelocation",
			// E-743：生成設定、備份、http 參數與 AI 修正的寫入／執行，以及 /api/nginx、/api/basic 的 http 寫入
			"/adminpage/conf/savecmd", "/adminpage/conf/replace", "/adminpage/conf/runcmd", "/adminpage/conf/reload",
			"/adminpage/conf/decompose", "/adminpage/conf/check", "/adminpage/conf/checkdetail",
			"/adminpage/conf/checkbase", "/adminpage/bak/replace", "/adminpage/bak/del", "/adminpage/bak/delall",
			"/adminpage/http/addover", "/adminpage/http/del", "/adminpage/http/addgiudeover",
			"/adminpage/http/setorder", "/adminpage/http/setenable", "/adminpage/http/saveenable",
			"/adminpage/http/saveblock", "/adminpage/ai/fixconf", "/adminpage/ai/applyfix", "/api/nginx/replace",
			"/api/nginx/check", "/api/nginx/reload", "/api/nginx/runnginxcmd", "/api/basic/insertorupdatehttp",
			"/api/basic/delhttp",
			// E-952：WAF Webhook 設定與測試傳送；網址可能帶權杖，讀取也限超管
			"/adminpage/crowdsecguard/wafwebhook/settings", "/adminpage/crowdsecguard/wafwebhook/save",
			"/adminpage/crowdsecguard/wafwebhook/test",
			// E-1014：線上升版；controller 還會要求登入中的 session 與密碼
			"/adminpage/update/start");

	/** 升版中不收的請求（E-1014）：唯讀白名單、登入家族與升版端點以外的都算會改設定，不論方法 */
	static boolean isBlockedDuringUpgrade(String path) {
		String normalized = normalizedPath(path);
		return (normalized.startsWith("/adminpage/") || normalized.startsWith("/api/"))
				&& !AdminCsrfGuard.SAFE_GET_PATHS.contains(normalized) && !isLoginFamilyPath(normalized)
				&& !normalized.startsWith("/adminpage/update/");
	}

	static boolean requiresSuperAdminWrite(String path) {
		return SUPER_ADMIN_WRITE_PATHS.contains(normalizedPath(path));
	}

	/** 轉發時要帶上操作者角色的端點：節點要靠它判斷能不能放行網段（E-974） */
	static boolean carriesOperatorRole(String path) {
		return "/adminpage/crowdsecguard/targets/apply".equals(normalizedPath(path));
	}

	/** 回 401 loginStr.notPermission，並回 false 讓呼叫端結束這個請求 */
	private boolean rejectNotPermission(Context ctx) {
		JsonResult result = new JsonResult();
		result.setSuccess(false);
		result.setStatus("401");
		result.setMsg(m.get("loginStr.notPermission"));
		ctx.contentType("application/json;charset=utf-8");
		ctx.output(JSONUtil.toJsonPrettyStr(result));
		return false;
	}

	/** 回 upgradeStr.running，並回 false 讓呼叫端結束這個請求 */
	private boolean rejectUpgrading(Context ctx) {
		JsonResult result = new JsonResult();
		result.setSuccess(false);
		result.setMsg(m.get("upgradeStr.running"));
		ctx.contentType("application/json;charset=utf-8");
		ctx.output(JSONUtil.toJsonPrettyStr(result));
		return false;
	}

	private boolean apiInterceptor(Context ctx) {
		String token = ctx.header("token");
		Admin admin = adminService.getByToken(token);

		if (admin != null && admin.getApi()) {
			if (requiresSuperAdminWrite(ctx.path()) && !RemoteService.isSuperAdmin(admin)) {
				return rejectNotPermission(ctx);
			}
			return true;
		} else {

			JsonResult result = new JsonResult();
			result.setSuccess(false);
			result.setStatus("401");
			result.setMsg(m.get("apiStr.wrongToken"));

			ctx.output(JSONUtil.toJsonPrettyStr(result));
			return false;
		}

	}

	// SSO 設定與其字典屬於本機，外框的節點狀態仍須轉發。
	static boolean isLocalSsoDictionary(Context ctx) {
		return "/adminPage/i18n".equals(ctx.path()) && "GET".equals(ctx.method())
				&& "1".equals(ctx.header("X-SSO-Local")) && Boolean.TRUE.equals(ctx.session("isLogin"))
				&& ctx.session("admin") instanceof Admin admin && Integer.valueOf(0).equals(admin.getType());
	}

	/** 字典取自主控端的頁面（大小寫須相符）：遠端管理頁與監控首頁（E-739）。 */
	static final Set<String> LOCAL_DICTIONARY_PAGES = Set.of("remote", "monitor");

	// Set.of 的 contains(null) 會丟 NPE，沒帶標頭的請求先擋掉
	static boolean isLocalDictionaryPage(String page) {
		return page != null && LOCAL_DICTIONARY_PAGES.contains(page);
	}

	static boolean isLocalRemoteDictionary(Context ctx) {
		return "/adminPage/i18n".equals(ctx.path()) && "GET".equals(ctx.method())
				&& isLocalDictionaryPage(ctx.header("X-Local-Page")) && Boolean.TRUE.equals(ctx.session("isLogin"))
				&& ctx.session("admin") instanceof Admin;
	}

	// 僅供轉發排除條件比對。ctx.path() 已解碼，轉發仍使用原始網址。
	static String normalizedPath(String path) {
		if (path == null) {
			return "";
		}
		String value = path.toLowerCase(Locale.ROOT).replace('\\', '/');
		int semicolon = value.indexOf(';');
		int end = semicolon < 0 ? value.length() : semicolon;
		while (end > 0 && value.charAt(end - 1) <= ' ') {
			end--;
		}

		List<String> segments = new ArrayList<>();
		for (String segment : value.substring(0, end).split("/")) {
			if (segment.isEmpty() || segment.equals(".")) {
				continue;
			}
			if (segment.equals("..")) {
				if (!segments.isEmpty()) {
					segments.remove(segments.size() - 1);
				}
			} else {
				segments.add(segment);
			}
		}
		return (value.startsWith("/") ? "/" : "") + String.join("/", segments);
	}

	/** 更新相關的端點一律由本機回應；轉發的話，按下升級會升到選定的節點 */
	static boolean isLocalUpdatePath(String path) {
		String normalized = normalizedPath(path);
		return normalized.equals("/adminpage/main/autoupdate") || normalized.equals("/adminpage/conf/update")
				|| normalized.startsWith("/adminpage/update/");
	}

	/** E-825：舊頁網址（{@link #normalizedPath} 之後完全相等）對應的 Vue 頁；不是舊頁網址回 null */
	static String legacyPageRedirect(String path) {
		return switch (normalizedPath(path)) {
			case "/adminpage/cert", "/adminpage/denyallow" -> "/adminPage/protectionCert";
			case "/adminpage/bak" -> "/adminPage/conf";
			case "/adminpage/www", "/adminpage/password" -> "/adminPage/siteResource";
			default -> null;
		};
	}

	/** login 家族裡只收 POST 的端點（{@link #normalizedPath} 之後的小寫路徑）。renewCredit 由 controller 自己驗，不在這裡 */
	static final Set<String> LOGIN_POST_ONLY_PATHS = Set.of("/adminpage/login/login", "/adminpage/login/getauth",
			"/adminpage/login/getcredit", "/adminpage/login/autologin", "/adminpage/login/addadmin",
			"/adminpage/login/changelang", "/adminpage/login/loginout");

	/** 免登入的路徑：登入頁與它底下的端點，以及 SSO 的入口與回呼。傳入 {@link #normalizedPath} 之後的路徑 */
	static boolean isLoginFamilyPath(String normalized) {
		return normalized.equals("/adminpage/login") || normalized.startsWith("/adminpage/login/")
				|| normalized.equals("/adminpage/sso/code") || normalized.equals("/adminpage/sso/redirect");
	}

	/**
	 * login 家族的方法與 CSRF 規則。切換語言一律要 token；登出只有已登入時要，沒登入時沒有東西可以清。
	 * 其餘端點在登入前呼叫，還沒有可以綁定的 session，不檢查 token。
	 */
	static AdminCsrfGuard.Verdict loginFamilyVerdict(String method, String normalized, boolean loggedIn, String sessionToken,
			String requestToken) {
		if (!LOGIN_POST_ONLY_PATHS.contains(normalized)) {
			return AdminCsrfGuard.Verdict.ALLOW;
		}
		if (!"POST".equalsIgnoreCase(method)) {
			return AdminCsrfGuard.Verdict.METHOD_NOT_ALLOWED;
		}
		boolean needsToken = "/adminpage/login/changelang".equals(normalized)
				|| "/adminpage/login/loginout".equals(normalized) && loggedIn;
		return !needsToken || AdminCsrfGuard.tokenMatches(sessionToken, requestToken) ? AdminCsrfGuard.Verdict.ALLOW
				: AdminCsrfGuard.Verdict.TOKEN_REJECTED;
	}

	private boolean adminInterceptor(Context ctx) {
		String ctxStr = getCtxStr(ctx);

		// login 家族免登入，但仍檢查方法與 token；不往下走，所以也不會轉發到遠端節點
		String normalized = normalizedPath(ctx.path());
		if (isLoginFamilyPath(normalized)) {
			AdminCsrfGuard.Verdict verdict = loginFamilyVerdict(ctx.method(), normalized, Boolean.TRUE.equals(ctx.session("isLogin")),
					(String) ctx.session(AdminCsrfGuard.SESSION_KEY), requestCsrfToken(ctx));
			return verdict == AdminCsrfGuard.Verdict.ALLOW || rejectByCsrfGuard(ctx, verdict);
		}

		String creditKey = ctx.param("creditKey");
		boolean isCredit = creditService.check(creditKey);

		Boolean isLogin = (Boolean) ctx.session("isLogin");
		if (!((isLogin != null && isLogin) || isCredit)) {
			ctx.redirect("/adminPage/login");
			return false;
		}

		// E-900：說明頁是主控端 jar 裡的靜態檔，不套 GET 白名單，遠端模式也不轉發（轉發會變成 POST）
		if (isApiDocRead(ctx.method(), ctx.path())) {
			return true;
		}

		// 方法與 CSRF 檢查要在下面轉發遠端之前：轉發一律以 POST 送出，遠端節點分不出原本是不是 GET
		if (!csrfInterceptor(ctx, isCredit)) {
			return false;
		}

		// E-825：舊頁網址一律由主控轉到 Vue 頁，遠端模式也不轉發到節點
		String redirect = legacyPageRedirect(ctx.path());
		if (redirect != null) {
			ctx.redirect(redirect);
			return false;
		}

		// E-554：寫入限超管，要在轉發遠端之前檢查。有 session 時只看 session 帳號
		// （另帶別人的 creditKey 也不改判斷），沒有 session 才看 creditKey 對應的帳號。
		if (requiresSuperAdminWrite(ctx.path())) {
			Admin writer = Boolean.TRUE.equals(isLogin) ? (Admin) ctx.session("admin") : adminService.getByCreditKey(creditKey);
			if (!RemoteService.isSuperAdmin(writer)) {
				return rejectNotPermission(ctx);
			}
		}

		String localType = (String) ctx.session("localType");
		if (localType != null //
				&& localType.equals("remote") //
				&& !isLocalSsoDictionary(ctx) //
				&& !isLocalRemoteDictionary(ctx) //
				&& !isLocalUpdatePath(ctx.path()) //
				&& !ctx.path().toLowerCase().contains("adminPage/remote".toLowerCase()) //
				&& !ctx.path().toLowerCase().contains("adminPage/admin".toLowerCase()) //
				&& !ctx.path().toLowerCase().contains("adminPage/sso".toLowerCase()) //
				&& !ctx.path().toLowerCase().contains("adminPage/about".toLowerCase()) //
				// 首頁儀表板只呈現本機節點，不轉發
				&& !ctx.path().toLowerCase().contains("adminPage/dashboard".toLowerCase()) //
				// 匯出頁的角色旗標只讀本機 session，不轉發
				&& !"/adminpage/export/pagedata".equals(normalizedPath(ctx.path())) //
				// 防護與憑證頁的角色旗標只讀本機 session，不轉發
				&& !"/adminpage/protectioncert/role".equals(normalizedPath(ctx.path())) //
				// 外框資料取自主控端帳號與 session，不轉發
				&& !"/adminpage/shell/bootstrap".equals(normalizedPath(ctx.path())) //
		) {
			// E-606：匯出／匯入在主控端轉發前先檢查，不能靠遠端節點的 controller 把關。
			// 不看 isCredit：creditKey 是節點間的憑證，不代表操作者是超管。
			if (requiresLocalSuperAdmin(ctx.path())) {
				Admin sessionAdmin = (Admin) ctx.session("admin");
				if (sessionAdmin == null || !Integer.valueOf(0).equals(sessionAdmin.getType())) {
					JsonResult result = new JsonResult();
					result.setSuccess(false);
					result.setStatus("401");
					result.setMsg(m.get("exportStr.noPermission"));
					ctx.contentType("application/json;charset=utf-8");
					ctx.output(JSONUtil.toJsonPrettyStr(result));
					return false;
				}
			}

			// 轉發不改本機的設定，不必等它結束，但升版中一樣不收
			if (upgradeLock.active() && isBlockedDuringUpgrade(ctx.path())) {
				return rejectUpgrading(ctx);
			}

			// 转发到远程服务器
			// E-767：session 裡是切換當時的副本，位址與 creditKey 可能已改；每次都從資料庫重讀
			Remote sessionRemote = (Remote) ctx.session("remote");
			Remote remote = sessionRemote == null ? null : sqlHelper.findById(sessionRemote.getId(), Remote.class);
			if (remote == null) {
				ctx.sessionSet("localType", "local");
				ctx.sessionRemove("remote");
				ctx.redirect("/adminPage/login/noServer");
				return false;
			}
			// E-820：節點版本和主控不同時不轉發頁面。不改 session：節點升到同版後重新整理就能用
			if (NodeVersionGate.isNodePage(ctx.path())) {
				NodeVersionGate.Verdict verdict = nodeVersionGate.check(remote);
				if (verdict == NodeVersionGate.Verdict.UNREACHABLE) {
					ctx.redirect("/adminPage/login/noServer");
					return false;
				}
				if (verdict == NodeVersionGate.Verdict.OUTDATED) {
					ctx.contentType("text/html;charset=utf-8");
					ctx.output(nodeVersionGate.noticeHtml());
					return false;
				}
			}
			String url = buildUrl(ctxStr, ctx, remote);

			try {
				HttpResponse httpResponse = null;
				if (url.contains("main/upload")) {
					// 上传文件
					Map<String, Object> map = new HashMap<>();
					map.put("creditKey", remote.getCreditKey());

					UploadedFile uploadedFile = ctx.file("file");

					// E-666：上傳的可能是私鑰。每次請求用獨立目錄，轉發成功或失敗都整個刪掉
					File tempDir = Files.createTempDirectory(FileUtil.getTmpDir().toPath(), "remote-upload-").toFile();
					try {
						File temp = new File(tempDir, UploadTicketService.safeUploadName(uploadedFile.getName()));
						uploadedFile.transferTo(temp);
						map.put("file", temp);

						httpResponse = HttpRequest.post(url).form(map).execute();
					} finally {
						FileUtil.del(tempDir);
					}
				} else {
					// 普通请求
					Admin admin = new BaseController().getAdmin();
					// todo: ctx.paramsMap() 已取消，复用 ctx.paramMap()
					String body = buldBody(ctx.paramMap(), remote, admin);

					HttpRequest request = HttpRequest.post(url).body(body);
					if (carriesOperatorRole(ctx.path())) {
						request.header(OPERATOR_SUPER_HEADER, String.valueOf(RemoteService.isSuperAdmin((Admin) ctx.session("admin"))));
					}
					httpResponse = request.execute();
				}

				ctx.charset("utf-8");
				ctx.headerSet("Content-Type", httpResponse.header("Content-Type"));
				ctx.headerSet("content-disposition", httpResponse.header("content-disposition")); // 设置文件名
				// E-726：節點回 4xx/5xx 時照原狀態碼回給瀏覽器，要在輸出內容之前設定
				int status = httpResponse.getStatus();
				if (status >= 400) {
					ctx.status(status);
				}
				// 以位元組原樣輸出（ZIP 等二進位內容不能先轉成字串）。
				// Content-Length 為 0 時 hutool 會自己補一段錯誤文字，所以先判斷長度、不輸出；
				// 沒給長度是 -1，照常輸出。位元組是 null 或長度 0 時也不輸出，不丟例外。
				if (httpResponse.contentLength() != 0) {
					byte[] bytes = httpResponse.bodyBytes();
					if (bytes != null && bytes.length > 0) {
						ctx.output(bytes);
					}
				}

			} catch (Exception e) {
				logger.error(e.getMessage(), e);
				ctx.redirect("/adminPage/login/noServer");
			}

			return false;
		}

		return true;
	}

	/**
	 * 後台請求的方法與 CSRF 檢查（E-161）：GET/HEAD 只能打唯讀白名單，其餘要帶與 session 綁定的 token。
	 * 以 creditKey 認證的請求（主控端轉發給遠端節點）不靠瀏覽器 cookie，只套方法規則。
	 */
	private boolean csrfInterceptor(Context ctx, boolean isCredit) {
		String sessionToken = isCredit ? null : ensureCsrfToken(ctx);
		AdminCsrfGuard.Verdict verdict = AdminCsrfGuard.check(ctx.method(), ctx.path(), isCredit, sessionToken, requestCsrfToken(ctx));
		return verdict == AdminCsrfGuard.Verdict.ALLOW || rejectByCsrfGuard(ctx, verdict);
	}

	/** 請求帶的 token：先看 header，沒有才看表單欄位 */
	private static String requestCsrfToken(Context ctx) {
		String requestToken = ctx.header(AdminCsrfGuard.HEADER);
		return StrUtil.isEmpty(requestToken) ? ctx.param(AdminCsrfGuard.PARAM) : requestToken;
	}

	/** 回 405 或 403，並回 false 讓呼叫端結束這個請求 */
	private boolean rejectByCsrfGuard(Context ctx, AdminCsrfGuard.Verdict verdict) {
		JsonResult result = new JsonResult();
		result.setSuccess(false);
		if (verdict == AdminCsrfGuard.Verdict.METHOD_NOT_ALLOWED) {
			ctx.status(405);
			ctx.headerSet("Allow", "POST");
			result.setStatus("405");
			result.setMsg(m.get("commonStr.methodNotAllowed"));
		} else {
			ctx.status(403);
			result.setStatus("403");
			result.setMsg(m.get("commonStr.csrfRejected"));
		}
		ctx.contentType("application/json;charset=utf-8");
		ctx.output(JSONUtil.toJsonPrettyStr(result));
		return false;
	}

	/** 取得 session 的 CSRF token，沒有就產生；cookie 與 session 不一致時重發 cookie 給前端讀取 */
	public static String ensureCsrfToken(Context ctx) {
		String token = (String) ctx.session(AdminCsrfGuard.SESSION_KEY);
		if (StrUtil.isEmpty(token)) {
			token = AdminCsrfGuard.newToken();
			ctx.sessionSet(AdminCsrfGuard.SESSION_KEY, token);
		}
		if (!token.equals(ctx.cookie(AdminCsrfGuard.COOKIE))) {
			ctx.cookieSet(new Cookie(AdminCsrfGuard.COOKIE, token).path("/").httpOnly(false));
		}
		return token;
	}

	/** 換一個新的 CSRF token，舊的立刻失效 */
	public static void renewCsrfToken(Context ctx) {
		ctx.sessionRemove(AdminCsrfGuard.SESSION_KEY);
		ensureCsrfToken(ctx);
	}

	private void frontInterceptor(Context ctx) {
		// 比 adminInterceptor 早執行，要自己判斷是不是節點間轉發
		boolean isCredit = creditService.check(ctx.param("creditKey"));
		String ctxStr = resolveCtx(ctx, isCredit);

		ctx.attrSet("ctx", ctxStr);

		ctx.attrSet("jsrandom", jsrandom);
		ctx.attrSet("projectName", projectName);

		// 读取配置文件
		Properties properties = null;
		String lang = settingService.get("lang");
		if (StrUtil.isEmpty(lang)) {
			properties = m.getProperties();
		}
		if ("en_US".equals(lang)) {
			properties = m.getPropertiesEN();
		}
		if ("zh_TW".equals(lang)) {
			properties = m.getPropertiesTW();
		}
		if (properties == null) {
			properties = m.getProperties();
		}

		// js国际化
		Set<String> messageHeaders = new HashSet<>();
		List<Message> messages = new ArrayList<>();
		for (String key : properties.stringPropertyNames()) {
			Message message = new Message();
			message.setKey(key);
			message.setValue(properties.getProperty(key));
			messages.add(message);

			messageHeaders.add(key.split("\\.")[0]);
		}

		ctx.attrSet("messageHeaders", messageHeaders);
		ctx.attrSet("messages", messages);

		// html国际化
		for (String key : messageHeaders) {
			Map<String, String> map = new HashMap<>();
			for (Message message : messages) {
				if (message.getKey().split("\\.")[0].equals(key)) {
					map.put(message.getKey().split("\\.")[1], message.getValue());
				}
			}

			ctx.attrSet(key, map);
		}

	}

	private String buldBody(MultiMap<String> parameterMap, Remote remote, Admin admin) throws UnsupportedEncodingException {
		List<String> body = new ArrayList<>();
		body.add("creditKey=" + remote.getCreditKey());
		if (admin != null) {
			body.add("adminName=" + admin.getName());
		}

		for (KeyValues<String> kv : parameterMap) {
			for (String value : kv.getValues()) {
				body.add(kv.getKey() + "=" + URLEncoder.encode(value, "UTF-8"));
			}

		}

		return StrUtil.join("&", body);
	}

	/** 轉發網址：節點位址加原請求路徑。路徑與 ctx.path() 取自同一個 URI（保留原始編碼），與權限檢查看的路徑一致 */
	String buildUrl(String ctxStr, Context ctx, Remote remote) {
		String url = remote.getProtocol() + "://" + remote.getIp() + ":" + remote.getPort() + URI.create(ctx.url()).getRawPath();

		return url + "?jsrandom=" + System.currentTimeMillis() + //
				"&protocol=" + remote.getProtocol() + //
				"&ctx=" + Base64.encode(ctxStr);
	}

	/** 網址來源的格式：//主機[:埠]，主機名允許底線，IPv6 要有中括號 */
	static final Pattern CTX_PATTERN = Pattern.compile("^//([A-Za-z0-9._-]{1,253}|\\[[0-9A-Fa-f:.]{2,45}\\])(:([0-9]{1,5}))?$");

	static boolean isValidCtx(String value) {
		Matcher matcher = CTX_PATTERN.matcher(value);
		return matcher.matches() && (matcher.group(3) == null || isValidPort(matcher.group(3)));
	}

	private static boolean isValidPort(String port) {
		if (port == null || !port.matches("[0-9]{1,5}")) {
			return false;
		}
		int value = Integer.parseInt(port);
		return value >= 1 && value <= 65535;
	}

	/** 沒帶埠時補上 X-Forwarded-Port；埠不合格只忽略埠，hostCtx 不合格回 null */
	static String withPort(String hostCtx, String forwardedPort) {
		if (!isValidCtx(hostCtx)) {
			return null;
		}
		Matcher matcher = CTX_PATTERN.matcher(hostCtx);
		if (matcher.matches() && matcher.group(2) != null) {
			return hostCtx;
		}
		return isValidPort(forwardedPort) ? hostCtx + ":" + forwardedPort : hostCtx;
	}

	/** 頁面的網址來源：?ctx= 只有節點間轉發（帶有效 creditKey）才採用，其餘看請求標頭 */
	String resolveCtx(Context ctx, boolean isCredit) {
		String param = ctx.param("ctx");
		if (isCredit && StrUtil.isNotBlank(param)) {
			try {
				String decoded = Base64.decodeStr(param);
				if (isValidCtx(decoded)) {
					return decoded;
				}
			} catch (RuntimeException e) {
				// 不是合法 Base64，改用請求標頭
				logger.debug("invalid ctx param", e);
			}
		}
		return getCtxStr(ctx);
	}

	/** 依序試 X-Forwarded-Host、Host、請求網址的主機，都不合格時回空字串（頁面用同源相對路徑） */
	public String getCtxStr(Context context) {
		String forwardedHost = context.header("X-Forwarded-Host");
		if (forwardedHost != null) {
			String ctx = "//" + StrUtil.subBefore(forwardedHost, ",", false).trim();
			if (isValidCtx(ctx)) {
				return ctx;
			}
		}

		String forwardedPort = context.header("X-Forwarded-Port");
		String ctx = withPort("//" + StrUtil.nullToEmpty(context.header("Host")), forwardedPort);
		if (ctx == null) {
			String[] parts = context.url().split("/");
			ctx = parts.length > 2 && parts[1].isEmpty() ? withPort("//" + parts[2], forwardedPort) : null;
		}
		return ctx == null ? "" : ctx;
	}

}
