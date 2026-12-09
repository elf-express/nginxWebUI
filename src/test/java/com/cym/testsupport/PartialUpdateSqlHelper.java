package com.cym.testsupport;

import cn.hutool.core.bean.BeanUtil;
import cn.hutool.core.bean.copier.CopyOptions;
import cn.hutool.core.util.ReflectUtil;

/** 與正式 SqlHelper 相同：id 已存在時 insertOrUpdate 只寫入非 null 欄位。 */
public class PartialUpdateSqlHelper extends InMemorySqlHelper {
	@Override
	public String insertOrUpdate(Object object) {
		String id = (String) ReflectUtil.getFieldValue(object, "id");
		Object existing = id == null ? null : findById(id, object.getClass());
		if (existing == null) {
			return super.insertOrUpdate(object);
		}
		BeanUtil.copyProperties(object, existing, CopyOptions.create().ignoreNullValue());
		return id;
	}
}
