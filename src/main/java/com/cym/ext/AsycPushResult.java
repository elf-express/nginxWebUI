package com.cym.ext;

import java.util.List;

/**
 * 推送同步封包給一個節點的結果。ok 時 reason 是 null，否則是對方給的原因，沒有原因是空字串。
 * 其餘欄位是對方的回執，舊版節點沒有或型別不對時是 null（E-959）。
 */
public record AsycPushResult(boolean ok, String reason, String syncId, List<String> categories, HaApplyResult apply,
		Boolean filesOk) {
	/** 沒有送達，或讀不懂對方的回應 */
	public static AsycPushResult failed() {
		return new AsycPushResult(false, "", null, null, null, null);
	}

	/** reason 是對方節點給的文字，可能帶到機密，不印內容 */
	@Override
	public String toString() {
		return "AsycPushResult[ok=" + ok + ", syncId=" + syncId + ", categories=" + categories + ", apply=" + apply
				+ ", filesOk=" + filesOk + "]";
	}
}
