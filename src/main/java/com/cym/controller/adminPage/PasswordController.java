package com.cym.controller.adminPage;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.ModelAndView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.model.Password;
import com.cym.service.PasswordService;
import com.cym.sqlhelper.bean.Page;
import com.cym.utils.BaseController;
import com.cym.utils.Crypt;
import com.cym.utils.ImportFileGuard;
import com.cym.utils.JsonResult;
import com.cym.utils.SystemTool;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.io.IORuntimeException;
import cn.hutool.core.util.StrUtil;

@Mapping("/adminPage/password")
@Controller
public class PasswordController extends BaseController {
	Logger logger = LoggerFactory.getLogger(PasswordController.class);

	@Inject
	PasswordService passwordService;

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView, Page page) {
		setPage(page);
		page = passwordService.search(page);

		modelAndView.put("page", page);
		modelAndView.view("/adminPage/password/index.html");
		return modelAndView;
	}

	@Mapping("addOver")
	public JsonResult addOver(Password password) {
		// 验证文件名，防止路径遍历攻击
		String fileName = password.getName();
		if (StrUtil.isEmpty(fileName) || fileName.contains("..") || fileName.contains("/") || fileName.contains("\\")) {
			return renderError(m.get("confStr.error2"));
		}
		// 过滤文件名中的特殊字符
		fileName = fileName.replaceAll("[\\s?<>|\"#&;'`]", "");
		password.setName(fileName);

		if (StrUtil.isEmpty(password.getId())) {
			Long count = passwordService.getCountByName(password.getName());
			if (count > 0) {
				return renderError(m.get("adminStr.nameRepetition"));
			}
		} else {
			Long count = passwordService.getCountByNameWithOutId(password.getName(), password.getId());
			if (count > 0) {
				return renderError(m.get("adminStr.nameRepetition"));
			}

			Password passwordOrg = sqlHelper.findById(password.getId(), Password.class);
			deleteStoredFile(passwordOrg);
		}

		password.setPath(homeConfig.home + "password/" + password.getName());

		String value = "";
		if (SystemTool.isWindows()) {
			// windows 明码
			value = password.getName() + ":" + password.getPass();
		} else {
			// linux 生成加密
			value = Crypt.getString(password.getName(), password.getPass());
		}
		Path target = ImportFileGuard.passwordTarget(homeConfig.home, password.getName());
		// Names like "." resolve to the password folder, which may be a symlink itself and must stay
		boolean isFolder = target.equals(ImportFileGuard.passwordTarget(homeConfig.home, ""));
		if (!isFolder && Files.isSymbolicLink(target)) {
			try {
				// Removes the link only, never what it points to
				Files.delete(target);
			} catch (IOException e) {
				throw new IORuntimeException(e);
			}
			logger.warn("Removed a symbolic link found in place of a password file before writing");
		}
		FileUtil.writeString(value, target.toFile(), "UTF-8");

		sqlHelper.insertOrUpdate(password);

		return renderSuccess();
	}

	@Mapping("del")
	public JsonResult del(String id) {
		if (StrUtil.isBlank(id)) {
			return renderError(m.get("commonStr.errorInfo"));
		}
		String[] ids = id.split(",");

		for (String i : ids) {
			Password password = sqlHelper.findById(i, Password.class);
			sqlHelper.deleteById(i, Password.class);
			deleteStoredFile(password);
		}
		return renderSuccess();
	}

	/**
	 * Delete the file of a password record, only when it lies inside the password folder.
	 */
	public void deleteStoredFile(Password password) {
		if (password == null || StrUtil.isEmpty(password.getPath())) {
			return;
		}
		Path inside = ImportFileGuard.insideTargetAnyChars(homeConfig.home, password.getPath(), List.of(ImportFileGuard.PASSWORD_DIR));
		if (inside == null) {
			logger.warn("Password record {} points outside the password folder, file kept", password.getId());
			return;
		}
		FileUtil.del(inside.toFile());
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		return renderSuccess(sqlHelper.findById(id, Password.class));
	}
}
