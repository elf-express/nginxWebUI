package com.cym.sqlhelper.config;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Retention(RetentionPolicy.RUNTIME)
@Target({ ElementType.FIELD })
public @interface InitValue {

	String value();

	/**
	 * Whether startup ({@code TableUtils.initTable}) rewrites existing NULL rows to {@link #value()}.
	 * New rows written through SqlHelper get the default either way. Set to false for columns whose
	 * NULL must stay visible (E-615: legacy upstream.proxy_type for the startup data scan).
	 */
	boolean backfill() default true;

}
