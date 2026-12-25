package com.cym.controller.adminPage;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Date;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.DownloadedFile;
import org.noear.solon.core.handle.ModelAndView;
import org.noear.solon.core.handle.UploadedFile;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.AsycPack;
import com.cym.model.Admin;
import com.cym.service.AsycPackWriteException;
import com.cym.service.CertService;
import com.cym.service.ConfService;
import com.cym.service.RemoteService;
import com.cym.utils.BaseController;
import com.cym.utils.ImportFileGuard;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageArgs;
import com.cym.utils.ServerPackValidator;
import com.cym.utils.UpstreamPackValidator;
import com.cym.utils.UpstreamPackValidator.Rejection;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;

import cn.hutool.core.date.DateUtil;
import cn.hutool.core.io.FileUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

@Controller
@Mapping("/adminPage/export")
public class ExportController extends BaseController {
	private static final String LEGACY_SUCCESS = "<script>window.parent.finisheUpload();</script> ";

	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	ConfService confService;
	@Inject
	CertService certService;

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, String legacy) {
		modelAndView.view("1".equals(legacy) ? "/adminPage/export/index.html" : "/adminPage/export/spa.html");
		return modelAndView;
	}

	/** 匯出／匯入只給超管（type=0）；與 E-594 共用同一個判斷 */
	static boolean isSuperAdmin(Admin admin) {
		return RemoteService.isSuperAdmin(admin);
	}

	@Mapping("pageData")
	public JsonResult pageData() {
		return renderSuccess(Map.of("superAdmin", isSuperAdmin(getAdmin())));
	}

	@Mapping("dataExport")
	public Object dataExport(Context context) {
		if (!isSuperAdmin(getAdmin())) {
			return renderError(m.get("exportStr.noPermission"));
		}
		AsycPack asycPack = confService.getAsycPack(new String[] { "all" });
		
		String json = JSONUtil.toJsonPrettyStr(asycPack);

		String date = DateUtil.format(new Date(), "yyyy-MM-dd_HH-mm-ss");
		DownloadedFile downloadedFile = new DownloadedFile("application/octet-stream", new ByteArrayInputStream(json.getBytes(StandardCharsets.UTF_8)), date + ".json");
		return downloadedFile;
	}
	
	@Mapping("dataImport")
	public Object dataImport(UploadedFile file, String format, Context context) throws IOException {
		if (!isSuperAdmin(getAdmin())) {
			return renderError(m.get("exportStr.noPermission"));
		}
		boolean jsonResponse = "json".equals(format);
		if (!jsonResponse) {
			context.contentType("text/html;charset=utf-8");
		}
		if (file == null && jsonResponse) {
			return renderError(m.get("exportStr.selectFile"));
		}
		if (file != null) {
			File tempDir = FileUtil.mkdir(new File(homeConfig.home, "temp"));
			File tempFile = File.createTempFile("import-", ".json", tempDir);
			try {
				file.transferTo(tempFile);
				String json = FileUtil.readString(tempFile, StandardCharsets.UTF_8);
				return importContent(json, jsonResponse);
			} finally {
				FileUtil.del(tempFile);
			}
		}
		return LEGACY_SUCCESS;
	}

	Object importContent(String json, boolean jsonResponse) {
		AsycPack pack;
		try {
			JSONObject raw = jsonResponse ? parseImport(json) : JSONUtil.parseObj(json);
			Rejection invalid = UpstreamPackValidator.checkRaw(raw);
			if (invalid != null) {
				return importError(jsonResponse, UpstreamPackValidator.message(m, invalid));
			}
			invalid = ServerPackValidator.checkRaw(raw);
			if (invalid != null) {
				return importError(jsonResponse, ServerPackValidator.message(m, invalid));
			}
			pack = JSONUtil.toBean(raw, AsycPack.class);
		} catch (RuntimeException e) {
			if (!jsonResponse) {
				throw e;
			}
			return renderError(m.get("commonStr.errorInfo"));
		}
		Rejection invalid = UpstreamPackValidator.checkBeans(pack);
		if (invalid != null) {
			return importError(jsonResponse, UpstreamPackValidator.message(m, invalid));
		}
		Rejection file = ImportFileGuard.check(homeConfig.home, pack);
		if (file != null) {
			return importError(jsonResponse, ImportFileGuard.message(m, file));
		}
		invalid = ServerPackValidator.checkBeans(homeConfig.home, pack);
		if (invalid != null) {
			return importError(jsonResponse, ServerPackValidator.message(m, invalid));
		}
		try {
			confService.setAsycPack(pack);
		} catch (AsycPackWriteException e) {
			return importError(jsonResponse, MessageArgs.fillArgs(m.get("exportStr.packWriteFail"), e.getSegment()));
		}
		return jsonResponse ? renderSuccess() : LEGACY_SUCCESS;
	}

	private Object importError(boolean jsonResponse, String message) {
		if (jsonResponse) {
			return renderError(message);
		}
		String argument = JSONUtil.quote(message).replace("<", "\\u003c");
		return "<script>window.parent.finisheUpload(" + argument + ");</script>";
	}

	static JSONObject parseImport(String json) {
		if (json == null || json.isBlank()) {
			throw new IllegalArgumentException();
		}
		String content = json.startsWith("\uFEFF") ? json.substring(1) : json;
		// Hutool 容許非標準 JSON，先確認整份檔案只有一個合法物件，再沿用舊頁的欄位轉換。
		try (JsonParser parser = new JsonFactory().createParser(content)) {
			if (parser.nextToken() != JsonToken.START_OBJECT || parser.skipChildren().nextToken() != null) {
				throw new IllegalArgumentException();
			}
			return JSONUtil.parseObj(content);
		} catch (IOException | RuntimeException e) {
			throw new IllegalArgumentException(e);
		}
	}

	@Mapping("logExport")
	public DownloadedFile logExport(Context context) throws IOException {
		File file = new File(homeConfig.home + "log/nginxWebUI.log");
		if (file.exists()) {
			DownloadedFile downloadedFile = new DownloadedFile("application/octet-stream", Files.newInputStream(file.toPath()), file.getName());
			return downloadedFile;
		}

		return null;
	}

}
