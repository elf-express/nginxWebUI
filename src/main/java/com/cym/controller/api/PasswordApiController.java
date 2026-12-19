package com.cym.controller.api;

import java.util.List;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;

import com.cym.controller.adminPage.PasswordController;
import com.cym.model.Password;
import com.cym.service.PasswordService;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

/**
 * 密码文件接口
 */
@Mapping("/api/password")
@Controller
public class PasswordApiController extends BaseController {
	@Inject
	PasswordService passwordService;
	@Inject
	PasswordController passwordController;

	/**
	 * 获取全部密码文件列表
	 * 
	 */
	@Mapping("getList")
	public JsonResult<List<Password>> getList() {
		List<Password> list = sqlHelper.findAll(Password.class);
		return renderSuccess(list);
	}

	/**
	 * 添加或编辑密码文件
	 * 
	 * @param password 密码文件
	 * 
	 */
	@Mapping("insertOrUpdate")
	public JsonResult<?> insertOrUpdate(Password password){
		return passwordController.addOver(password);
	}

	/**
	 * 删除密码文件
	 * 
	 * @param id 密码文件id
	 * 
	 */
	@Mapping("del")
	public JsonResult<?> del(String id) {
		Password password = sqlHelper.findById(id, Password.class);
		if (password == null) {
			return renderError(m.get("commonStr.errorInfo"));
		}
		sqlHelper.deleteById(id, Password.class);
		passwordController.deleteStoredFile(password);

		return renderSuccess();
	}

}
