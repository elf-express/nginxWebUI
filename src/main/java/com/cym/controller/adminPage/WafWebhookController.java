package com.cym.controller.adminPage;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;

import com.cym.service.OperateLogService;
import com.cym.service.WafWebhookService;
import com.cym.utils.BaseController;
import com.cym.utils.JsonResult;

/** WAF Webhook 通知的設定與測試傳送（E-952）；只有超管能讀寫，由 AppFilter.SUPER_ADMIN_WRITE_PATHS 在轉發遠端前擋下 */
@Controller
@Mapping("/adminPage/crowdsecGuard/wafWebhook")
public class WafWebhookController extends BaseController {
	@Inject
	WafWebhookService wafWebhookService;
	@Inject
	OperateLogService operateLogService;

	/** 本機收 GET，遠端節點收主控端轉發的 POST，兩者都只讀取 */
	@Mapping("settings")
	public JsonResult settings() {
		return renderSuccess(wafWebhookService.settings().toMap());
	}

	@Mapping("save")
	public JsonResult save(String enabled, String url, String windowMinutes, String threshold) {
		if (!wafWebhookService.save(enabled, url, windowMinutes, threshold)) {
			return invalid();
		}
		operateLogService.addLog("", "[CrowdSec] WAF webhook saved (enabled=" + enabled + ")", getAdmin().getName());
		return renderSuccess();
	}

	/** 用請求帶的網址試送，結果只回給呼叫者；送不出去也是 success=true，放在 obj.ok */
	@Mapping("test")
	public JsonResult test(String url, String windowMinutes, String threshold) {
		WafWebhookService.Delivery delivery = wafWebhookService.test(url, windowMinutes, threshold);
		return delivery == null ? invalid() : renderSuccess(delivery.toMap());
	}

	private JsonResult invalid() {
		JsonResult result = renderError(m.get("commonStr.error"));
		result.setStatus("WAF_WEBHOOK_INVALID");
		return result;
	}
}
