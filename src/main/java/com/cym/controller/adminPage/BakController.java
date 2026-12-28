package com.cym.controller.adminPage;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.ext.ConfPayload;
import com.cym.ext.NginxTestResult;
import com.cym.model.Admin;
import com.cym.model.Bak;
import com.cym.model.BakSub;
import com.cym.service.BakService;
import com.cym.service.NginxTestService;
import com.cym.service.OperateLogService;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Page;
import com.cym.utils.BaseController;
import com.cym.utils.CmdOutputHtml;
import com.cym.utils.ConfDirWriter;
import com.cym.utils.ConfWriteLock;
import com.cym.utils.JsonResult;
import com.cym.utils.NginxPathGuard;
import com.cym.utils.ToolUtils;

import cn.hutool.core.io.FileUtil;
import cn.hutool.core.io.IORuntimeException;
import cn.hutool.core.util.StrUtil;

@Controller
@Mapping("/adminPage/bak")
public class BakController extends BaseController {
	static final Logger logger = LoggerFactory.getLogger(BakController.class);

	@Inject
	SettingService settingService;
	@Inject
	BakService bakService;
	@Inject
	OperateLogService operateLogService;
	@Inject
	NginxTestService nginxTestService;

	/** E-723：和替換同一個寫檔元件；不是注入的，測試換成帶接點的那一個 */
	ConfDirWriter confDirWriter = new ConfDirWriter();

	@Mapping("pageData")
	public JsonResult pageData(Page page) {
		setPage(page);
		Page<Bak> result = bakService.getList(page);
		// 備份內容只由 content 端點提供。
		List<Map<String, Object>> records = new ArrayList<>();
		for (Bak bak : (List<Bak>) result.getRecords()) {
			Map<String, Object> record = new LinkedHashMap<>();
			record.put("id", bak.getId());
			record.put("time", bak.getTime());
			records.add(record);
		}
		Map<String, Object> data = new LinkedHashMap<>();
		data.put("records", records);
		data.put("count", result.getCount());
		data.put("curr", result.getCurr());
		data.put("limit", result.getLimit());
		return renderSuccess(data);
	}

	@Mapping("getCompare")
	public JsonResult getCompare(String id) {
		Bak bak = StrUtil.isEmpty(id) ? null : sqlHelper.findById(id, Bak.class);
		if (bak == null) {
			return renderError(m.get("bakStr.fileNotExist"));
		}

		Bak pre = bakService.getPre(id);
		if (pre == null) {
			return renderError(m.get("bakStr.noPrevious"));
		}

		Map map = new HashMap<>();
		map.put("bak", bak);
		map.put("pre", pre);

		return renderSuccess(map);
	}

	@Mapping("content")
	public JsonResult content(String id) {
		Bak bak = StrUtil.isEmpty(id) ? null : sqlHelper.findById(id, Bak.class);
		if (bak == null) {
			return renderError(m.get("bakStr.fileNotExist"));
		}
		return renderSuccess(bak);
	}

