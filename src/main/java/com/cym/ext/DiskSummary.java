package com.cym.ext;

/** 硬碟整體用量，給監控首頁 pageData（E-835） */
public class DiskSummary {
	String used;
	String total;

	/** 0–100 的使用率數字 */
	double percent;

	public String getUsed() {
		return used;
	}

	public void setUsed(String used) {
		this.used = used;
	}

	public String getTotal() {
		return total;
	}

	public void setTotal(String total) {
		this.total = total;
	}

	public double getPercent() {
		return percent;
	}

	public void setPercent(double percent) {
		this.percent = percent;
	}

}
