package com.cym.controller.adminPage;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.annotation.Post;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;
import org.noear.solon.core.handle.UploadedFile;

import com.cym.config.AdminCsrfGuard;
import com.cym.config.HomeConfig;
import cn.hutool.core.io.FileUtil;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.Tree;
import com.cym.model.Admin;
import com.cym.model.Group;
import com.cym.service.AdminService;
import com.cym.service.CreditService;
import com.cym.service.GroupService;
import com.cym.service.ai.AiException;
import com.cym.service.ai.AiMessages;
import com.cym.service.ai.AiSettingService;
import com.cym.service.ai.OpenAiCompatClient;
import com.cym.service.ai.OpenAiCompatClient.ChatMessage;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Page;
import com.cym.utils.AuthUtils;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.SendMailUtils;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.MultiFormatWriter;
import com.google.zxing.WriterException;
import com.google.zxing.client.j2se.MatrixToImageWriter;
import com.google.zxing.common.BitMatrix;

import cn.hutool.core.util.StrUtil;

@Controller
@Mapping("/adminPage/admin")
public class AdminController extends BaseController {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	AdminService adminService;
	@Inject
	CreditService creditService;
	@Inject
	SettingService settingService;
	@Inject
	SendMailUtils sendCloudUtils;
	@Inject
	AuthUtils authUtils;
	@Inject
	GroupService groupService;
	@Inject
	RemoteController remoteController;
	@Inject
	HomeConfig homeConfig;
	@Inject
	AiSettingService aiSettingService;
	@Inject
	OpenAiCompatClient aiClient;
	@Inject("${solon.app.name}")
	String projectName;

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, Page page, String legacy) {
		// laypage 表單 POST 不含 legacy=1，但有 base.js 加入的 _csrf，可與遠端轉發的 GET 區分。
		Context ctx = Context.current();
		boolean legacyPaging = legacy == null && ctx != null && "POST".equals(ctx.method())
				&& ctx.param("curr") != null && ctx.param("limit") != null && ctx.param(AdminCsrfGuard.PARAM) != null;
		if (!"1".equals(legacy) && !legacyPaging) {
			modelAndView.view("/adminPage/admin/spa.html");
			return modelAndView;
		}
		setPage(page);
		page = adminService.search(page);
		Map<String, Boolean> keySetById = new HashMap<>();
		List<Admin> admins = page.getRecords();
		for (Admin admin : admins) {
			keySetById.put(admin.getId(), keySet(admin));
		}
		modelAndView.put("keySetById", keySetById);
		modelAndView.put("page", page);
		modelAndView.view("/adminPage/admin/index.html");
		return modelAndView;
	}

	@Mapping("pageData")
	public JsonResult pageData(Page page) {
		setPage(page);
		page = adminService.search(page);
		Map<String, Object> data = new HashMap<>();
		data.put("records", toRows(page.getRecords()));
		data.put("count", page.getCount());
		data.put("curr", page.getCurr());
		data.put("limit", page.getLimit());
		data.put("brandLogoSet", StrUtil.isNotBlank(settingService.get("brandLogoExt")));
		data.put("projectName", projectName);
		return renderSuccess(data);
	}

	static boolean keySet(Admin admin) {
		return Boolean.TRUE.equals(admin.getAuth()) && StrUtil.isNotBlank(admin.getKey());
	}

	private static Map<String, Object> adminFields(Admin admin) {
		Map<String, Object> fields = new HashMap<>();
		fields.put("id", admin.getId());
		fields.put("name", admin.getName());
		fields.put("auth", admin.getAuth());
		fields.put("api", admin.getApi());
		fields.put("type", admin.getType());
		return fields;
	}

	static List<Map<String, Object>> toRows(List<Admin> admins) {
		List<Map<String, Object>> rows = new ArrayList<>();
		for (Admin admin : admins) {
			Map<String, Object> row = adminFields(admin);
			row.put("keySet", keySet(admin));
			rows.add(row);
		}
		return rows;
	}

	@Mapping("addOver")
	public JsonResult addOver(String id, String name, Boolean api, Integer type, String[] parentId) {
		// 只在新增或改名時檢查，規則上線前就有的名稱照樣能存；編輯沒送 name 時不會改到名稱
		Admin adminOrg = StrUtil.isEmpty(id) ? null : sqlHelper.findById(id, Admin.class);
		if (adminOrg == null || (name != null && !name.equals(adminOrg.getName()))) {
			name = AdminService.normalizeAdminName(name);
			if (name == null) {
				return renderError(m.get("adminStr.nameInvalid"));
			}
		}

		if (StrUtil.isEmpty(id)) {
			Long count = adminService.getCountByName(name);
			if (count > 0) {
				return renderError(m.get("adminStr.nameRepetition"));
			}
		} else {
			Long count = adminService.getCountByNameWithOutId(name, id);
			if (count > 0) {
				return renderError(m.get("adminStr.nameRepetition"));
			}
		}

		Admin admin = new Admin();
		admin.setId(id);
		admin.setName(name);
		admin.setApi(api);
		admin.setType(type);

		synchronized (adminService) {
			adminService.addOver(admin, parentId);
		}

		return renderSuccess();
	}

	@Mapping("changePassOver")
	public JsonResult changePassOver(String id, String pass, Boolean auth) {
		Admin admin = new Admin();
		admin.setId(id);
		admin.setPass(pass);
		admin.setAuth(auth);

		adminService.changePassOver(admin);

		return renderSuccess();
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		Admin admin = sqlHelper.findById(id, Admin.class);
		return renderSuccess(Map.of("admin", adminFields(admin), "groupIds", adminService.getGroupIds(admin.getId())));
	}

	@Mapping("del")
	public JsonResult del(String id) {
		List<String> ids = AdminService.normalizeDeleteIds(List.of(StrUtil.nullToEmpty(id).split(",")));
		// 避免同一實例內的刪除或角色異動發生在最後一個超管的檢查與刪除之間。
		synchronized (adminService) {
			String reason = adminService.deleteBlockReason(ids, getAdmin().getId());
			if (reason != null) {
				return renderError(m.get(reason));
			}
			sqlHelper.deleteByIds(ids, Admin.class);
			creditService.revokeByAdmin(ids);
		}
		return renderSuccess();
	}

	@Mapping("getMailSetting")
	public JsonResult getMailSetting() {
		// E-561：密碼不回傳，只告知是否已設定
		Map<String, Object> map = new HashMap<>();

		map.put("mail_host", settingService.get("mail_host"));
		map.put("mail_port", settingService.get("mail_port"));
		map.put("mail_from", settingService.get("mail_from"));
		map.put("mail_user", settingService.get("mail_user"));
		map.put("mail_passSet", StrUtil.isNotBlank(settingService.get("mail_pass")));
		map.put("mail_ssl", settingService.get("mail_ssl"));
		map.put("mail_interval", settingService.get("mail_interval"));

		return renderSuccess(map);
	}

	@Mapping("updateMailSetting")
	public JsonResult updateMailSetting(String mailType, String mail_user, String mail_host, String mail_port, String mail_from, String mail_pass, String mail_ssl, String mail_interval) {
		settingService.set("mail_host", mail_host);
		settingService.set("mail_port", mail_port);
		settingService.set("mail_user", mail_user);
		settingService.set("mail_from", mail_from);
		// 密碼留空（或只有空白）表示保留原值
		if (StrUtil.isNotBlank(mail_pass)) {
			settingService.set("mail_pass", mail_pass);
		}
		settingService.set("mail_ssl", mail_ssl);
		settingService.set("mail_interval", mail_interval);

		return renderSuccess();
	}

	/** AI 設定（E-383）：金鑰只回 hasApiKey，不沿用 getMailSetting 回傳明文的寫法 */
	@Mapping("getAiSetting")
	public JsonResult getAiSetting() {
		return renderSuccess(aiSettingService.publicView());
	}

	@Mapping("updateAiSetting")
	public JsonResult updateAiSetting(String baseUrl, String model, String apiKey, String timeoutSeconds, Boolean clearApiKey) {
		String error = aiSettingService.save(baseUrl, model, apiKey, timeoutSeconds, Boolean.TRUE.equals(clearApiKey));
		return error == null ? renderSuccess() : renderError(m.get(error));
	}

	/** 以已儲存的設定送一句測試訊息 */
	@Mapping("testAi")
	public JsonResult testAi() {
		try {
			String reply = aiClient.chat(aiSettingService.load(), List.of(new ChatMessage("user", "Reply with the single word OK.")), 16);
			return renderSuccess(StrUtil.maxLength(reply.trim(), 200));
		} catch (AiException e) {
			return renderError(AiMessages.of(m, e));
		}
	}

	@Mapping("testMail")
	public JsonResult testMail(String mail) {
		if (StrUtil.isEmpty(mail)) {
			return renderError(m.get("adminStr.emailEmpty"));
		}
		try {
			sendCloudUtils.sendMailSmtp(mail, m.get("adminStr.emailTest"), m.get("adminStr.emailTest"));
			return renderSuccess();
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			return renderError(m.get("commonStr.error") + ": " + e.getMessage());
		}
	}

	private Admin totpAccount(String id) {
		Admin admin = StrUtil.isBlank(id) ? null : sqlHelper.findById(id, Admin.class);
		return admin != null && keySet(admin) ? admin : null;
	}

	@Post
	@Mapping("totpSecret")
	public JsonResult totpSecret(String id) {
		Context.current().headerSet("Cache-Control", "no-store");
		Admin admin = totpAccount(id);
		if (admin == null) {
			return renderError(m.get("adminStr.totpNotEnabled"));
		}
		String key = admin.getKey();
		try {
			BitMatrix matrix = encodeQr(otpauthUri(admin.getName(), key), 300, 300);
			ByteArrayOutputStream png = new ByteArrayOutputStream();
			MatrixToImageWriter.writeToStream(matrix, "png", png);
			String qr = "data:image/png;base64," + Base64.getEncoder().encodeToString(png.toByteArray());
			return renderSuccess(Map.of("key", key, "qr", qr));
		} catch (WriterException | IOException | IllegalArgumentException e) {
			logger.error("TOTP QR encode failed");
			return renderError(m.get("commonStr.errorInfo"));
		}
	}

	static String otpauthUri(String name, String key) {
		return "otpauth://totp/" + encodeComponent(StrUtil.nullToEmpty(name))
				+ "?secret=" + encodeComponent(key) + "&issuer=nginxWebUI";
	}

	private static String encodeComponent(String value) {
		// Convert form encoding to RFC 3986 unreserved characters.
		return URLEncoder.encode(value, StandardCharsets.UTF_8)
				.replace("+", "%20").replace("*", "%2A").replace("%7E", "~");
	}

	@Mapping("testAuth")
	public JsonResult testAuth(String id, String code) {
		if (code == null || !code.matches("[0-9]{6}")) {
			return renderSuccess(false);
		}
		Admin admin = totpAccount(id);
		return renderSuccess(admin != null && authUtils.testKey(admin.getKey(), code));
	}

	private BitMatrix encodeQr(String content, int w, int h) throws WriterException {
		return new MultiFormatWriter().encode(content, BarcodeFormat.QR_CODE, w, h,
				Map.of(EncodeHintType.CHARACTER_SET, "utf-8", EncodeHintType.MARGIN, 0));
	}

	@Mapping(value = "qr")
	public void getqcode(String url, Integer w, Integer h) throws IOException {
		if (StrUtil.isBlank(url)) {
			return;
		}
		if (StrUtil.startWithIgnoreCase(StrUtil.trim(url), "otpauth:")) {
			Context.current().status(400);
			return;
		}
		try {
			BitMatrix matrix = encodeQr(url, w == null ? 300 : w, h == null ? 300 : h);
			MatrixToImageWriter.writeToStream(matrix, "png", Context.current().outputStream());
		} catch (WriterException | IllegalArgumentException e) {
			logger.error("TOTP QR encode failed");
		}
	}

	@Mapping("getGroupTree")
	public JsonResult getGroupTree() {

		List<Group> groups = groupService.getListByParent(null);
		List<Tree> treeList = new ArrayList<>();
		remoteController.fillTree(groups, treeList);

		return renderSuccess(treeList);
	}

	// ───────────── 品牌 Logo 上傳 ─────────────
	// 上傳 logo（png/jpg/jpeg/svg、上限 200 KB），存到 homeConfig.home + "brand-logo.<ext>"
	// 副檔名記在 setting key="brandLogoExt"，AppFilter 讀取注入 ${brandLogoUrl} 給 header.html
	@Mapping("uploadLogo")
	public JsonResult uploadLogo(UploadedFile file) {
		if (file == null) {
			return renderError(m.get("adminStr.brandLogoSelectFirst"));
		}
		try {
			String name = file.getName();
			String ext = name.contains(".") ? name.substring(name.lastIndexOf('.') + 1).toLowerCase() : "";
			if (!"png".equals(ext) && !"jpg".equals(ext) && !"jpeg".equals(ext) && !"svg".equals(ext)) {
				return renderError(m.get("adminStr.brandLogoBadType"));
			}
			if (file.getContentSize() > 200 * 1024) {
				return renderError(m.get("adminStr.brandLogoTooLarge"));
			}

			// 先把所有副檔名舊檔清掉，避免殘留
			deleteAllLogoFiles();

			File dest = new File(homeConfig.home + "brand-logo." + ext);
			file.transferTo(dest);
			settingService.set("brandLogoExt", ext);
			return renderSuccess();
		} catch (Exception e) {
			logger.error("uploadLogo failed", e);
			return renderError(e.getMessage());
		}
	}

	// 服務 logo 圖檔（binary 直接 stream 出去）
	@Mapping("logo")
	public void logo(Context context) throws IOException {
		String ext = settingService.get("brandLogoExt");
		if (StrUtil.isBlank(ext)) {
			context.status(404);
			return;
		}
		File f = new File(homeConfig.home + "brand-logo." + ext);
		if (!f.exists()) {
			context.status(404);
			return;
		}
		String mime = "svg".equals(ext) ? "image/svg+xml" : "image/" + ("jpg".equals(ext) ? "jpeg" : ext);
		context.contentType(mime);
		context.output(Files.readAllBytes(f.toPath()));
	}

	// 恢復預設（刪 logo 檔 + 清 setting）
	@Mapping("resetLogo")
	public JsonResult resetLogo() {
		deleteAllLogoFiles();
		settingService.set("brandLogoExt", "");
		return renderSuccess();
	}

	private void deleteAllLogoFiles() {
		for (String ext : new String[] { "png", "jpg", "jpeg", "svg" }) {
			File f = new File(homeConfig.home + "brand-logo." + ext);
			if (f.exists()) {
				FileUtil.del(f);
			}
		}
	}
}
