package com.cym.ext;

/** 一次 nginx -t 的結果：是否通過、執行的命令、原始輸出（stdout 與 stderr 合併） */
public record NginxTestResult(boolean passed, String cmd, String output) {
}
