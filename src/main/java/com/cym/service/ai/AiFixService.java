package com.cym.service.ai;

import java.util.ArrayList;
import java.util.List;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.service.NginxDocService;
import com.cym.service.NginxTestService;
import com.cym.service.SettingService;
import com.cym.service.ai.AiException.Code;
import com.cym.service.ai.AiReplyParser.FixSuggestion;
import com.cym.service.ai.AiReplyParser.Placement;
import com.cym.service.ai.ConfSourceService.Located;
import com.cym.service.ai.NginxErrorLocator.ErrorLocation;
import com.cym.service.ai.OpenAiCompatClient.ChatMessage;
import com.cym.utils.NginxConfChecker;
import com.cym.utils.NginxPathGuard;
import com.cym.utils.NginxPathGuard.Kind;

import cn.hutool.core.util.StrUtil;

/** 產生修正建議：重跑 nginx -t → 定位 → 組提示詞 → 呼叫 AI → 驗證 → 找資料庫來源。不寫檔、不改資料庫 */
@Component
public class AiFixService {
	@Inject
	AiSettingService aiSettingService;
	@Inject
	SettingService settingService;
	@Inject
	NginxTestService nginxTestService;
	@Inject
	NginxDocService nginxDocService;
	@Inject
	ConfSourceService confSourceService;
	@Inject
	OpenAiCompatClient aiClient;

	public boolean configured() {
		return aiSettingService.load().configured();
	}

	public FixOutcome fix(ConfPayload payload, boolean editMode) throws AiException {
		AiSettings settings = aiSettingService.load();
		if (!settings.configured()) {
			throw new AiException(Code.NOT_CONFIGURED);
		}
		String nginxExe = settingService.get("nginxExe");
		if (StrUtil.isBlank(nginxExe)) {
			throw new AiException(Code.NGINX_NOT_SET);
		}
		nginxExe = NginxPathGuard.check(Kind.EXE, nginxExe).orElse(null);
		String nginxDir = NginxPathGuard.check(Kind.DIR, StrUtil.nullToEmpty(settingService.get("nginxDir"))).orElse(null);
		if (nginxExe == null || nginxDir == null) {
			throw new AiException(Code.NGINX_NOT_SET);
		}
		NginxTestResult result = nginxTestService.test(nginxExe, nginxDir, payload);
		if (result.passed()) {
			return FixOutcome.passedOutcome();
		}
		if (result.timedOut()) {
			// 沒跑完就沒有錯誤可修，不送給 AI（E-538）
			throw new AiException(Code.NGINX_TIMEOUT);
		}

		// 重建 temp 後路徑可能已經失效；沒有執行指令，就沒有語法錯誤可送給 AI。
		if (StrUtil.isEmpty(result.cmd())) {
			throw new AiException(Code.NGINX_NOT_SET);
		}

		ErrorLocation loc = NginxErrorLocator.locate(result.output(), payload.subName());
		boolean main = loc == null || loc.main();
		String file = loc == null ? NginxErrorLocator.MAIN_FILE : loc.file();
		int line = loc == null ? 0 : loc.line();
		String content = contentOf(payload, main, file);

		nginxDocService.ensureLoaded();
		List<ChatMessage> messages = AiPromptBuilder.build(settingService.get("lang"), result.output(), file, content, line, nginxDocService,
				NginxConfChecker.check(content, nginxDocService));
		FixSuggestion suggestion = AiReplyParser.parse(aiClient.chat(settings, messages, null));

		// 沒有可定位的位置時提示詞只含主檔，所以只在主檔內找 original
		Placement placement = AiReplyParser.place(suggestion, content, line);
		Located located = editMode ? new Located(null, List.of()) : confSourceService.locate(placement.original(), placement.replacement(),
				occurrences(payload, placement.original()));
		return new FixOutcome(false, suggestion.explanation(), main, file, placement.line(), placement.original(), placement.replacement(), located.source(),
				located.candidates());
	}

	/** original 正規化後在主檔與所有子檔中整行出現的次數；超過一次就不能確定錯誤那一行對應哪筆資料 */
	static int occurrences(ConfPayload p, String original) {
		String target = ConfSourceService.normalize(original);
		if (target.isEmpty()) {
			return 0;
		}
		List<String> files = new ArrayList<>();
		files.add(p.nginxContent());
		files.addAll(p.subContent());
		int count = 0;
		for (String text : files) {
			for (String l : StrUtil.nullToEmpty(text).split("\n", -1)) {
				if (ConfSourceService.normalize(l).equals(target)) {
					count++;
				}
			}
		}
		return count;
	}

	static String contentOf(ConfPayload p, boolean main, String file) {
		if (main) {
			return p.nginxContent();
		}
		int i = p.subName().indexOf(file);
		return i >= 0 && i < p.subContent().size() ? p.subContent().get(i) : "";
	}
}
