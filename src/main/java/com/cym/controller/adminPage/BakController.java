package com.cym.controller.adminPage;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;

import com.cym.model.Admin;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.service.BakService;
import com.cym.service.OperateLogService;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Page;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.NginxPathGuard;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.util.StrUtil;

@Controller
@Mapping("/adminPage/bak")
public class BakController extends BaseController {
	@Inject
	SettingService settingService;
	@Inject
	BakService bakService;
	@Inject
	OperateLogService operateLogService;

	@Mapping("pageData")
	public JsonResult pageData(Page page) {
		setPage(page);
		Page<Bak> result = bakService.getList(page);
		// 備份內容只由 content 端點提供。
		List<Map<String, Object>> records = new ArrayList<>();
		for (Bak bak : (List<Bak>) result.getRecords()) {
			Map<String, Object> record = new LinkedHashMap<>();
			record.put("id", bak.getId());
			record.put("time", bak.getTime());
			records.add(record);
		}
		Map<String, Object> data = new LinkedHashMap<>();
		data.put("records", records);
		data.put("count", result.getCount());
		data.put("curr", result.getCurr());
		data.put("limit", result.getLimit());
		return renderSuccess(data);
	}

	@Mapping("")
	public ModelAndView index( ModelAndView modelAndView, Page page) {
		setPage(page);
		page = bakService.getList(page);

		modelAndView.put("page", page);
		modelAndView.view("/adminPage/bak/index.html");
		return modelAndView;
	}

	@Mapping("getCompare")
	public JsonResult getCompare(String id) {
		Bak bak = sqlHelper.findById(id, Bak.class);

		Bak pre = bakService.getPre(id);
		if (pre == null) {
			return renderError("没有更早的备份文件");
		}

		Map map = new HashMap<>();
		map.put("bak", bak);
		map.put("pre", pre);

		return renderSuccess(map);
	}

	@Mapping("content")
	public JsonResult content(String id) {
		Bak bak = sqlHelper.findById(id, Bak.class);
		return renderSuccess(bak);
	}

	@Mapping("replace")
	public JsonResult replace(String id) {
		Bak bak = sqlHelper.findById(id, Bak.class);

		String nginxPath = settingService.get("nginxPath");

		if (StrUtil.isNotEmpty(nginxPath)) {
			nginxPath = NginxPathGuard.check(NginxPathGuard.Kind.CONF, nginxPath).orElse(null);
			if (nginxPath == null || FileUtil.isDirectory(nginxPath)) {
				return renderError(m.get("confStr.nginxPathInvalid"));
			}
			File pathFile = new File(nginxPath).getAbsoluteFile();
			List<BakSub> subList = bakService.getSubList(bak.getId());
			for (BakSub sub : subList) {
				if (!NginxPathGuard.isConfdChild(pathFile.getParent(), sub.getName())) {
					return renderError(m.get("confStr.subNameInvalid"));
				}
			}
			File confd = new File(pathFile.getParentFile(), "conf.d");
			if (!confdBackupable(confd)) {
				return renderError(m.get("bakStr.restoreConfdUnsupported"));
			}

			String before;
			try {
				before = Files.readString(pathFile.toPath());
				List<String[]> subs = new ArrayList<>();
				if (!Files.notExists(confd.toPath(), LinkOption.NOFOLLOW_LINKS)) {
					File[] files = confd.listFiles();
					if (files == null) {
						return renderError(m.get("commonStr.errorInfo"));
					}
					Arrays.sort(files, Comparator.comparing(File::getName));
					for (File file : files) {
						subs.add(new String[]{file.getName(), Files.readString(file.toPath())});
					}
				}
				bakService.saveSnapshot(before, subs);
				// 寫檔失敗時保留剛才的現況備份，供管理員復原。
				writeRestore(pathFile, bak, subList);
			} catch (IOException | RuntimeException ex) {
				return renderError(m.get("commonStr.errorInfo"));
			}
			if (operateLogService != null) {
				String adminName = restoreAdminName();
				if (StrUtil.isNotBlank(adminName)) {
					operateLogService.addLog(before, bak.getContent(), adminName);
				}
			}
			return renderSuccess();
		} else {
			return renderError(m.get("bakStr.pathNotice"));
		}
	}

	static boolean confdBackupable(File confd) {
		if (Files.notExists(confd.toPath(), LinkOption.NOFOLLOW_LINKS)) {
			return true;
		}
		if (Files.isSymbolicLink(confd.toPath()) || !Files.isDirectory(confd.toPath(), LinkOption.NOFOLLOW_LINKS)) {
			return false;
		}
		File[] files = confd.listFiles();
		if (files == null) {
			return false;
		}
		for (File file : files) {
			if (!Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)
					|| !NginxPathGuard.isConfdChild(confd.getParent(), file.getName())) {
				return false;
			}
		}
		return true;
	}

	void writeRestore(File pathFile, Bak bak, List<BakSub> subList) {
		FileUtil.writeString(bak.getContent(), pathFile, StandardCharsets.UTF_8);
		File confd = new File(pathFile.getParentFile(), "conf.d");
		FileUtil.del(confd);
		FileUtil.mkdir(confd);
		for (BakSub sub : subList) {
			FileUtil.writeString(sub.getContent(), new File(confd, sub.getName()), StandardCharsets.UTF_8);
		}
	}

	private String restoreAdminName() {
		Context ctx = Context.current();
		if (ctx == null) {
			return null;
		}
		if (ctx.session("admin") instanceof Admin admin && StrUtil.isNotBlank(admin.getName())) {
			return admin.getName();
		}
		return ctx.param("adminName");
	}

	@Mapping("del")
	public JsonResult del(String id) {
		bakService.del(id);
		return renderSuccess();
	}

	@Mapping("delAll")
	public JsonResult delAll() {
		bakService.delAll();

		return renderSuccess();
	}

}
