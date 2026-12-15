package com.cym.ext;

import static org.junit.jupiter.api.Assertions.*;

import java.lang.reflect.Field;
import java.lang.reflect.ParameterizedType;
import java.lang.reflect.Type;

import org.junit.jupiter.api.Test;

import com.cym.model.Setting;

/** E-562：匯出／同步用的 AsycPack 不含 setting 表（mail_pass 存在 setting），新增欄位時由這支測試把關 */
class AsycPackNoSettingTest {
	@Test
	void asycPackHasNoSettingField() {
		for (Field f : AsycPack.class.getDeclaredFields()) {
			assertNotEquals(Setting.class, f.getType(), f.getName());
			Type t = f.getGenericType();
			if (t instanceof ParameterizedType) {
				for (Type arg : ((ParameterizedType) t).getActualTypeArguments()) {
					assertNotEquals(Setting.class, arg, f.getName());
				}
			}
		}
	}
}
