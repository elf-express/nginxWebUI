package com.cym.controller.adminPage;

import java.io.File;
import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.annotation.Post;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.DownloadedFile;
import org.noear.solon.core.handle.ModelAndView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.AdminCsrfGuard;
import com.cym.config.AppFilter;
import com.cym.ext.LogEntry;
import com.cym.ext.LogTailData;
import com.cym.model.Log;
import com.cym.service.LogDiscoveryService;
import com.cym.service.LogService;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Page;
import com.cym.utils.BLogFileTailer;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.SystemTool;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.StrUtil;

@Controller
@Mapping("/adminPage/log")
public class LogController extends BaseController {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	SettingService settingService;
	@Inject
	LogService logService;
	@Inject
	LogDiscoveryService logDiscoveryService;
	@Inject
	AppFilter appFilter;
	@Inject
	BLogFileTailer bLogFileTailer;

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, Page page, String legacy) {
		// laypage 表單 POST 不含 legacy=1，但有 base.js 加入的 _csrf，可與遠端轉發的 GET 區分。
		Context ctx = Context.current();
		boolean legacyPaging = legacy == null && ctx != null && "POST".equals(ctx.method())
				&& ctx.param("curr") != null && ctx.param("limit") != null && ctx.param(AdminCsrfGuard.PARAM) != null;
		if (!"1".equals(legacy) && !legacyPaging) {
			modelAndView.view("/adminPage/log/spa.html");
			return modelAndView;
		}
		setPage(page);
		page = logService.search(page);
		modelAndView.put("page", page);

		modelAndView.put("isLinux", SystemTool.isLinux());
		modelAndView.view("/adminPage/log/index.html");
		return modelAndView;
	}

	@Mapping("pageData")
	public JsonResult pageData(Page page) {
		setPage(page);
		return renderSuccess(logService.search(page));
	}

	@Mapping("list")
	public JsonResult list() {
		return renderSuccess(Map.of("logs", entries()));
	}

	/** 自動日誌在前、手動在後；正規化後相同的路徑只留第一筆，手動的 path 照資料庫原樣 */
	List<LogEntry> entries() {
		List<LogEntry> entries = new ArrayList<>(logDiscoveryService.discover());
		Set<String> seen = new HashSet<>();
		entries.forEach(entry -> seen.add(entry.getPath()));
		for (Log log : logService.listAll()) {
			String key = comparablePath(log.getPath());
			if (key == null || seen.add(key)) {
				// null 會讓序列化少掉 path 這個鍵
				entries.add(manualEntry(log.getId(), StrUtil.nullToEmpty(log.getPath())));
			}
		}
		return entries;
	}

	/** 比對用的正規化路徑；空白或不合法時回 null，不參與去重 */
	private static String comparablePath(String path) {
		if (StrUtil.isBlank(path)) {
			return null;
		}
		try {
			return LogDiscoveryService.normalize(path);
		} catch (InvalidPathException e) {
			return null;
		}
	}

	private static LogEntry manualEntry(String id, String path) {
		return new LogEntry(id, path, "manual", manualRole(path));
	}

	/**
	 * 查看與下載共用的查找，找不到回 null；id 不會被當成路徑。
	 * auto- 開頭只查當下的自動清單（每次重新讀設定檔），其他只查資料表。
	 */
	private LogEntry findEntry(String id) {
		if (StrUtil.isBlank(id)) {
			return null;
		}
		if (id.startsWith("auto-")) {
			return logDiscoveryService.discover().stream().filter(entry -> id.equals(entry.getId())).findFirst().orElse(null);
		}
		Log log = sqlHelper.findById(id, Log.class);
		return log == null ? null : manualEntry(log.getId(), log.getPath());
	}

	/** 手動日誌的種類只看檔名，不看目錄 */
	private static String manualRole(String path) {
		String name = new File(StrUtil.nullToEmpty(path)).getName();
		return StrUtil.containsIgnoreCase(name, "error") ? "error" : "access";
	}

	@Mapping("addOver")
	public JsonResult addOver(Log log) {
		if (logService.hasDir(log.getPath(), log.getId())) {
			return renderError(m.get("logStr.sameDir"));
		}

		if (FileUtil.isDirectory(log.getPath())) {
			return renderError(m.get("logStr.notFile"));
		}

		sqlHelper.insertOrUpdate(log);
		return renderSuccess();
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		return renderSuccess(sqlHelper.findById(id, Log.class));
	}

	@Mapping("del")
	public JsonResult del(String id) {
		String[] ids = id.split(",");
		sqlHelper.deleteByIds(ids, Log.class);
		return renderSuccess();
	}

	@Mapping("tail")
	public ModelAndView tail(ModelAndView modelAndView, String id, String protocol, String legacy) {
		modelAndView.put("id", id);
		modelAndView.view("1".equals(legacy) ? "/adminPage/log/tail.html" : "/adminPage/log/tailSpa.html");
		return modelAndView;
	}

	@Mapping("down")
	public DownloadedFile down(String id) throws IOException {
		LogEntry log = findEntry(id);
		if (log == null) {
			Context context = Context.current();
			if (context != null) context.status(404);
			return null;
		}
		File file = new File(log.getPath());
		// Solon 預設把檔名的空白編成 +。自訂 UTF-8 檔名，留空框架的名稱以保留此標頭與串流。
		String name = URLEncoder.encode(file.getName(), StandardCharsets.UTF_8).replace("+", "%20").replace("*", "%2A");
		Context.current().headerSet("Content-Disposition", "attachment; filename*=UTF-8''" + name);
		return new DownloadedFile(file, "");
	}

	@Mapping("tailCmd")
	public JsonResult tailCmd(String id, String guid) {
		Log log = sqlHelper.findById(id, Log.class);
		if (!FileUtil.exist(log.getPath())) {
			bLogFileTailer.invalidate(guid, log.getPath());
			return renderSuccess("");
		}

		String rs = bLogFileTailer.run(guid, log.getPath());
		return renderSuccess(rs);
	}

	@Post
	@Mapping("tailData")
	public JsonResult tailData(String id, String guid) {
		if (StrUtil.isBlank(id)) {
			return renderError(m.get("logStr.invalidId"));
		}
		if (StrUtil.isBlank(guid)) {
			return renderError(m.get("logStr.invalidGuid"));
		}
		LogEntry log = findEntry(id);
		if (log == null) {
			return renderError(m.get("logStr.invalidId"));
		}
		String path = log.getPath();
		String role = log.getRole();
		try {
			if (StrUtil.isBlank(path)) {
				return renderSuccess(new LogTailData("unreadable", path, List.of(), role));
			}
			Path file = Path.of(path);
			if (Files.notExists(file)) {
				bLogFileTailer.invalidate(guid, path);
				return renderSuccess(new LogTailData("missing", path, List.of(), role));
			}
			if (!Files.isRegularFile(file) || !Files.isReadable(file)) {
				bLogFileTailer.invalidate(guid, path);
				return renderSuccess(new LogTailData("unreadable", path, List.of(), role));
			}
		} catch (RuntimeException e) {
			return renderSuccess(new LogTailData("unreadable", path, List.of(), role));
		}
		try {
			return renderSuccess(new LogTailData("ready", path, bLogFileTailer.readLines(guid, path), role));
		} catch (IllegalArgumentException e) {
			return renderError(m.get("logStr.invalidGuid"));
		} catch (RuntimeException e) {
			// The reader closes failed sessions before reporting an error; the next poll can rebuild it.
			return renderSuccess(new LogTailData("unreadable", path, List.of(), role));
		}
	}

}
