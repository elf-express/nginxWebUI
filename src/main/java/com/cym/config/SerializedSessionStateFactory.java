package com.cym.config;

import java.io.IOException;

import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.SessionState;
import org.noear.solon.core.handle.SessionStateFactory;
import org.noear.solon.sessionstate.local.LocalSessionState;
import org.noear.solon.sessionstate.local.LocalSessionStateFactory;

/**
 * Solon 的 ScheduledStore.Entity 續期與清除沒有同步，同一個 session 並行請求會 NPE（E-771）。
 * 這裡讓會動到到期計時的呼叫一次只做一個；Solon 上游修好後可以整個移除。
 *
 * State 要留在內部類別：LocalSessionState 初始化時會讀 session 設定，不能在註冊 factory 時就載入。
 */
public final class SerializedSessionStateFactory implements SessionStateFactory {
	/** 和內建的 factory 同優先，SessionstateLocalPlugin 看到就不會換掉這一個 */
	@Override
	public int priority() {
		return LocalSessionStateFactory.SESSION_STATE_PRIORITY;
	}

	@Override
	public SessionState create(Context ctx) {
		return new State(ctx);
	}

	private static final class State extends LocalSessionState {
		private static final Object LOCK = new Object();

		State(Context ctx) {
			super(ctx);
		}

		@Override
		public void sessionPublish() throws IOException {
			synchronized (LOCK) {
				super.sessionPublish();
			}
		}

		/** sessionReset() 也經過這裡 */
		@Override
		public void sessionClear() {
			synchronized (LOCK) {
				super.sessionClear();
			}
		}
	}
}
