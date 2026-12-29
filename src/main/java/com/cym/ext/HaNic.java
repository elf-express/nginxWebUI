package com.cym.ext;

/** 主機網卡上的一個 IPv4 位址；同一張網卡有幾個位址就有幾筆 */
public record HaNic(String name, String address, int prefix) {
}
