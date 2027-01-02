package com.cym.config;

import java.util.Objects;
import java.util.Set;
import java.util.UUID;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.noear.solon.core.handle.Context;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.xnio.IoUtils;

import com.cym.service.HaRequestService;
import com.cym.service.SettingService;

import cn.hutool.core.util.StrUtil;
import io.undertow.servlet.spec.HttpServletRequestImpl;

/**
 * 啟用中的備機不對外提供管理頁（E-1018）：只讓主機呼叫兩台之間的端點，本機的健康檢查得到空白的 200，其餘直接斷線。
 * 來源只看連線的位址，不看 X-Forwarded-For 之類的標頭。
 *
 * 判斷放在記憶體，請求不讀資料庫；主備設定寫入或解除之後、以及定時要呼叫 {@link #refresh}。
 */
@Component
public class HaPortGuard {
	private static final Logger logger = LoggerFactory.getLogger(HaPortGuard.class);

	/** OPEN 沒有關閉；PEER 是主機呼叫兩台之間的端點；HEALTH 是本機；DROP 不回任何內容 */
	public enum Verdict {
		OPEN, PEER, HEALTH, DROP
	}

	/** 主機會呼叫的路徑（{@link AppFilter#normalizedPath} 之後）；HaPeerService.PEER_PATHS 加上換授權 */
	static final Set<String> PEER_PATHS = Set.of("/adminpage/remote/version", "/adminpage/remote/setasycpack",
			"/adminpage/remote/ha/host", "/adminpage/remote/ha/probe", "/adminpage/remote/ha/apply", "/adminpage/remote/ha/release",
			"/adminpage/remote/ha/applyconf", "/adminpage/remote/ha/syncstate", "/adminpage/remote/ha/syncaccounts",
			"/adminpage/remote/ha/syncmail", "/adminpage/remote/ha/rekey");
	/** 舊配對沒有專用授權，換好之前主機只需要這三個 */
	static final Set<String> LEGACY_PATHS = Set.of("/adminpage/remote/version", "/adminpage/login/renewcredit",
			"/adminpage/remote/ha/rekey");

	/** 設定、session 與 request 屬性都用這個鍵 */
	public static final String SESSION_EPOCH = "ha.sessionEpoch";
	/** request 屬性：這一台是已經有專用授權的備機，節點的 creditKey 與關閉前登入的 session 都不可以再用 */
	static final String PAIR_KEY_ONLY = "ha.pairKeyOnly";

	/** legacy 是還沒有專用授權；授權本身不留在這裡 */
	private record Rule(boolean closed, String primaryIp, boolean legacy) {
	}

	@Inject
	SettingService settingService;

	/** null 是還沒有成功讀過 */
	private volatile Rule rule;
	private volatile String epoch;
	/** epoch 已經寫進資料庫；只在持有鎖時存取 */
	private boolean epochSaved = true;
	/** 只在持有鎖時存取；讀到一次之後就不會再用到 */
	private boolean readFailureLogged;

	/** 先比主機再比本機：主機的位址就是這一台時（測試環境），兩台之間的端點仍要能用 */
	public Verdict check(String ip, String path) {
		Rule current = current();
		if (current != null && !current.closed()) {
			return Verdict.OPEN;
		}
		String source = HaRequestService.ipv4Of(ip);
		if (current != null && StrUtil.isNotBlank(current.primaryIp()) && current.primaryIp().equals(source)) {
			Set<String> allowed = current.legacy() ? LEGACY_PATHS : PEER_PATHS;
			return allowed.contains(AppFilter.normalizedPath(path)) ? Verdict.PEER : Verdict.DROP;
		}
		return isLoopback(source) ? Verdict.HEALTH : Verdict.DROP;
	}

