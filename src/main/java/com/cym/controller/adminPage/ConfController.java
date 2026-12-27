package com.cym.controller.adminPage;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.ConfExt;
import com.cym.ext.ConfFile;
import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.model.Admin;
import com.cym.model.Setting;
import com.cym.service.ConfService;
import com.cym.service.NginxTestService;
import com.cym.service.ServerService;
import com.cym.service.SettingService;
import com.cym.service.UpstreamService;
import com.cym.utils.BaseController;
import com.cym.utils.CmdOutputHtml;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;
import com.cym.utils.NginxPathGuard;
import com.cym.utils.NginxPathGuard.Kind;
import com.cym.utils.NginxUtils;
import com.cym.utils.SystemTool;
import com.cym.utils.ToolUtils;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.RuntimeUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;

@Controller
@Mapping("/adminPage/conf")
public class ConfController extends BaseController {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	UpstreamService upstreamService;
	@Inject
	SettingService settingService;
	@Inject
	ServerService serverService;
	@Inject
	ConfService confService;
	@Inject
	NginxTestService nginxTestService;

	String aesKey = "aes";

	/** 替換等鎖逾時；NginxApiController 靠這個型別把逾時和其他失敗分開 */
	public static class LockTimeout extends JsonResult {
	}

	@Mapping("pageData")
	public JsonResult pageData() {
		// Vue 載入只讀取設定，不像舊版 index 會寫回整理後的路徑。
		Map<String, Object> data = new LinkedHashMap<>();
		for (String key : List.of("nginxPath", "nginxExe", "nginxDir")) {
			data.put(key, StrUtil.nullToEmpty(ToolUtils.handleConf(settingService.get(key))));
		}
		data.put("decompose", "true".equals(settingService.get("decompose")));
		data.put("tmp", homeConfig.home + "temp/nginx.conf");
		return renderSuccess(data);
	}

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, String legacy) {
		if (!"1".equals(legacy)) {
			modelAndView.view("/adminPage/conf/spa.html");
			return modelAndView;
		}

		// 获取并过滤数据库中的路径（只用於顯示，不寫回設定）
		String nginxPath = ToolUtils.handleConf(settingService.get("nginxPath"));
		modelAndView.put("nginxPath", nginxPath);

		String nginxExe = ToolUtils.handleConf(settingService.get("nginxExe"));
		modelAndView.put("nginxExe", nginxExe);

		String nginxDir = ToolUtils.handleConf(settingService.get("nginxDir"));
		modelAndView.put("nginxDir", nginxDir);

		String decompose = settingService.get("decompose");
		modelAndView.put("decompose", decompose);

		modelAndView.put("tmp", homeConfig.home + "temp/nginx.conf");

		modelAndView.view("/adminPage/conf/index.html");
		return modelAndView;
	}

	@Mapping(value = "nginxStatus")
	public JsonResult nginxStatus() {
		if (NginxUtils.isRun()) {
			return renderSuccess(m.get("confStr.nginxStatus") + "：<span class='green'>" + m.get("confStr.running") + "</span>");
		} else {
			return renderSuccess(m.get("confStr.nginxStatus") + "：<span class='red'>" + m.get("confStr.stopped") + "</span>");
		}

	}

	@Mapping(value = "replace")
	public JsonResult replace(String json, String adminName) {

		if (StrUtil.isEmpty(json)) {
			json = getReplaceJson();
		}

		ConfPayload.Submission submission;
		try {
			submission = ConfPayload.parseSubmission(json, true);
		} catch (ConfPayload.Invalid e) {
			return renderError(m.get("confStr.subNameInvalid"));
		}
		String savedPath = settingService.get("nginxPath");
		String nginxPath = savedPath;
		if (submission.nginxPath() != null && !Objects.equals(ToolUtils.handlePath(submission.nginxPath()), ToolUtils.handlePath(nginxPath))) {
			return renderError(m.get("confStr.nginxPathInvalid"));
		}
		ConfPayload payload = submission.payload();

		if (StrUtil.isNotEmpty(nginxPath) && FileUtil.isDirectory(nginxPath.replace('\\', '/'))) {
			// 是文件夹, 提示
			return renderError(m.get("confStr.error2"));
		}

		nginxPath = NginxPathGuard.check(Kind.CONF, nginxPath).orElse(null);
		if (nginxPath == null) {
			return renderError(m.get("confStr.nginxPathInvalid"));
		}
		try {
			adminName = replaceOperator(adminName);
			if (StrUtil.isEmpty(adminName)) {
				return renderError(m.get("confStr.error3"));
			}

			ConfWriteLock.Result lock = ConfWriteLock.tryAcquire("op=replace");
			if (lock == ConfWriteLock.Result.TIMEOUT) {
				return lockTimeout();
			}
			if (lock != ConfWriteLock.Result.ACQUIRED) {
				return renderError(m.get("confStr.stoppedRetry"));
			}
			try {
				// 比正規化後的路徑：等待中的重載會把同一個路徑正規化後寫回設定
				if (!Objects.equals(ToolUtils.handlePath(savedPath), ToolUtils.handlePath(settingService.get("nginxPath")))) {
					return renderError(m.get("confStr.stoppedRetry"));
				}
				confService.replace(nginxPath, payload.nginxContent(), payload.subContent(), payload.subName(), true, adminName);
				return renderSuccess(m.get("confStr.replaceSuccess"));
			} finally {
				ConfWriteLock.unlock();
			}
		} catch (ConfPayload.Invalid e) {
			return renderError(m.get("confStr.subNameInvalid"));
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			return renderError(m.get("confStr.error3"));
		}

	}

	private JsonResult lockTimeout() {
		JsonResult result = new LockTimeout();
		result.setSuccess(false);
		result.setStatus("500");
		result.setMsg(m.get("confStr.busyRetry"));
		return result;
	}

	/**
	 * 替換的操作人：以驗證過的帳號為準，請求自己填的名字只在沒有驗證身分時才採用。
	 * 取不到回 null。
	 */
	private String replaceOperator(String adminName) {
		Context ctx = Context.current();
		if (ctx == null) {
			// 排程或測試直接呼叫，沒有請求環境
			return adminName;
		}
		Object session = ctx.session("admin");
		if (session instanceof Admin sessionAdmin && StrUtil.isNotBlank(sessionAdmin.getName())) {
			return sessionAdmin.getName();
		}
		String token = ctx.header("token");
		if (StrUtil.isNotEmpty(token)) {
			Admin byToken = adminService.getByToken(token);
			if (byToken != null && StrUtil.isNotBlank(byToken.getName())) {
				return byToken.getName();
			}
		}
		if (StrUtil.isNotEmpty(adminName)) {
			return adminName;
		}
		Admin byCredit = adminService.getByCreditKey(ctx.param("creditKey"));
		return byCredit == null ? null : byCredit.getName();
	}

	public String getReplaceJson() {
		String decompose = settingService.get("decompose");
		ConfExt confExt = confService.buildConf(StrUtil.isNotEmpty(decompose) && decompose.equals("true"), false);

		JSONObject jsonObject = new JSONObject();
		jsonObject.set("nginxContent", Base64.encode(confExt.getConf()));
		jsonObject.set("subContent", new JSONArray());
		jsonObject.set("subName", new JSONArray());
		for (ConfFile confFile : confExt.getFileList()) {
			jsonObject.getJSONArray("subContent").add(Base64.encode(confFile.getConf()));
			jsonObject.getJSONArray("subName").add(confFile.getName());
		}
		return jsonObject.toStringPretty();
	}

	/**
	 * 检查数据库内部配置
	 * 
	 * @param nginxPath
	 * @param nginxExe
	 * @param nginxDir
	 * @return
	 */
	/** checkBase 的 nginx -t 時限（秒）；測試可調短 */
	long checkTimeoutSeconds = NginxTestService.checkTimeoutSeconds();
	Function<String, String> checkBaseExec = cmd -> {
		try {
			return NginxTestService.execWithTimeout(cmd, checkTimeoutSeconds);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new NginxTestService.NginxTimeoutException("nginx -t interrupted: " + cmd, "");
		}
	};

	@Mapping(value = "checkBase")
	public JsonResult checkBase() {
		String nginxExe = settingService.get("nginxExe");
		String nginxDir = settingService.get("nginxDir");

		ConfExt confExt = confService.buildConf(false, true);

		String nginxContent = confExt.getConf();
		List<String> subContent = confExt.getFileList().stream().map(ConfFile::getConf).collect(Collectors.toList());
		List<String> subName = confExt.getFileList().stream().map(ConfFile::getName).collect(Collectors.toList());

		// E-538：寫 temp 與 nginx -t 和其他校驗入口共用同一把鎖（buildConf 已在鎖外做完）
		return NginxTestService.withTempLock(() -> checkBaseLocked(nginxExe, nginxDir, nginxContent, subContent, subName));
	}

	private JsonResult checkBaseLocked(String nginxExe, String nginxDir, String nginxContent, List<String> subContent, List<String> subName) {
		String cmd;
		try {
			cmd = NginxTestService.prepareTestCommand(nginxExe, nginxDir, confService, homeConfig.home,
					new ConfPayload(nginxContent, subContent, subName));
		} catch (ConfPayload.Invalid e) {
			return renderError(m.get("confStr.subNameInvalid"));
		}
		if (cmd == null) {
			return renderError(m.get("confStr.nginxPathInvalid"));
		}
		if (StrUtil.isEmpty(nginxExe)) {
			return renderError(CmdOutputHtml.blue(cmd) + "<br>" + m.get("confStr.verifyFail") + "<br>");
		}

		String rs;
		try {
			rs = checkBaseExec.apply(cmd);
		} catch (NginxTestService.NginxTimeoutException e) {
			logger.warn(e.getMessage());
			return renderError(CmdOutputHtml.blue(cmd) + "<br>" + m.get("confStr.verifyTimeout"));
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			rs = StrUtil.nullToEmpty(e.getMessage());
		}

		cmd = CmdOutputHtml.blue(cmd);
		if (rs.contains("successful")) {
			return renderSuccess(cmd + "<br>" + m.get("confStr.verifySuccess") + "<br>" + CmdOutputHtml.lines(rs));
		} else {
			return renderError(cmd + "<br>" + m.get("confStr.verifyFail") + "<br>" + CmdOutputHtml.lines(rs));
		}

	}

	/**
	 * 检查页面上的配置
	 * 
	 * @param nginxPath
	 * @param nginxExe
	 * @param nginxDir
	 * @param json
	 * @return
	 */
	@Mapping(value = "check")
	public JsonResult check(String nginxPath, String nginxExe, String nginxDir, String json) {
		JsonResult rejection = rejectPathParams(nginxExe, nginxDir);
		if (rejection != null) {
			return rejection;
		}
		try {
			return renderSuccess(checkHtml(runCheck(nginxExe, nginxDir, json)));
		} catch (ConfPayload.Invalid e) {
			return renderError(m.get("confStr.subNameInvalid"));
		}
	}

	/** 與 check 相同，另回 passed 讓前端判斷成敗（E-383） */
	@Mapping(value = "checkDetail")
	public JsonResult checkDetail(String nginxPath, String nginxExe, String nginxDir, String json) {
		JsonResult rejection = rejectPathParams(nginxExe, nginxDir);
		if (rejection != null) {
			return rejection;
		}
		NginxTestResult result;
		try {
			result = runCheck(nginxExe, nginxDir, json);
		} catch (ConfPayload.Invalid e) {
			return renderError(m.get("confStr.subNameInvalid"));
		}
		Map<String, Object> map = new HashMap<>();
		map.put("passed", result.passed());
		map.put("timedOut", result.timedOut());
		map.put("html", checkHtml(result));
		return renderSuccess(map);
	}

	private JsonResult rejectPathParams(String nginxExe, String nginxDir) {
		if ((StrUtil.isNotEmpty(nginxExe) && NginxPathGuard.check(Kind.EXE, nginxExe).isEmpty())
				|| (nginxDir != null && NginxPathGuard.check(Kind.DIR, nginxDir).isEmpty())) {
			return renderError(m.get("confStr.nginxPathInvalid"));
		}
		return null;
	}

	private NginxTestResult runCheck(String nginxExe, String nginxDir, String json) {
		if (nginxExe == null) {
			nginxExe = settingService.get("nginxExe");
		}
		if (nginxDir == null) {
			nginxDir = settingService.get("nginxDir");
		}
		return nginxTestService.test(nginxExe, nginxDir, ConfPayload.parse(json));
	}

	String checkHtml(NginxTestResult result) {
		String cmd = CmdOutputHtml.blue(result.cmd());
		String verdict = m.get(result.passed() ? "confStr.verifySuccess" : result.timedOut() ? "confStr.verifyTimeout" : "confStr.verifyFail");
		return cmd + "<br>" + verdict + "<br>" + CmdOutputHtml.lines(result.output());
	}

	@Mapping(value = "saveCmd")
	public JsonResult saveCmd(String nginxPath, String nginxExe, String nginxDir) {
		nginxPath = ToolUtils.handlePath(nginxPath);
		nginxExe = ToolUtils.handlePath(nginxExe);
		nginxDir = ToolUtils.handlePath(nginxDir);

		// null＝沒送（不動、不算失敗）；空字串＝清空；非空而不合格＝不存並回失敗（E-634）
		boolean invalid = false;
		if (StrUtil.isNotEmpty(nginxPath)) {
			nginxPath = NginxPathGuard.check(Kind.CONF, nginxPath).orElse(null);
			invalid |= nginxPath == null;
		}
		if (StrUtil.isNotEmpty(nginxExe)) {
			nginxExe = NginxPathGuard.check(Kind.EXE, nginxExe).orElse(null);
			invalid |= nginxExe == null;
		}
		if (StrUtil.isNotEmpty(nginxDir)) {
			nginxDir = NginxPathGuard.check(Kind.DIR, nginxDir).orElse(null);
			invalid |= nginxDir == null;
		}

		if (nginxPath != null) {
			settingService.set("nginxPath", nginxPath);
			// System.out.println("nginxPath -> " + nginxPath);
		}
		if (nginxExe != null) {
			settingService.set("nginxExe", nginxExe);
			// System.out.println("nginxExe -> " + nginxExe);
		}
		if (nginxDir != null) {
			settingService.set("nginxDir", nginxDir);
			// System.out.println("nginxDir -> " + nginxDir);
		}

		Map<String, String> map = new HashMap<>();
		map.put("nginxPath", nginxPath);
		map.put("nginxExe", nginxExe);
		map.put("nginxDir", nginxDir);
		if (invalid) {
			JsonResult result = renderError(m.get("confStr.nginxPathInvalid"));
			result.setObj(map);
			return result;
		}
		return renderSuccess(map);
	}

	/** 重載指令的預設時限（秒） */
	static final long DEFAULT_RELOAD_TIMEOUT_SECONDS = 60;
	/** 系統屬性：覆寫重載指令的時限（秒），每次重載都重讀；測試用它縮短 */
	static final String RELOAD_TIMEOUT_PROPERTY = "nginxwebui.reloadTimeoutSeconds";

	static long reloadTimeoutSeconds() {
		String v = System.getProperty(RELOAD_TIMEOUT_PROPERTY);
		if (StrUtil.isNotBlank(v)) {
			try {
				long n = Long.parseLong(v.trim());
				if (n > 0) {
					return n;
				}
			} catch (NumberFormatException ignored) {
			}
			LoggerFactory.getLogger(ConfController.class).warn("{}={} 不是正整數，改用預設 {}s", RELOAD_TIMEOUT_PROPERTY, v, DEFAULT_RELOAD_TIMEOUT_SECONDS);
		}
		return DEFAULT_RELOAD_TIMEOUT_SECONDS;
	}

	/** 重載時握著共用鎖：指令卡住要有時限，否則替換、還原與狀態端點都會跟著卡住（E-848） */
	Function<String, String> reloadExec = cmd -> {
		try {
			return NginxTestService.execWithTimeout(cmd, reloadTimeoutSeconds());
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new RuntimeException("nginx reload interrupted", e);
		}
	};

	String execReload(String cmd) {
		return reloadExec.apply(cmd);
	}

	private String checkedReloadPath(Kind kind, String key, String param) {
		if (param != null) {
			return NginxPathGuard.check(kind, param).orElse(null);
		}
		String saved = settingService.get(key);
		if (kind == Kind.DIR) {
			saved = StrUtil.nullToEmpty(saved);
		}
		// Validate before handlePath can strip forbidden characters from a stored value.
		String checked = NginxPathGuard.check(kind, saved).orElse(null);
		String normalized = ToolUtils.handlePath(checked);
		return Objects.equals(checked, normalized) ? checked : NginxPathGuard.check(kind, normalized).orElse(null);
	}

	@Mapping(value = "reload")
	public JsonResult reload(String nginxPath, String nginxExe, String nginxDir) {
		ConfWriteLock.lock();
		try {
			String path = checkedReloadPath(Kind.CONF, "nginxPath", nginxPath);
			String exe = checkedReloadPath(Kind.EXE, "nginxExe", nginxExe);
			String dir = checkedReloadPath(Kind.DIR, "nginxDir", nginxDir);
			if (path == null || exe == null || dir == null) {
				return renderError(m.get("confStr.nginxPathInvalid"));
			}
			if (nginxPath == null) {
				settingService.set("nginxPath", path);
			}
			if (nginxExe == null) {
				settingService.set("nginxExe", exe);
			}
			if (nginxDir == null) {
				settingService.set("nginxDir", dir);
			}

			String cmd = exe + " -s reload -c " + path;
			if (StrUtil.isNotEmpty(dir)) {
				cmd += " -p " + dir;
			}
			try {
				String rs = execReload(cmd);

				cmd = CmdOutputHtml.blue(cmd);
				if (!rs.contains("[error]") && !rs.contains("[emerg]")) {
					return renderSuccess(cmd + "<br>" + m.get("confStr.reloadSuccess") + "<br>" + CmdOutputHtml.lines(rs));
				} else {
					String tail = "";
					if (rs.contains("The system cannot find the file specified") || rs.contains("nginx.pid") || rs.contains("PID")) {
						tail = m.get("confStr.mayNotRun");
					}

					return renderSuccess(cmd + "<br>" + m.get("confStr.reloadFail") + "<br>" + CmdOutputHtml.lines(rs) + tail);
				}
			} catch (NginxTestService.NginxTimeoutException e) {
				// 例外訊息寫的是 nginx -t，不記進日誌，免得誤認成校驗逾時
				logger.warn("nginx reload timed out: limit={}s cmd={}", reloadTimeoutSeconds(), cmd);
				return renderError(m.get("confStr.reloadTimeout"));
			} catch (Exception e) {
				logger.error(e.getMessage(), e);
				return renderSuccess(m.get("confStr.reloadFail") + "<br>" + CmdOutputHtml.lines(e.getMessage()));
			}
		} finally {
			ConfWriteLock.unlock();
		}
	}

	@Mapping(value = "testConnectivity")
	public JsonResult testConnectivity() {
		return renderSuccess(confService.testAllDestinations());
	}

	static final Set<String> CMD_TYPES = Set.of("cmdStart", "cmdStop");

	@Mapping(value = "runCmd")
	public JsonResult runCmd(String cmd, String type) {
		boolean remember = type != null && CMD_TYPES.contains(type);
		if (StrUtil.isNotEmpty(type) && !remember) {
			return renderError(m.get("confStr.cmdTypeInvalid"));
		}
		String realCmd = cmd == null ? null : buildRealCmd(cmd);
		if (StrUtil.isEmpty(realCmd)) {
			return renderSuccess(m.get("confStr.notAvailableCmd"));
		}
		if (remember) {
			Setting hit = settingService.findSetting(type);
			if (hit == null || type.equals(hit.getKey())) {
				settingService.set(type, cmd);
			} else {
				logger.warn("cmd type row key differs, skip saving");
			}
		}
		return execRealCmd(realCmd);
	}

	Function<String, String> cmdExec = cmd -> {
		if (SystemTool.isWindows()) {
			RuntimeUtil.exec("cmd /c start " + cmd);
			return "";
		}
		return RuntimeUtil.execForStr("/bin/sh", "-c", cmd);
	};

	JsonResult execRealCmd(String cmd) {
		try {
			String rs = cmdExec.apply(cmd);

			cmd = CmdOutputHtml.blue(cmd);
			if (StrUtil.isEmpty(rs) || rs.contains("已终止进程") //
					|| rs.contains("signal process started") //
					|| rs.toLowerCase().contains("terminated process") //
					|| rs.toLowerCase().contains("starting") //
					|| rs.toLowerCase().contains("stopping")) {
				return renderSuccess(cmd + "<br>" + m.get("confStr.runSuccess") + "<br>" + CmdOutputHtml.lines(rs));
			} else {
				return renderSuccess(cmd + "<br>" + m.get("confStr.runFail") + "<br>" + CmdOutputHtml.lines(rs));
			}
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			return renderSuccess(m.get("confStr.runFail") + "<br>" + CmdOutputHtml.lines(e.getMessage()));
		}
	}

	private String buildRealCmd(String cmd) {
		switch (cmd) {
		case "net start nginx":
		case "service nginx start":
		case "systemctl start nginx":
		case "net stop nginx":
		case "service nginx stop":
		case "systemctl stop nginx":
		case "taskkill /f /im nginx.exe":
		case "pkill nginx":
			return cmd;
		}

		String exe = NginxPathGuard.check(Kind.EXE, settingService.get("nginxExe")).orElse(null);
		String dir = NginxPathGuard.check(Kind.DIR, StrUtil.nullToEmpty(settingService.get("nginxDir"))).orElse(null);
		if (exe == null || dir == null) {
			return null;
		}
		String prefix = dir.isEmpty() ? "" : " -p " + dir;
		String requested = cmd.trim().replace('\\', '/');
		String stop = exe + " -s stop" + prefix;
		if ("stopNormal".equals(cmd) || stop.equalsIgnoreCase(requested)) {
			return stop;
		}
		String path = NginxPathGuard.check(Kind.CONF, settingService.get("nginxPath")).orElse(null);
		if (path == null) {
			return null;
		}
		String start = exe + " -c " + path + prefix;
		return "startNormal".equals(cmd) || start.equalsIgnoreCase(requested) ? start : null;
	}

