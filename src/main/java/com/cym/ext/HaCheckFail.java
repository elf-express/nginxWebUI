package com.cym.ext;

/**
 * 啟用主備前的檢查停在哪一項（E-958）。item 是 1 到 10；key 是訊息鍵，由控制器翻譯；
 * arg 是訊息裡的 {0}，和單獨一台無關時是 null。
 */
public record HaCheckFail(int item, String key, String arg) {
}