	/** 可以繼續處理時回 true；回 false 代表已經處理完，呼叫端不可以再寫任何內容。要放在所有路由與過濾之前 */
	public boolean admit(Context ctx) {
		current();
		// 要在判斷之前取：判斷之後才關閉的話會拿到新的識別，這個請求登入的 session 在重新開放後就還能用
		String admitted = epoch;
		switch (check(ctx.remoteIp(), ctx.path())) {
		case OPEN:
			if (Boolean.TRUE.equals(ctx.session("isLogin")) && !isCurrentSession((String) ctx.session(SESSION_EPOCH))) {
				ctx.sessionClear();
			}
			ctx.attrSet(SESSION_EPOCH, StrUtil.nullToEmpty(admitted));
			return true;
		case PEER:
			Rule closed = rule;
			ctx.attrSet(PAIR_KEY_ONLY, closed != null && !closed.legacy());
			return true;
		case HEALTH:
			ctx.status(200);
			break;
		default:
			drop(ctx);
		}
		ctx.setHandled(true);
		return false;
	}

	/**
	 * 重讀設定。開始關閉時換一個 session 識別，之前登入的重新開放後也不能用。
	 * 讀寫失敗會丟例外：讀不到時維持原來的判斷；識別存不進去時照樣關閉，存好之前不開放，下次呼叫再試。
	 */
	public synchronized void refresh() {
		Rule next = read();
		boolean closing = next.closed() && (rule == null || !rule.closed());
		if (next.closed()) {
			// 先關閉再換識別：反過來的話，中間進來的登入會拿到新的識別，重新開放後還能用
			rule = next;
		}
		if (closing) {
			epoch = UUID.randomUUID().toString();
			epochSaved = false;
		} else if (rule == null) {
			epoch = settingService.get(SESSION_EPOCH);
		}
		if (!epochSaved) {
			settingService.set(SESSION_EPOCH, epoch);
			epochSaved = true;
		}
		rule = next;
	}

	/** 目前的識別；從來沒有關過時是 null */
	public String sessionEpoch() {
		return epoch;
	}

	/** 登入成功時記下請求進來當時的識別（{@link #admit} 放的），不是登入完成時的 */
	public static void stampSession(Context ctx) {
		ctx.sessionSet(SESSION_EPOCH, StrUtil.nullToEmpty(ctx.attr(SESSION_EPOCH)));
	}

	/** session 是不是最近一次關閉之後登入的；沒有識別的（升級前登入）只有從來沒關過時才算 */
	public boolean isCurrentSession(String sessionEpoch) {
		return Objects.equals(StrUtil.emptyToNull(sessionEpoch), StrUtil.emptyToNull(epoch));
	}

	private Rule read() {
		boolean closed = "true".equals(settingService.get("ha.enabled")) && "backup".equals(settingService.get("ha.role"));
		if (!closed) {
			return new Rule(false, null, false);
		}
		return new Rule(true, settingService.get("ha.peerIp"), StrUtil.isEmpty(settingService.get("ha.pairKey")));
	}

	/** 啟動後第一個請求可能比第一次重讀早。還是讀不到就回 null，這時不知道是不是備機，不可以開放 */
	private Rule current() {
		if (rule == null) {
			synchronized (this) {
				if (rule == null) {
					try {
						refresh();
					} catch (RuntimeException e) {
						// 資料庫的例外訊息可能帶到設定的值，只記類別；讀到之前每個請求都會再試，只記第一次
						if (!readFailureLogged) {
							readFailureLogged = true;
							logger.error("cannot read the failover settings, the port stays closed ({})", e.getClass().getSimpleName());
						}
					}
				}
			}
		}
		return rule;
	}

	private static boolean isLoopback(String ip) {
		return ip != null && (ip.startsWith("127.") || ip.equals("::1") || ip.equals("0:0:0:0:0:0:0:1"));
	}

	/** 關掉底層連線，用戶端連狀態列都收不到。不是跑在 Undertow 上的（單元測試的假 Context）沒有連線可關，只回空白的 403 */
	private static void drop(Context ctx) {
		ctx.status(403);
		if (ctx.request() instanceof HttpServletRequestImpl request) {
			IoUtils.safeClose(request.getExchange().getConnection());
		}
	}
}
