package com.cym.controller.api;

import java.util.List;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;

import com.cym.model.Basic;
import com.cym.model.Http;
import com.cym.model.Stream;
import com.cym.service.BasicService;
import com.cym.service.HttpService;
import com.cym.service.StreamService;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;
import com.cym.utils.SnowFlakeUtils;

import cn.hutool.core.util.StrUtil;

/**
 * 基础参数接口
 * 
 */
@Mapping("/api/basic")
@Controller
public class BasicApiController extends BaseController {
	@Inject
	HttpService httpService;
	@Inject
	BasicService basicService;
	@Inject
	StreamService streamService;

	/**
	 * 获取Http参数
	 * 
	 */
	@Mapping("getHttp")
	public JsonResult<List<Http>> getHttp() {
		return renderSuccess(httpService.findAll());
	}

	/**
	 * 添加或编辑Http参数
	 * 
	 * @param http Http参数
	 *
	 */
	@Mapping("insertOrUpdateHttp")
	public JsonResult<Http> insertOrUpdateHttp(Http http) {
		if (StrUtil.isEmpty(http.getName()) || StrUtil.isEmpty(http.getValue())) {
			return renderError(m.get("apiStr.noContent"));
		}

		boolean editing = StrUtil.isNotEmpty(http.getId());
		if (editing) {
			Http existing = sqlHelper.findById(http.getId(), Http.class);
			if (existing == null) {
				return renderError(m.get("httpStr.paramNotExist"));
			}
			// API 只寫單行參數；區塊模式 map 須經 http 頁的驗證流程
			if (existing.isBlockMode()) {
				return renderError(m.get("blockEditorStr.legacyOverwriteBlocked"));
			}
		}
		// 欄位白名單：只收 name、value、unit、enable，分組與排序不由請求決定。
		// 編輯時沒帶的欄位留 null，SqlHelper.insertOrUpdate 更新時只寫非 null 欄位，原值因此保留
		Http saved = new Http();
		saved.setName(http.getName());
		saved.setValue(http.getValue());
		saved.setUnit(http.getUnit());
		saved.setEnable(http.getEnable());
		if (editing) {
			saved.setId(http.getId());
		} else {
			saved.setSeq(SnowFlakeUtils.getId());
			if (saved.getEnable() == null) {
				saved.setEnable(true);
			}
		}
		String id = sqlHelper.insertOrUpdate(saved);
		return renderSuccess(sqlHelper.findById(id, Http.class));
	}

	/**
	 * 删除Http参数
	 * 
	 * @param id http参数id
	 * 
	 */
	@Mapping("delHttp")
	public JsonResult delHttp(String id) {
		sqlHelper.deleteById(id, Http.class);
		return renderSuccess();
	}

	/**
	 * 获取基础参数
	 * 
	 */
	@Mapping("getBasic")
	public JsonResult<List<Basic>> getBasic() {
		return renderSuccess(basicService.findAll());
	}

	/**
	 * 添加或编辑基础参数
	 * 
	 * @param basic 基础参数
	 * 
	 */
	@Mapping("insertOrUpdateBasic")
	public JsonResult<Basic> insertOrUpdateBasic(Basic basic) {
		if (StrUtil.isEmpty(basic.getName()) || StrUtil.isEmpty(basic.getValue())) {
			return renderError(m.get("apiStr.noContent"));
		}

		if (StrUtil.isEmpty(basic.getId())) {
			basic.setSeq(SnowFlakeUtils.getId());
		}
		sqlHelper.insertOrUpdate(basic);
		return renderSuccess(basic);
	}

	/**
	 * 删除基础参数
	 * 
	 * @param id 基础参数id
	 * 
	 */
	@Mapping("delBasic")
	public JsonResult delBasic(String id) {
		sqlHelper.deleteById(id, Basic.class);
		return renderSuccess();
	}

	/**
	 * 获取Stream参数
	 * 
	 */
	@Mapping("getStream")
	public JsonResult<List<Stream>> getStream() {
		return renderSuccess(streamService.findAll());
	}

	/**
	 * 添加或编辑Stream参数
	 * 
	 * @param stream Stream参数
	 * 
	 */
	@Mapping("insertOrUpdateStream")
	public JsonResult<Stream> insertOrUpdateStream(Stream stream) {
		if (StrUtil.isNotEmpty(stream.getId())) {
			Stream existing = sqlHelper.findById(stream.getId(), Stream.class);
			if (existing != null && existing.isBlockMode()) {
				return renderError(m.get("blockEditorStr.legacyOverwriteBlocked"));
			}
		}
		if (StrUtil.isEmpty(stream.getName()) || StrUtil.isEmpty(stream.getValue())) {
			return renderError(m.get("apiStr.noContent"));
		}
		if (StrUtil.isEmpty(stream.getId())) {
			stream.setSeq(SnowFlakeUtils.getId());
		}
		stream.setConfigMode("legacy");
		stream.setRawContent(null);
		sqlHelper.insertOrUpdate(stream);
		return renderSuccess(stream);
	}

	/**
	 * 删除Stream参数
	 * 
	 * @param id Stream参数id
	 * 
	 */
	@Mapping("delStream")
	public JsonResult delStream(String id) {
		sqlHelper.deleteById(id, Stream.class);
		return renderSuccess();
	}
}