	@Mapping("replace")
	public JsonResult replace(String id) {
		Bak bak = StrUtil.isEmpty(id) ? null : sqlHelper.findById(id, Bak.class);
		if (bak == null) {
			return renderError(m.get("bakStr.fileNotExist"));
		}

		String savedPath = settingService.get("nginxPath");
		if (StrUtil.isEmpty(savedPath)) {
			return renderError(m.get("bakStr.pathNotice"));
		}

		String nginxPath = NginxPathGuard.check(NginxPathGuard.Kind.CONF, savedPath).orElse(null);
		if (nginxPath == null || FileUtil.isDirectory(nginxPath)) {
			return renderError(m.get("confStr.nginxPathInvalid"));
		}
		File pathFile = new File(nginxPath).getAbsoluteFile();
		// E-883：讀不完整就不還原（查詢遇到轉換失敗只會回短清單），並留下停在哪裡
		List<BakSub> subList;
		try {
			subList = bakService.readSubsStrict(bak.getId());
		} catch (RuntimeException ex) {
			logger.warn("Restore failed: bak={} stage=read-backup", bak.getId(), ex);
			return renderError(m.get("commonStr.errorInfo"));
		}
		for (BakSub sub : subList) {
			if (!NginxPathGuard.isConfdChild(pathFile.getParent(), sub.getName())) {
				return renderError(m.get("confStr.subNameInvalid"));
			}
		}
		File confd = new File(pathFile.getParentFile(), "conf.d");
		if (!confdBackupable(confd)) {
			return renderError(m.get("bakStr.restoreConfdUnsupported"));
		}

		// 有設定 nginx 執行檔時先校驗這份備份，沒過就什麼都不動；沒設定則照常還原並提示沒有校驗。
		String nginxExe = settingService.get("nginxExe");
		boolean checked = StrUtil.isNotEmpty(nginxExe);
		if (checked) {
			String failure = checkBackup(bak, subList, nginxExe);
			if (failure != null) {
				return renderError(failure);
			}
		}

		ConfWriteLock.Result lock = ConfWriteLock.tryAcquire("op=restore bak=" + bak.getId());
		if (lock == ConfWriteLock.Result.TIMEOUT) {
			return renderError(m.get("confStr.busyRetry"));
		}
		if (lock != ConfWriteLock.Result.ACQUIRED) {
			return renderError(m.get("confStr.stoppedRetry"));
		}
		try {
			// 等待期間設定、conf.d 與備份都可能被改掉
			String stop = recheck(savedPath, confd, bak, subList);
			if (stop != null) {
				return renderError(stop);
			}
			return snapshotAndRestore(pathFile, confd, bak, subList, checked);
		} finally {
			ConfWriteLock.unlock();
		}
	}

	/** 取得鎖之後重查，bak 與 subList 是取鎖之前讀到的那一份；可以繼續回 null，否則回要顯示的錯誤訊息。 */
	private String recheck(String savedPath, File confd, Bak bak, List<BakSub> subList) {
		// 比正規化後的路徑：等待中的重載會把同一個路徑正規化後寫回設定
		if (!Objects.equals(ToolUtils.handlePath(savedPath), ToolUtils.handlePath(settingService.get("nginxPath")))) {
			return m.get("confStr.stoppedRetry");
		}
		if (!confdBackupable(confd)) {
			return m.get("bakStr.restoreConfdUnsupported");
		}
		List<BakSub> currentSubs;
		Bak current;
		try {
			// 刪除備份不取鎖，而且先刪主筆：最後才讀主筆，讀到子項之後才開始的刪除也擋得下來
			currentSubs = bakService.readSubsStrict(bak.getId());
			current = bakService.readBakStrict(bak.getId());
		} catch (RuntimeException ex) {
			logger.warn("Restore of backup {} stopped: the backup could not be read again", bak.getId(), ex);
			return m.get("commonStr.errorInfo");
		}
		if (current == null) {
			return m.get("bakStr.fileNotExist");
		}
		if (!Objects.equals(current.getContent(), bak.getContent()) || !sameSubs(currentSubs, subList)) {
			return m.get("confStr.stoppedRetry");
		}
		return null;
	}

	private static boolean sameSubs(List<BakSub> a, List<BakSub> b) {
		if (a.size() != b.size()) {
			return false;
		}
		for (int i = 0; i < a.size(); i++) {
			if (!Objects.equals(a.get(i).getName(), b.get(i).getName())
					|| !Objects.equals(a.get(i).getContent(), b.get(i).getContent())) {
				return false;
			}
		}
		return true;
	}

