package com.cym.service;

import java.util.Locale;
import java.util.function.LongSupplier;
import java.util.stream.Stream;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.noear.solon.core.handle.Context;

import com.cym.model.Admin;
import com.cym.utils.AuthUtils;
import com.cym.utils.MessageUtils;

/** 帳密檢查：鎖定、密碼、兩步驗證碼與失敗計數。登入與線上升版共用同一份計數，換個入口不能多試幾次。 */
@Component
public class PasswordVerifier {
	/** 目前時間（毫秒）；測試會換掉 */
	private LongSupplier clock = System::currentTimeMillis;

	final LoginAttemptLimiter attempts = new LoginAttemptLimiter(() -> clock.getAsLong());
	final TotpReplayGuard totpGuard = new TotpReplayGuard();

	/** 分段鎖，數量固定才不會被大量不同名稱撐大 */
	private final Object[] locks = Stream.generate(Object::new).limit(64).toArray();

	@Inject
	AdminService adminService;
	@Inject
	AuthUtils authUtils;
	@Inject
	MessageUtils m;

	/** 通過時 error 為 null，沒過時 admin 為 null；error 是已翻譯的訊息 */
	public record Result(Admin admin, String error) {
	}

	/**
	 * checkTotp 為 false 時不驗兩步驗證碼，失敗計數也不歸零（登入頁只問要不要兩步驗證時用）。
	 * 同一名稱要排隊：密碼比對很慢，並行請求若都先看到「未鎖」，一次就能試超過上限的密碼。
	 */
	public Result verify(String name, String pass, String code, boolean checkTotp) {
		int hash = name == null ? 0 : name.strip().toLowerCase(Locale.ROOT).hashCode();
		synchronized (locks[Math.floorMod(hash, locks.length)]) {
			long minutes = attempts.lockedMinutesLeft(name);
			if (minutes > 0) {
				return new Result(null, m.get("loginStr.locked").replace("{0}", String.valueOf(minutes)));
			}

			String accountId = adminService.findIdByName(name);
			// 帳號鎖定時也先比對密碼，回應時間才和密碼錯相近
			Admin admin = adminService.login(name, pass);
			boolean accountLocked = attempts.accountLocked(accountId);
			if (admin == null || accountLocked) {
				attempts.recordFailure(accountId, name, Context.current().realIp());
				return new Result(null, m.get("loginStr.backError2")); // 用户名密码错误
			}

			if (checkTotp) {
				if (Boolean.TRUE.equals(admin.getAuth()) && !acceptTotp(admin, code)) {
					attempts.recordFailure(accountId, name, Context.current().realIp());
					return new Result(null, m.get("loginStr.backError6")); // 身份码不正确
				}
				attempts.reset(accountId, name);
			}
			return new Result(admin, null);
		}
	}

	/** 兩步驗證碼正確，而且這個帳號沒用過同一或更晚時間窗的碼 */
	private boolean acceptTotp(Admin admin, String code) {
		Long window = authUtils.matchedWindow(admin.getKey(), code, clock.getAsLong());
		return window != null && totpGuard.accept(admin.getId(), window);
	}
}