//	// 仅执行nginx相关的命令，而不是其他的恶意命令
//	private boolean isAvailableCmd(String cmd) {
//		// 过滤数据库中的路径
//		String nginxPath = ToolUtils.handleConf(settingService.get("nginxPath"));
//		settingService.set("nginxPath", nginxPath);
//		String nginxExe = ToolUtils.handleConf(settingService.get("nginxExe"));
//		settingService.set("nginxExe", nginxExe);
//		String nginxDir = ToolUtils.handleConf(settingService.get("nginxDir"));
//		settingService.set("nginxDir", nginxDir);
//
//		// 检查命令格式
//		switch (cmd) {
//		case "net start nginx":
//		case "service nginx start":
//		case "systemctl start nginx":
//		case "net stop nginx":
//		case "service nginx stop":
//		case "systemctl stop nginx":
//		case "taskkill /f /im nginx.exe":
//		case "pkill nginx":
//			return true;
//		default:
//			break;
//		}
//
//		String dir = "";
//		if (StrUtil.isNotEmpty(settingService.get("nginxDir"))) {
//			dir = " -p " + settingService.get("nginxDir");
//		}
//
//		if (cmd.equals(settingService.get("nginxExe") + " -s stop" + dir)) {
//			return true;
//		}
//
//		if (cmd.equals(settingService.get("nginxExe") + " -c " + settingService.get("nginxPath") + dir)) {
//			return true;
//		}
//
//		return false;
//	}

	@Mapping(value = "getLastCmd")
	public JsonResult getLastCmd(String type) {
		Setting hit = type != null && CMD_TYPES.contains(type) ? settingService.findSetting(type) : null;
		return renderSuccess(hit != null && type.equals(hit.getKey()) ? hit.getValue() : null);
	}

	@Mapping(value = "loadConf")
	public JsonResult loadConf() {
		String decompose = settingService.get("decompose");

		ConfExt confExt = confService.buildConf(StrUtil.isNotEmpty(decompose) && decompose.equals("true"), false);
		return renderSuccess(confExt);
	}

	@Mapping(value = "loadOrg")
	public JsonResult loadOrg(String nginxPath) {
		if (StrUtil.isEmpty(nginxPath)) {
			return renderError(m.get("confStr.notExist"));
		}
		String saved = settingService.get("nginxPath");
		if (!Objects.equals(ToolUtils.handlePath(nginxPath), ToolUtils.handlePath(saved))) {
			return renderError(m.get("confStr.nginxPathInvalid"));
		}
		nginxPath = saved.replace('\\', '/');
		String decompose = settingService.get("decompose");
		ConfExt confExt = confService.buildConf(StrUtil.isNotEmpty(decompose) && decompose.equals("true"), false);

		if (StrUtil.isNotEmpty(nginxPath) && FileUtil.exist(nginxPath) && FileUtil.isFile(nginxPath)) {
			if (NginxPathGuard.check(Kind.CONF, nginxPath).isEmpty()) {
				return renderError(m.get("confStr.nginxPathInvalid"));
			}
			String orgStr = FileUtil.readString(nginxPath, StandardCharsets.UTF_8);
			confExt.setConf(orgStr);

			for (ConfFile confFile : confExt.getFileList()) {
				confFile.setConf("");

				String filePath = new File(nginxPath).getParent() + "/conf.d/" + confFile.getName();
				if (FileUtil.exist(filePath)) {
					confFile.setConf(FileUtil.readString(filePath, StandardCharsets.UTF_8));
				}
			}

			return renderSuccess(confExt);
		} else {
			if (FileUtil.isDirectory(nginxPath)) {
				return renderError(m.get("confStr.error2"));
			}

			return renderError(m.get("confStr.notExist"));
		}

	}

	@Mapping(value = "decompose")
	public JsonResult decompose(String decompose) {
		settingService.set("decompose", decompose);
		return renderSuccess();
	}

	@Mapping(value = "update")
	public JsonResult update() {
		return renderError(m.get("confStr.updateDisabled"));
	}

}
