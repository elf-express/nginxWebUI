package com.cym.ext;

/**
 * 一次 nginx -t 的結果：是否通過、執行的命令、原始輸出（stdout 與 stderr 合併）。
 * timedOut＝nginx -t 超過時限被停掉（E-538），此時設定沒有被驗證，不代表有語法錯誤。
 */
public record NginxTestResult(boolean passed, String cmd, String output, boolean timedOut) {
	public NginxTestResult(boolean passed, String cmd, String output) {
		this(passed, cmd, output, false);
	}
}
