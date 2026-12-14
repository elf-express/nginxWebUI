package com.cym.controller.api;

import java.io.File;
import java.io.IOException;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.UploadedFile;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.service.UploadTicketService;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

import cn.hutool.core.io.FileUtil;

/**
 * 文件上传接口
 * 
 * @author CYM
 *
 */
@Mapping("/api/upload")
@Controller
public class UploadController extends BaseController {
	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	UploadTicketService uploadTicketService;

	/**
	 * 文件上传
	 * 
	 */
	@Mapping("upload")
	public JsonResult upload(UploadedFile file) {
		try {
			File temp = new File(FileUtil.getTmpDir() + File.separator + file.getName().replace("..", ""));
			file.transferTo(temp);

			String p = temp.getPath().replace("\\", "/");
			// E-546 D-S5：/api/www/addOver 只接受這裡或 main/upload 發出的路徑
			uploadTicketService.issue(p);
			return renderSuccess(p);
		} catch (IllegalStateException | IOException e) {
			logger.error(e.getMessage(), e);
		}

		return renderError();
	}

}