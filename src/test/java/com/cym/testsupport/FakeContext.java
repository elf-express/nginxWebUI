package com.cym.testsupport;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

import org.noear.solon.core.handle.ContextEmpty;
import org.noear.solon.core.handle.Cookie;
import org.noear.solon.core.handle.SessionState;
import org.noear.solon.core.handle.SessionStateEmpty;

/** 測試用的請求：可設定 path、header、參數與 session，並記下輸出與轉址（不經 Solon 啟動）。 */
public class FakeContext extends ContextEmpty {
	private final String path;
	private final Map<String, String> headers = new HashMap<>();
	private final Map<String, String> params = new HashMap<>();
	private final Map<String, Object> session = new HashMap<>();
	private final Map<String, String> cookies = new HashMap<>();
	private final Map<String, Cookie> setCookies = new HashMap<>();
	private String method = "GET";
	private String url;
	private final StringBuilder output = new StringBuilder();
	private String redirectUrl;
	private int status = 200;
	private String contentType;
	private final CountingSessionState sessionState = new CountingSessionState();

	/** 只計數換識別碼的次數；資料仍由 FakeContext 自己的 session map 保管，這裡不碰 */
	private static final class CountingSessionState extends SessionStateEmpty {
		private int idChanges;

		@Override
		public String sessionChangeId() {
			idChanges++;
			return super.sessionChangeId();
		}
	}

	public FakeContext(String path) {
		this.path = path;
		this.url = "http://localhost:8080" + path;
		headers.put("Host", "localhost:8080");
	}

	public FakeContext header(String name, String value) {
		headers.put(name, value);
		return this;
	}

	public FakeContext param(String name, String value) {
		params.put(name, value);
		return this;
	}

	public FakeContext session(String name, Object value) {
		session.put(name, value);
		return this;
	}

	/** HTTP 方法，預設 GET */
	public FakeContext method(String method) {
		this.method = method;
		return this;
	}

	/** 完整請求網址，預設 http://localhost:8080 加 path */
	public FakeContext url(String url) {
		this.url = url;
		return this;
	}

	/** 請求帶的 cookie */
	public FakeContext cookie(String name, String value) {
		cookies.put(name, value);
		return this;
	}

	/** 回應設定的 cookie；沒設定時為 null */
	public Cookie setCookie(String name) {
		return setCookies.get(name);
	}

	/** 已寫出的回應內容 */
	public String outputText() {
		return output.toString();
	}

	/** 轉址目標；沒有轉址時為 null */
	public String redirectUrl() {
		return redirectUrl;
	}

	/** session 識別碼被要求更換的次數 */
	public int sessionIdChanges() {
		return sessionState.idChanges;
	}

	@Override
	public String path() {
		return path;
	}

	@Override
	public String url() {
		return url;
	}

	@Override
	public String method() {
		return method;
	}

	@Override
	public String cookie(String name) {
		return cookies.get(name);
	}

	@Override
	public void cookieSet(Cookie cookie) {
		setCookies.put(cookie.name, cookie);
	}

	@Override
	public String header(String name) {
		return headers.get(name);
	}

	@Override
	public String param(String name) {
		return params.get(name);
	}

	@Override
	@SuppressWarnings("unchecked")
	public <T> T session(String name, Class<T> clz) {
		return (T) session.get(name);
	}

	@Override
	public void sessionSet(String name, Object val) {
		session.put(name, val);
	}

	@Override
	public void sessionRemove(String name) {
		session.remove(name);
	}

	@Override
	public void sessionClear() {
		session.clear();
	}

	/** 每次都是同一個替身，不呼叫 Solon.app() */
	@Override
	public SessionState sessionState() {
		return sessionState;
	}

	@Override
	public SessionState sessionState(boolean create) {
		return sessionState;
	}

	@Override
	public void output(byte[] bytes) {
		output.append(new String(bytes, StandardCharsets.UTF_8));
	}

	/** 經 outputStream() 寫出的內容同樣記進輸出 */
	@Override
	public OutputStream outputStream() {
		return new OutputStream() {
			@Override
			public void write(int b) {
				output(new byte[] { (byte) b });
			}

			@Override
			public void write(byte[] b, int off, int len) {
				output(Arrays.copyOfRange(b, off, off + len));
			}
		};
	}

	@Override
	public int status() {
		return status;
	}

	@Override
	protected void statusDoSet(int status) {
		this.status = status;
	}

	@Override
	public String contentType() {
		return contentType;
	}

	@Override
	protected void contentTypeDoSet(String contentType) {
		this.contentType = contentType;
	}

	@Override
	public void redirect(String url, int code) {
		redirectUrl = url;
	}
}