	/** 存現況快照、寫檔、記操作日誌；必須在持有 ConfWriteLock 時呼叫。 */
	private JsonResult snapshotAndRestore(File pathFile, File confd, Bak bak, List<BakSub> subList, boolean checked) {
		String before;
		// 失敗時寫進日誌，看得出停在哪一段
		String stage = "read-current";
		try {
			before = Files.readString(pathFile.toPath());
			List<String[]> subs = new ArrayList<>();
			if (!Files.notExists(confd.toPath(), LinkOption.NOFOLLOW_LINKS)) {
				File[] files = confd.listFiles();
				if (files == null) {
					logger.warn("Restore failed: bak={} stage={}, conf.d could not be listed", bak.getId(), stage);
					return renderError(m.get("commonStr.errorInfo"));
				}
				Arrays.sort(files, Comparator.comparing(File::getName));
				for (File file : files) {
					// 上次被強制停掉時殘留的暫時檔不算現況
					if (ConfDirWriter.isTempName(file.getName())) {
						continue;
					}
					subs.add(new String[]{file.getName(), Files.readString(file.toPath())});
				}
			}
			stage = "snapshot";
			bakService.saveSnapshot(before, subs);
			// 寫檔失敗時保留剛才的現況備份，供管理員復原。
			stage = "write";
			writeRestore(pathFile, bak, subList);
		} catch (IOException | RuntimeException ex) {
			logger.warn("Restore failed: bak={} stage={}", bak.getId(), stage, ex);
			return renderError(m.get("commonStr.errorInfo"));
		}
		String adminName = restoreAdminName();
		// E-883：設定已經寫回，日誌寫不進去不能讓整次還原看起來失敗
		boolean logged = true;
		if (operateLogService != null && StrUtil.isNotBlank(adminName)) {
			try {
				operateLogService.addLog(before, bak.getContent(), adminName);
			} catch (RuntimeException ex) {
				logged = false;
				logger.warn("Restored backup {} but the operation log was not written: bak={} stage=operate-log", bak.getId(),
						bak.getId(), ex);
			}
		}
		List<String> notices = new ArrayList<>();
		if (!checked) {
			logger.warn("Restored backup {} by {} without nginx -t: the nginx executable is not set", bak.getId(), adminName);
			notices.add(m.get("bakStr.restoreCheckSkipped"));
		}
		if (!logged) {
			notices.add(m.get("bakStr.restoreLogMissing"));
		}
		return notices.isEmpty() ? renderSuccess() : renderSuccess(String.join(" ", notices));
	}

	/** 對備份內容跑一次 nginx -t；通過回 null，否則回要顯示的錯誤訊息。 */
	private String checkBackup(Bak bak, List<BakSub> subList, String nginxExe) {
		NginxTestResult result;
		try {
			List<String> contents = new ArrayList<>();
			List<String> names = new ArrayList<>();
			for (BakSub sub : subList) {
				contents.add(sub.getContent());
				names.add(sub.getName());
			}
			result = nginxTestService.testRestore(nginxExe, settingService.get("nginxDir"), new ConfPayload(bak.getContent(), contents, names));
		} catch (RuntimeException ex) {
			logger.warn("Restore failed: bak={} stage=check", bak.getId(), ex);
			return m.get("commonStr.errorInfo");
		}
		if (StrUtil.isEmpty(result.cmd())) {
			return m.get("confStr.nginxPathInvalid");
		}
		if (result.timedOut()) {
			return withOutput(m.get("confStr.verifyTimeout"), result.output());
		}
		if (!result.passed()) {
			return withOutput(m.get("bakStr.restoreCheckFail"), result.output());
		}
		return null;
	}

	private static String withOutput(String message, String output) {
		return StrUtil.isEmpty(output) ? message : message + "<br>" + CmdOutputHtml.lines(output);
	}

	static boolean confdBackupable(File confd) {
		if (Files.notExists(confd.toPath(), LinkOption.NOFOLLOW_LINKS)) {
			return true;
		}
		if (Files.isSymbolicLink(confd.toPath()) || !Files.isDirectory(confd.toPath(), LinkOption.NOFOLLOW_LINKS)) {
			return false;
		}
		File[] files = confd.listFiles();
		if (files == null) {
			return false;
		}
		for (File file : files) {
			if (!Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)
					|| !NginxPathGuard.isConfdChild(confd.getParent(), file.getName())) {
				return false;
			}
		}
		return true;
	}

	void writeRestore(File pathFile, Bak bak, List<BakSub> subList) {
		List<ConfDirWriter.Entry> entries = subList.stream()
				.map(sub -> new ConfDirWriter.Entry(sub.getName(), sub.getContent())).toList();
		try {
			confDirWriter.write(pathFile, bak.getContent(), entries);
		} catch (IOException e) {
			throw new IORuntimeException(e);
		}
	}

	private String restoreAdminName() {
		Context ctx = Context.current();
		if (ctx == null) {
			return null;
		}
		if (ctx.session("admin") instanceof Admin admin && StrUtil.isNotBlank(admin.getName())) {
			return admin.getName();
		}
		return ctx.param("adminName");
	}

	@Mapping("del")
	public JsonResult del(String id) {
		bakService.del(id);
		return renderSuccess();
	}

	@Mapping("delAll")
	public JsonResult delAll() {
		bakService.delAll();

		return renderSuccess();
	}

}
