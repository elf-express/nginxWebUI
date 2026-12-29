package com.cym.ext;

/**
 * 備機同步後自動套用的結果。step 是停在哪一步：files、check、replace 或 reload；
 * unknown 表示那一步的結果無法確認。只有 ok 是 true 才算套用成功（E-959）。
 */
public record HaApplyResult(boolean ok, String step, boolean unknown, String reason) {
	/** step、reason 是對方節點給的文字，可能帶到機密，不印內容 */
	@Override
	public String toString() {
		return "HaApplyResult[ok=" + ok + ", unknown=" + unknown + "]";
	}
}
