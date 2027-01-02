package com.cym.controller.adminPage;

import static com.cym.utils.MessageArgs.fillArgs;

import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

import org.noear.solon.annotation.Controller;
import org.noear.solon.annotation.Inject;
import org.noear.solon.annotation.Mapping;
import org.noear.solon.core.handle.Context;
import org.noear.solon.core.handle.ModelAndView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.VersionConfig;
import com.cym.controller.api.NginxApiController;
import com.cym.ext.AsycPack;
import com.cym.ext.AsycPushResult;
import com.cym.ext.HaApplyResult;
import com.cym.ext.HaConfig;
import com.cym.ext.RemoteView;
import com.cym.ext.Tree;
import com.cym.model.Admin;
import com.cym.model.Group;
import com.cym.model.Remote;
import com.cym.service.AsycPackWriteException;
import com.cym.service.ConfService;
import com.cym.service.GroupService;
import com.cym.service.HaService;
import com.cym.service.HaPeerService;
import com.cym.service.HaSyncService;
import com.cym.service.RemoteService;
import com.cym.service.SettingService;
import com.cym.utils.BaseController;
import com.cym.utils.ImportFileGuard;
import com.cym.utils.JsonResult;
import com.cym.utils.MonitorSettingCheck;
import com.cym.utils.NginxPathGuard;
import com.cym.utils.NginxPathGuard.Kind;
import com.cym.utils.NginxUtils;
import com.cym.utils.RemoteAddress;
import com.cym.utils.RemoteCaptchaFetcher;
import com.cym.utils.ServerPackValidator;
import com.cym.utils.SystemTool;
import com.cym.utils.UpstreamPackValidator;
import com.cym.utils.UpstreamPackValidator.Rejection;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.MissingNode;

import cn.hutool.core.codec.Base64;
import cn.hutool.core.io.FileUtil;
import cn.hutool.core.lang.TypeReference;
import cn.hutool.core.util.ReflectUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.http.HtmlUtil;
import cn.hutool.http.HttpRequest;
import cn.hutool.http.HttpResponse;
import cn.hutool.http.HttpUtil;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;

@Controller
@Mapping("/adminPage/remote")
public class RemoteController extends BaseController {
	static final String CODE_ID_SESSION = "remoteCodeId";
	private static final SecureRandom RANDOM = new SecureRandom();
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
	private static final String CERT = "cert";

	/** 要記基準的內容；snapshot（各類的指紋）是空的代表這次不記，certPacked 是憑證目錄都有打包進去 */
	private record Baseline(List<String> categories, String sourceId, Map<String, String> snapshot, boolean certPacked) {
		static final Baseline NONE = new Baseline(List.of(), null, Map.of(), true);
	}

	/** 節點送來的同步欄位；categories 只有封包真的帶了的類別 */
	private record SyncRequest(String syncId, String sourceId, List<String> categories, boolean haApply, String haToken) {
		/** 預設的 toString 會印出 haToken，寫進 log 或例外就外洩 */
		@Override
		public String toString() {
			return "SyncRequest[syncId=" + syncId + ", sourceId=" + sourceId + ", categories=" + categories + ", haApply=" + haApply
					+ ", haToken=***]";
		}
	}

	Logger logger = LoggerFactory.getLogger(this.getClass());
	@Inject
	RemoteService remoteService;
	@Inject
	SettingService settingService;
	@Inject
	ConfService confService;
	@Inject
	HaService haService;
	@Inject
	HaSyncService haSyncService;
	@Inject
	HaPeerService haPeerService;
	@Inject
	GroupService groupService;
	@Inject
	ConfController confController;
	@Inject
	MainController mainController;
	@Inject
	NginxApiController nginxApiController;
	@Inject
	VersionConfig versionConfig;
	@Inject("${server.port}")
	Integer port;

	@Mapping("version")
	public Map<String, Object> version() {
		Map<String, Object> map = new HashMap<>();
		map.put("version", versionConfig.currentVersion);

		if (NginxUtils.isRun()) {
			map.put("nginx", 1);
		} else {
			map.put("nginx", 0);
		}

		return map;
	}

	static final String CONTENT_TIMEOUT_PROPERTY = "nginxwebui.remoteContentTimeoutSeconds";
	static final int DEFAULT_CONTENT_TIMEOUT_SECONDS = 30;

	static int contentTimeoutSeconds() {
		String configured = System.getProperty(CONTENT_TIMEOUT_PROPERTY);
		if (configured != null) {
			try {
				int seconds = Integer.parseInt(configured.trim());
				if (seconds > 0 && seconds <= Integer.MAX_VALUE / 1000) return seconds;
			} catch (NumberFormatException ignored) {
				// Use the default for malformed or overflowing settings.
			}
		}
		return DEFAULT_CONTENT_TIMEOUT_SECONDS;
	}

	@Mapping("pageData")
	public JsonResult pageData() {
		Map<String, Object> data = new LinkedHashMap<>();
		List<String> start = nginxApiController.getNginxStartCmd().getObj();
		List<String> stop = nginxApiController.getNginxStopCmd().getObj();
		data.put("projectVersion", versionConfig.currentVersion);
		data.put("startCmds", start == null ? new ArrayList<>() : start);
		data.put("stopCmds", stop == null ? new ArrayList<>() : stop);
		data.put("superAdmin", RemoteService.isSuperAdmin(getAdmin()));
		return renderSuccess(data);
	}

	@Mapping("")
	public ModelAndView index(ModelAndView modelAndView) {
		modelAndView.view("/adminPage/remote/spa.html");
		return modelAndView;
	}

	@Mapping("allTable")
	public Map<String, Object> allTable(Context context) {
		Admin admin = getAdmin();
		List<Remote> remoteList = new ArrayList<>(remoteService.getRemoteByAdmin(admin));

		for (Remote remote : remoteList) {
			remote.setStatus(0);
			remote.setType(0);
//			remote.setIsParent(true);
			if (remote.getParentId() == null) {
				remote.setParentId("");
			}

			remote.setSelect(false);
			if (context.session("localType").equals("remote")) {
				Remote remoteSession = (Remote) context.session("remote");
				if (remoteSession.getId().equals(remote.getId())) {
					remote.setSelect(true);
				}
			}

			try {
				String json = HttpUtil.post(RemoteService.nodeUrl(remote, "/adminPage/remote/version"),
						RemoteService.creditForm(remote), 1000);
				if (StrUtil.isNotEmpty(json)) {
					Map<String, Object> map = JSONUtil.toBean(json, new TypeReference<Map<String, Object>>() {
					}.getType(), false);

					remote.setStatus(1);
					remote.setVersion((String) map.get("version"));
					remote.setNginx((Integer) map.get("nginx"));
				}
			} catch (Exception e) {
				logger.error(e.getMessage(), e);
			}

		}

		Remote remoteLocal = new Remote();
		remoteLocal.setId("local");
		remoteLocal.setIp("");
		remoteLocal.setProtocol("");
		remoteLocal.setParentId("");
		remoteLocal.setDescr(m.get("remoteStr.local"));
		Map<String, Object> map = version();
		remoteLocal.setVersion((String) map.get("version"));
		remoteLocal.setNginx((Integer) map.get("nginx"));
		remoteLocal.setPort(port);
		remoteLocal.setStatus(1);
		remoteLocal.setType(0);
//		remoteLocal.setIsParent(true);
		remoteLocal.setMonitor(settingService.get("monitorLocal") != null ? Integer.parseInt(settingService.get("monitorLocal")) : 0);
		remoteLocal.setSystem(SystemTool.getSystem());
		remoteLocal.setSelect(false);
		if (context.session("localType").equals("local")) {
			remoteLocal.setSelect(true);
		}

		remoteList.add(0, remoteLocal);

		List<Group> groupList = remoteService.getGroupByAdmin(admin);
		for (Group group : groupList) {
			Remote remoteGroup = new Remote();
			remoteGroup.setDescr(group.getName());
			remoteGroup.setId(group.getId());
			remoteGroup.setParentId(checkParent(group.getParentId(), groupList));
			remoteGroup.setType(1);
//			remoteLocal.setIsParent(false);
			remoteGroup.setIp("");
			remoteGroup.setProtocol("");
			remoteGroup.setVersion("");
			remoteGroup.setSystem("");

			remoteList.add(remoteGroup);
		}

		List<RemoteView> viewList = new ArrayList<>();
		for (Remote remote : remoteList) {
			viewList.add(RemoteView.of(remote));
		}

		Map<String, Object> mapResult = new HashMap<String, Object>();
		mapResult.put("code", 0);
		mapResult.put("data", viewList);

		return mapResult;
	}

	private String checkParent(String parentId, List<Group> groupList) {

		if (parentId == null) {
			return "";
		}

		for (Group group : groupList) {
			if (group.getId().equals(parentId)) {
				return parentId;
			}
		}

		return "";
	}

	@Mapping("addGroupOver")
	public JsonResult addGroupOver(Group group) {
		if (!remoteService.canManageGroups(getAdmin())) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		if (StrUtil.isNotEmpty(group.getParentId()) && StrUtil.isNotEmpty(group.getId()) && group.getId().equals(group.getParentId())) {
			return renderError(m.get("remoteStr.parentGroupMsg"));
		}
		if (StrUtil.isNotEmpty(group.getId()) && StrUtil.isNotEmpty(group.getParentId())
				&& groupService.isSelfOrDescendant(group.getId(), group.getParentId())) {
			return renderError(m.get("remoteStr.parentGroupDescendant"));
		}
		sqlHelper.insertOrUpdate(group);

		return renderSuccess();
	}

	@Mapping("groupDetail")
	public JsonResult groupDetail(String id) {
		if (!remoteService.canReadGroup(getAdmin(), id)) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		return renderSuccess(sqlHelper.findById(id, Group.class));
	}

	@Mapping("delGroup")
	public JsonResult delGroup(String id) {
		if (!remoteService.canManageGroups(getAdmin())) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		groupService.delete(id);
		return renderSuccess();
	}

	@Mapping("getGroupTree")
	public JsonResult getGroupTree() {
		Admin admin = getAdmin();

		List<Tree> treeList = new ArrayList<>();
		Tree tree = new Tree();
		tree.setName(m.get("remoteStr.noGroup"));
		tree.setValue("");
		treeList.add(0, tree);

		List<Group> groups = remoteService.getGroupByAdmin(admin);
		fillTree(admin, groups, treeList);

		return renderSuccess(treeList);
	}

	// null 表示超管不過濾；受限帳號即使沒有指派也會持有空集合。
	private Set<String> assignedGroupIds(Admin admin, List<Group> groups) {
		return RemoteService.isSuperAdmin(admin) ? null
				: groups.stream().map(Group::getId).collect(Collectors.toSet());
	}

	private List<Group> visibleChildren(Set<String> assigned, String parentId) {
		List<Group> children = groupService.getListByParent(parentId);
		if (children.isEmpty() || assigned == null) {
			return children;
		}
		return children.stream().filter(group -> assigned.contains(group.getId())).toList();
	}

	private void fillTree(Admin admin, List<Group> groups, List<Tree> treeList) {
		Set<String> assigned = assignedGroupIds(admin, groups);
		fillGroupTree(groups, treeList, parentId -> visibleChildren(assigned, parentId));
	}

	// AdminController uses the full group tree when assigning permissions.
	public void fillTree(List<Group> groups, List<Tree> treeList) {
		fillGroupTree(groups, treeList, groupService::getListByParent);
	}

	private void fillGroupTree(List<Group> groups, List<Tree> treeList, Function<String, List<Group>> children) {
		for (Group group : groups) {
			if (!hasParentIn(group.getParentId(), groups)) {
				Tree tree = new Tree();
				tree.setName(group.getName());
				tree.setValue(group.getId());

				List<Tree> treeSubList = new ArrayList<>();
				fillGroupTree(children.apply(group.getId()), treeSubList, children);
				tree.setChildren(treeSubList);

				treeList.add(tree);
			}
		}

	}

	private boolean hasParentIn(String parentId, List<Group> groups) {
		for (Group group : groups) {
			if (group.getId().equals(parentId)) {
				return true;
			}
		}
		return false;
	}

	@Mapping("getCmdRemote")
	public JsonResult getCmdRemote() {
		Admin admin = getAdmin();

		List<Group> groups = remoteService.getGroupByAdmin(admin);
		List<Remote> remotes = remoteService.getListByParent(null);

		List<Tree> treeList = new ArrayList<>();
		fillTreeRemote(admin, assignedGroupIds(admin, groups), groups, remotes, treeList);

		Tree tree = new Tree();
		tree.setName(m.get("remoteStr.local"));
		tree.setValue("local");

		treeList.add(0, tree);

		return renderSuccess(treeList);
	}

	private void fillTreeRemote(Admin admin, Set<String> assigned, List<Group> groups,
			List<Remote> remotes, List<Tree> treeList) {
		for (Group group : groups) {
			if (!hasParentIn(group.getParentId(), groups)) {
				Tree tree = new Tree();
				tree.setName(group.getName());
				tree.setValue(group.getId());

				List<Tree> treeSubList = new ArrayList<>();

				fillTreeRemote(admin, assigned, visibleChildren(assigned, group.getId()),
						remoteService.getListByParent(group.getId()), treeSubList);

				tree.setChildren(treeSubList);

				treeList.add(tree);
			}
		}

		for (Remote remote : remotes) {
			if (!remoteService.canAccess(admin, remote, assigned)) {
				continue;
			}
			Tree tree = new Tree();
			tree.setName(fillArgs(m.get("remoteStr.nodeLabel"), remote.getIp(), StrUtil.nullToEmpty(remote.getDescr())));
			tree.setValue(remote.getId());

			treeList.add(tree);
		}

	}

	interface Sleeper {
		void sleep(long millis) throws InterruptedException;
	}

	Sleeper sleeper = Thread::sleep;

	static final List<String> FIXED_CMDS = List.of("check", "replace", "reload");
	static final String START_PREFIX = "startNginx ";
	static final String STOP_PREFIX = "stopNginx ";

	boolean isAllowedCmd(String cmd) {
		if (cmd == null) return false;
		if (FIXED_CMDS.contains(cmd)) return true;

		JsonResult<List<String>> menu;
		if (cmd.startsWith(START_PREFIX)) {
			menu = nginxApiController.getNginxStartCmd();
		} else if (cmd.startsWith(STOP_PREFIX)) {
			menu = nginxApiController.getNginxStopCmd();
		} else {
			return false;
		}
		return menu != null && menu.getObj() != null && menu.getObj().contains(runCmdArgument(cmd));
	}

	static String runCmdArgument(String cmd) {
		if (cmd.startsWith(START_PREFIX)) return cmd.substring(START_PREFIX.length());
		if (cmd.startsWith(STOP_PREFIX)) return cmd.substring(STOP_PREFIX.length());
		return null;
	}

	@Mapping("cmdOver")
	public JsonResult cmdOver(String[] remoteId, String cmd, String interval) {
		if (remoteId == null || remoteId.length == 0) {
			return renderError(m.get("remoteStr.noSelect"));
		}

		if (!isAllowedCmd(cmd)) {
			return renderError(m.get("remoteStr.cmdInvalid"));
		}

		int waitSeconds = 0;
		if ("reload".equals(cmd)) {
			String value = interval == null ? "" : interval.trim();
			if (value.isEmpty()) {
				waitSeconds = 1;
			} else {
				if (!value.matches("[0-9]+")) {
					return renderError(m.get("remoteStr.intervalRange"));
				}
				try {
					waitSeconds = Integer.parseInt(value);
				} catch (NumberFormatException overflow) {
					return renderError(m.get("remoteStr.intervalRange"));
				}
				if (waitSeconds > 60) {
					return renderError(m.get("remoteStr.intervalRange"));
				}
			}
		}

		Admin admin = getAdmin();
		boolean superAdmin = RemoteService.isSuperAdmin(admin);
		for (String id : remoteId) {
			// Local commands run in process and never pass AppFilter's super admin check.
			boolean allowed = "local".equals(id) ? superAdmin
					: remoteService.canAccess(admin, sqlHelper.findById(id, Remote.class));
			if (!allowed) {
				return renderError(m.get("remoteStr.noPermission"));
			}
		}

		StringBuilder rs = new StringBuilder();
		for (String id : remoteId) {
			JsonResult jsonResult = null;
			if (id.equals("local")) {
				if (cmd.contentEquals("check")) {
					jsonResult = confController.checkBase();
				}
				if (cmd.contentEquals("reload")) {
					jsonResult = confController.reload(null, null, null);
				}
				if (cmd.contentEquals("replace")) {
					jsonResult = confController.replace(confController.getReplaceJson(), null);
				}
				if (cmd.startsWith("startNginx") || cmd.startsWith("stopNginx")) {
					jsonResult = confController.runCmd(runCmdArgument(cmd), null);
				}
				rs.append("<span class='blue'>").append(m.get("remoteStr.local")).append("> </span>");
			} else {
				Remote remote = sqlHelper.findById(id, Remote.class);
				rs.append("<span class='blue'>").append(remote.getIp()).append(":").append(remote.getPort()).append("> </span>");

				try {
					String action = "check".equals(cmd) ? "checkBase" : cmd;
					if (cmd.startsWith("startNginx") || cmd.startsWith("stopNginx")) {
						action = "runCmd";
					}

					String url = RemoteService.nodeUrl(remote, "/adminPage/conf/" + action);
					Map<String, Object> map = RemoteService.creditForm(remote);
					if (cmd.startsWith("startNginx") || cmd.startsWith("stopNginx")) {
						map.put("cmd", runCmdArgument(cmd));
					}

					String json = HttpUtil.post(url, map);
					jsonResult = JSONUtil.toBean(json, JsonResult.class);
				} catch (Exception e) {
					logger.error(e.getMessage(), e);
				}
			}

			if (jsonResult != null) {
				if (jsonResult.isSuccess()) {
					rs.append(jsonResult.getObj().toString());
				} else {
					rs.append(jsonResult.getMsg());
				}
			}
			rs.append("<br>");

			if (waitSeconds > 0) {
				try {
					sleeper.sleep(waitSeconds * 1000L);
				} catch (InterruptedException e) {
					logger.error(e.getMessage(), e);
				}
			}
		}

		return renderSuccess(rs.toString());
	}

	@Mapping("asyc")
	public JsonResult asyc(String fromId, String[] remoteId, String[] asycData) {
		if (StrUtil.isEmpty(fromId) || remoteId == null || remoteId.length == 0) {
			return renderError(m.get("remoteStr.noChoice"));
		}

		Admin admin = getAdmin();
		boolean superAdmin = RemoteService.isSuperAdmin(admin);
		Remote remoteFrom = sqlHelper.findById(fromId, Remote.class);
		// A missing source also falls back to the local configuration.
		if (remoteFrom == null && !superAdmin) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		if (remoteFrom != null && !remoteService.canAccess(admin, remoteFrom)) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		Map<String, Remote> authorized = new HashMap<>();
		for (String remoteToId : remoteId) {
			if (remoteToId.equals("local") || remoteToId.equals("本地")) {
				if (!superAdmin) return renderError(m.get("remoteStr.noPermission"));
				continue;
			}
			Remote target = sqlHelper.findById(remoteToId, Remote.class);
			if (!remoteService.canAccess(admin, target)) {
				return renderError(m.get("remoteStr.noPermission"));
			}
			authorized.put(remoteToId, target);
		}

		String json;
		Baseline baseline = Baseline.NONE;
		if (remoteFrom == null) {
			// 本地。指紋和送出的內容取自同一個封包，打包後再改的資料才會被判斷為有差異
			AsycPack pack = confService.getAsycPack(asycData);
			if (!authorized.isEmpty()) baseline = prepareBaseline(pack, HaSyncService.expand(asycData));
			json = JSONUtil.toJsonPrettyStr(pack);
		} else {
			// 远程
			json = fetchRemoteAsycPack(remoteFrom, asycData);
			if (json == null) {
				return renderError(m.get("remoteStr.asycFail"));
			}
		}

		String adminName = admin.getName();

		List<Map<String, Object>> failed = new ArrayList<>();
		List<String> addresses = new ArrayList<>();
		String localFailure = null;
		for (String remoteToId : remoteId) {
			if (remoteToId.equals("local") || remoteToId.equals("本地")) {
				JsonResult<?> local = receiveAsycPack(json, false);
				if (!local.isSuccess()) {
					localFailure = fillArgs(m.get("remoteStr.asycLocalFail"), HtmlUtil.escape(local.getMsg()));
				}
				continue;
			}

			// Targets can be deleted or moved while the source or earlier targets are busy.
			Remote current = sqlHelper.findById(remoteToId, Remote.class);
			boolean accessible = current != null && remoteService.canAccess(admin, current);
			String reason = accessible ? pushAndCommit(current, json, adminName, baseline) : "";
			if (reason == null) continue;

			Remote target = accessible ? current : authorized.get(remoteToId);
			Map<String, Object> node = new LinkedHashMap<>();
			node.put("id", target.getId());
			node.put("ip", target.getIp());
			node.put("port", target.getPort());
			node.put("descr", target.getDescr());
			failed.add(node);
			// The legacy alert renders HTML. Escape the address and receiver message together.
			String address = target.getIp() + ":" + target.getPort();
			addresses.add(HtmlUtil.escape(reason.isEmpty() ? address : address + " (" + reason + ")"));
		}
		if (localFailure == null && failed.isEmpty()) return renderSuccess();

		List<String> errors = new ArrayList<>();
		if (localFailure != null) errors.add(localFailure);
		if (!failed.isEmpty()) errors.add(fillArgs(m.get("remoteStr.asycPartialFail"), String.join(", ", addresses)));
		JsonResult result = renderError(String.join(" ", errors));
		result.setObj(Map.of("failed", failed));
		return result;
	}

	private Baseline prepareBaseline(AsycPack pack, List<String> categories) {
		if (categories.isEmpty()) return Baseline.NONE;
		try {
			Map<String, String> snapshot = haSyncService.fingerprints(pack, categories);
			return new Baseline(categories, haSyncService.ensureNodeId(), snapshot,
					!categories.contains(CERT) || haSyncService.certFilesPacked(pack));
		} catch (Exception e) {
			// 記不了基準也照樣同步；例外訊息可能帶到資料內容，只記類別名
			logger.warn("Sync baseline not prepared ({})", e.getClass().getSimpleName());
			return new Baseline(categories, null, Map.of(), false);
		}
	}

	/**
	 * 推送給一個節點，對方確認收到同一個編號與同一組類別才記下它的基準；回傳值同 {@link #pushAsycPack}。
	 * 配對的備機還要確認套用成功，否則不記基準、這幾類記成待套用，這個節點算失敗。
	 * snapshot 是空的時候只做普通推送：來源是別的節點（categories 也是空的），或指紋、識別準備失敗。
	 */
	private String pushAndCommit(Remote remoteTo, String json, String adminName, Baseline baseline) {
		List<String> categories = baseline.categories();
		Map<String, String> snapshot = baseline.snapshot();
		boolean haApply = !categories.isEmpty() && haSyncService.isPairedBackup(remoteTo.getId());
		if (snapshot.isEmpty() && !haApply) return pushAsycPack(remoteTo, json, adminName);
		String syncId = UUID.randomUUID().toString();
		Map<String, String> extra = new HashMap<>();
		if (!snapshot.isEmpty()) {
			extra.put("syncId", syncId);
			extra.put("syncCategories", String.join(",", categories));
			extra.put("sourceId", baseline.sourceId());
			if (haApply) {
				extra.put("haApply", "true");
				extra.put("haToken", haSyncService.haToken(syncId));
			}
		}
		AsycPushResult result = pushAsycPackResult(remoteTo, json, adminName, extra);
		HaApplyResult apply = result.apply();
		boolean confirmed = result.ok() && syncId.equals(result.syncId()) && sameCategories(categories, result.categories())
				&& (!haApply || apply != null && apply.ok());
		// 憑證檔沒有完整送出，或對方沒有確認已經換掉時，cert 不能記成同步過
		boolean certUnconfirmed = categories.contains(CERT) && !(baseline.certPacked() && Boolean.TRUE.equals(result.filesOk()));
		boolean saved = false;
		try {
			if (confirmed) {
				recordConfirmed(remoteTo.getId(), syncId, snapshot, haApply, certUnconfirmed);
			} else if (haApply) {
				haSyncService.markFailed(remoteTo.getId(), categories);
			}
			saved = true;
		} catch (Exception e) {
			// 對方已經寫入；基準沒更新，之後只會判斷成有差異
			logger.warn("Sync baseline of node {} not saved ({})", remoteTo.getId(), e.getClass().getSimpleName());
		}
		if (!result.ok()) return result.reason();
		if (!haApply) return null;
		if (confirmed && saved && !certUnconfirmed) return null;
		String detail = m.get("remoteStr.haUnknown");
		if (confirmed && certUnconfirmed) {
			detail = m.get("remoteStr.haFiles");
		} else if (apply != null && !apply.ok() && StrUtil.isNotBlank(apply.reason())) {
			detail = apply.reason();
		}
		return fillArgs(m.get("remoteStr.haSyncReason"), detail);
	}

	private void recordConfirmed(String remoteId, String syncId, Map<String, String> snapshot, boolean haApply, boolean certUnconfirmed) {
		Map<String, String> synced = new LinkedHashMap<>(snapshot);
		if (certUnconfirmed) synced.remove(CERT);
		if (haApply && certUnconfirmed) haSyncService.markFailed(remoteId, List.of(CERT));
		haSyncService.commitSource(remoteId, syncId, synced);
		if (haApply) {
			haSyncService.clearPending(remoteId, List.copyOf(synced.keySet()));
		} else {
			haSyncService.markResynced(remoteId, List.copyOf(synced.keySet()));
		}
	}

	/** 不看順序；多一類、少一類或有重複都算不同 */
	private static boolean sameCategories(List<String> sent, List<String> echoed) {
		return echoed != null && echoed.size() == sent.size() && Set.copyOf(sent).equals(Set.copyOf(echoed));
	}

	/** Returns null on success, otherwise a receiver reason or an empty string. */
	String pushAsycPack(Remote remoteTo, String json, String adminName) {
		return pushAsycPackResult(remoteTo, json, adminName, Map.of()).reason();
	}

	/** 推送同步封包並讀回執，extra 是另外帶給 setAsycPack 的表單欄位 */
	public AsycPushResult pushAsycPackResult(Remote remoteTo, String json, String adminName, Map<String, String> extra) {
		String versionUrl = RemoteService.nodeUrl(remoteTo, "/adminPage/remote/version");
		try {
			Map<String, Object> form = HaPeerService.form(remoteTo, Map.of());
			try (HttpResponse version = HttpRequest.post(versionUrl).form(form).timeout(1000).execute()) {
				if (!version.isOk() || StrUtil.isEmpty(version.body())) return AsycPushResult.failed();
			}

			form.putAll(extra);
			form.put("adminName", adminName);
			form.put("json", json);
			String url = RemoteService.nodeUrl(remoteTo, "/adminPage/remote/setAsycPack");
			try (HttpResponse response = HttpRequest.post(url).form(form).execute()) {
				if (!response.isOk()) return AsycPushResult.failed();
				String body = response.body();
				if (!JSONUtil.isTypeJSONObject(body)) return AsycPushResult.failed();
				JSONObject result = JSONUtil.parseObj(body);
				boolean ok = Boolean.TRUE.equals(result.get("success"));
				String reason = ok ? null : result.get("msg") instanceof String msg ? shorten(msg) : "";
				JsonNode receipt = receipt(body);
				JsonNode filesOk = receipt.path("filesOk");
				return new AsycPushResult(ok, reason, receipt.path("syncId").textValue(), textList(receipt.path("categories")),
						applyResult(receipt.path("apply")), filesOk.isBoolean() ? filesOk.booleanValue() : null);
			}
		} catch (Exception e) {
			logger.warn("Sync to node {} failed ({})", remoteTo.getId(), e.getClass().getSimpleName());
			return AsycPushResult.failed();
		}
	}

	private static String shorten(String reason) {
		return reason.codePointCount(0, reason.length()) > 200
				? reason.substring(0, reason.offsetByCodePoints(0, 200)) : reason;
	}

	/** 回應的 obj。不用 hutool：它對型別與不合格的 JSON 很寬鬆。讀不懂時當成沒有回執，不影響成功與否 */
	private static JsonNode receipt(String body) {
		try {
			return JSON.readTree(body).path("obj");
		} catch (Exception e) {
			return MissingNode.getInstance();
		}
	}

	/** 不是清單，或有任何一項不是字串，回 null */
	private static List<String> textList(JsonNode node) {
		if (!node.isArray()) return null;
		List<String> values = new ArrayList<>();
		for (JsonNode item : node) {
			if (!item.isTextual()) return null;
			values.add(item.textValue());
		}
		return values;
	}

	/** ok 與 unknown 一定要有；任一欄型別不對就回 null，不會被當成套用成功 */
	private static HaApplyResult applyResult(JsonNode node) {
		JsonNode step = node.path("step");
		JsonNode reason = node.path("reason");
		if (!node.path("ok").isBoolean() || !node.path("unknown").isBoolean() || !isTextOrAbsent(step) || !isTextOrAbsent(reason)) {
			return null;
		}
		return new HaApplyResult(node.path("ok").booleanValue(), step.textValue(), node.path("unknown").booleanValue(),
				reason.isTextual() ? shorten(reason.textValue()) : null);
	}

	private static boolean isTextOrAbsent(JsonNode node) {
		return node.isTextual() || node.isNull() || node.isMissingNode();
	}

	@Mapping("getAsycPack")
	public String getAsycPack(String[] asycData) {
		if (!RemoteService.isSuperAdmin(getAdmin())) {
			return JSONUtil.toJsonStr(renderError(m.get("remoteStr.noPermission")));
		}
		AsycPack asycPack = confService.getAsycPack(asycData);

		return JSONUtil.toJsonPrettyStr(asycPack);
	}

	/**
	 * 以 POST 向來源節點取同步資料（新版節點的 getAsycPack 只收 POST，E-161）。
	 * 連線失敗、HTTP 非 2xx、回傳錯誤 JSON 或沒有任何同步欄位時回 null。
	 */
	String fetchRemoteAsycPack(Remote remoteFrom, String[] asycData) {
		String url = remoteFrom.getProtocol() + "://" + remoteFrom.getIp() + ":" + remoteFrom.getPort() + "/adminPage/remote/getAsycPack";
		Map<String, Object> form = new HashMap<>();
		form.put("creditKey", remoteFrom.getCreditKey());
		form.put("asycData", asycData == null ? "" : StrUtil.join(",", Arrays.asList(asycData)));

		try (HttpResponse response = HttpRequest.post(url).form(form).timeout(1000).execute()) {
			if (!response.isOk()) {
				logger.warn("getAsycPack from {} returned HTTP {}", url, response.getStatus());
				return null;
			}
			String body = response.body();
			return isAsycPack(body) ? body : null;
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			return null;
		}
	}

	/** 是否為含至少一個同步欄位的 AsycPack JSON；後台錯誤回應（含 success 欄位）不算 */
	static boolean isAsycPack(String json) {
		if (!JSONUtil.isTypeJSONObject(json)) {
			return false;
		}
		JSONObject obj = JSONUtil.parseObj(json);
		if (obj.containsKey("success")) {
			return false;
		}
		for (Field field : ReflectUtil.getFields(AsycPack.class)) {
			if (obj.get(field.getName()) != null) {
				return true;
			}
		}
		return false;
	}

	@Mapping("setAsycPack")
	public JsonResult setAsycPack(String json, String adminName) {
		return receiveAsycPack(json, true);
	}

	/** fromNode：由別的節點經 HTTP 送來才讀同步欄位；asyc 寫本機時，請求上的同名參數不算 */
	private JsonResult receiveAsycPack(String json, boolean fromNode) {
		boolean superAdmin = RemoteService.isSuperAdmin(getAdmin());
		if (!superAdmin && !(fromNode && haPeerService.isPeerCall(Context.current()))) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		String operator = superAdmin ? null : HaPeerService.OPERATOR;
		if (StrUtil.isBlank(json)) return renderError(m.get("commonStr.errorInfo"));
		AsycPack pack;
		try {
			JSONObject raw = JSONUtil.parseObj(json);
			Rejection invalid = UpstreamPackValidator.checkRaw(raw);
			if (invalid != null) return renderError(UpstreamPackValidator.message(m, invalid));
			invalid = ServerPackValidator.checkRaw(raw);
			if (invalid != null) return renderError(ServerPackValidator.message(m, invalid));
			pack = JSONUtil.toBean(raw, AsycPack.class);
		} catch (RuntimeException e) {
			return renderError(m.get("commonStr.errorInfo"));
		}
		Rejection invalid = UpstreamPackValidator.checkBeans(pack);
		if (invalid != null) return renderError(UpstreamPackValidator.message(m, invalid));
		Rejection file = ImportFileGuard.check(homeConfig.home, pack);
		if (file != null) return renderError(ImportFileGuard.message(m, file));
		invalid = ServerPackValidator.checkBeans(homeConfig.home, pack);
		if (invalid != null) return renderError(ServerPackValidator.message(m, invalid));
		SyncRequest request = fromNode ? syncRequest(pack) : null;
		return haSyncService.exclusively(() -> {
			try {
				confService.setAsycPack(pack);
			} catch (AsycPackWriteException e) {
				if (request != null) markWriteFailed(request);
				return renderError(fillArgs(m.get("exportStr.packWriteFail"), e.getSegment()));
			}
			return request == null ? renderSuccess() : commitReceived(pack, request, operator);
		});
	}

	/** 沒帶同步欄位（舊版來源）、格式不合，或封包沒有帶任何一類時回 null，照舊只寫入 */
	private static SyncRequest syncRequest(AsycPack pack) {
		Context ctx = Context.current();
		String syncId = ctx.param("syncId");
		String sourceId = ctx.param("sourceId");
		String names = ctx.param("syncCategories");
		if (!HaSyncService.isValidId(syncId) || !HaSyncService.isValidId(sourceId) || names == null) return null;
		// 少回的類別會讓來源核對不符，不記這次的基準
		List<String> categories = HaSyncService.present(pack, HaSyncService.expand(names.split(",")));
		return categories.isEmpty() ? null
				: new SyncRequest(syncId, sourceId, categories, "true".equals(ctx.param("haApply")), ctx.param("haToken"));
	}

	private boolean isFromPairedMaster(SyncRequest request) {
		return request.haApply() && haSyncService.isFromPairedMaster(request.sourceId(), request.syncId(), request.haToken());
	}

	/** 剛寫入的各類指紋；算不出來回 null：照樣要套用，只是記不了基準 */
	private Map<String, String> writtenFingerprints(SyncRequest request) {
		try {
			return haSyncService.fingerprints(request.categories());
		} catch (Exception e) {
			logger.warn("Sync baseline from node {} not prepared ({})", request.sourceId(), e.getClass().getSimpleName());
			return null;
		}
	}

	/** 前面的類別可能已經換掉了，所以備機這端也要記；記不了時仍回原本的錯誤 */
	private void markWriteFailed(SyncRequest request) {
		try {
			if (isFromPairedMaster(request)) haSyncService.markFailed(request.sourceId(), request.categories());
		} catch (Exception e) {
			logger.warn("Failed write from node {} not marked ({})", request.sourceId(), e.getClass().getSimpleName());
		}
	}

	/**
	 * 寫入完成後記下本機的基準並回傳編號。
	 * operator 是沒有帳號的主備呼叫用的操作人。配對的主機要求套用時，套用成功才記；套用失敗仍回 success（資料已經寫入），結果放在 obj.apply。
	 */
	private JsonResult commitReceived(AsycPack pack, SyncRequest request, String operator) {
		String syncId = request.syncId();
		String sourceId = request.sourceId();
		List<String> categories = request.categories();
		Boolean filesOk = categories.contains(CERT) ? haSyncService.certFilesMatch(pack) : null;
		HaApplyResult apply = null;
		boolean saved = false;
		try {
			if (isFromPairedMaster(request)) {
				// 套用要等 nginx，途中備機的資料可能又被改，所以指紋先取好
				Map<String, String> snapshot = writtenFingerprints(request);
				apply = Boolean.FALSE.equals(filesOk) ? new HaApplyResult(false, "files", false, m.get("remoteStr.haFiles"))
						: haSyncService.applyLocal(operator);
				if (!apply.ok()) {
					haSyncService.markFailed(sourceId, categories);
				} else if (snapshot != null) {
					haSyncService.commitSelf(syncId, snapshot);
					haSyncService.clearPending(sourceId, categories);
				}
				saved = snapshot != null;
			} else {
				List<String> synced = Boolean.FALSE.equals(filesOk) ? categories.stream().filter(name -> !CERT.equals(name)).toList()
						: categories;
				if (Boolean.FALSE.equals(filesOk)) haSyncService.forgetSelf(CERT);
				haSyncService.commitSelf(syncId, synced);
				// 自稱是配對的主機卻驗不過：可能是別人冒用識別，不動原配對那一組
				if (!request.haApply() || !haSyncService.isPeerNode(sourceId)) haSyncService.markResynced(sourceId, synced);
				saved = true;
			}
		} catch (Exception e) {
			// 資料已經寫入，仍回成功；不回編號，來源就不會提交基準。有套用過時結果還是要讓主機知道
			logger.warn("Sync baseline from node {} not saved ({})", sourceId, e.getClass().getSimpleName());
			if (apply == null) return renderSuccess();
		}
		Map<String, Object> receipt = new LinkedHashMap<>();
		if (saved) receipt.put("syncId", syncId);
		receipt.put("categories", categories);
		receipt.put("apply", apply == null ? null : apply.toMap());
		receipt.put("filesOk", filesOk);
		return renderSuccess(receipt);
	}

	static String rawPort(Remote remote) {
		Context ctx = Context.current();
		String value = ctx == null ? null : ctx.param("port");
		if (value != null) return value;
		return remote.getPort() == null ? null : remote.getPort().toString();
	}

	JsonResult checkAddress(Remote remote, String rawPort) {
		if (remote.getIp() == null || remote.getIp().trim().isEmpty() || rawPort == null || rawPort.trim().isEmpty()) {
			return renderError(m.get("remoteStr.notFill"));
		}
		String host = RemoteAddress.normalizeHost(remote.getIp());
		if (host == null) return renderError(m.get("remoteStr.ipInvalid"));
		if (!RemoteAddress.isValidPort(rawPort)) return renderError(m.get("remoteStr.portInvalid"));
		remote.setIp(host);
		remote.setPort(Integer.valueOf(rawPort.trim()));
		return null;
	}

	String postToRemote(String url, Map<String, Object> form, int timeoutMs) {
		return HttpUtil.post(url, form, timeoutMs);
	}

	// Bind the port as text so malformed input reaches the same validation as an absent value.
	private Remote remoteForm(String id, String descr, String protocol, String parentId, String ip,
			String port, String name, String pass, Integer monitor) {
		Remote remote = new Remote();
		remote.setId(id);
		remote.setDescr(descr);
		remote.setProtocol(protocol);
		remote.setParentId(parentId);
		remote.setIp(ip);
		if (RemoteAddress.isValidPort(port)) remote.setPort(Integer.valueOf(port.trim()));
		remote.setName(name);
		remote.setPass(pass);
		remote.setMonitor(monitor);
		return remote;
	}

	@Mapping("addOver")
	public JsonResult addOver(String id, String descr, String protocol, String parentId, String ip, String port,
			String name, String pass, Integer monitor, String code, String auth) {
		return addOver(remoteForm(id, descr, protocol, parentId, ip, port, name, pass, monitor), code, auth);
	}

	private JsonResult checkNodePermission(Admin admin, Remote remote) {
		if (StrUtil.isNotEmpty(remote.getId())) {
			Remote stored = sqlHelper.findById(remote.getId(), Remote.class);
			if (stored != null && !remoteService.canAccess(admin, stored)) {
				return renderError(m.get("remoteStr.noPermission"));
			}
		}
		if (!remoteService.canAccess(admin, remote)) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		return null;
	}

	public JsonResult addOver(Remote remote, String code, String auth) {
		JsonResult error = checkAddress(remote, rawPort(remote));
		if (error != null) return error;

		error = checkNodePermission(getAdmin(), remote);
		if (error != null) return error;

		if (remoteService.hasSame(remote)) {
			return renderError(m.get("remoteStr.sameIp"));
		}

		String codeId = Context.current().session(CODE_ID_SESSION, String.class);
		if (codeId == null) {
			remoteService.getCreditKey(remote, code, auth);
		} else {
			remoteService.getCreditKey(remote, code, auth, codeId);
		}

		if (StrUtil.isNotEmpty(remote.getCreditKey())) {
			remote.setPass("");
			sqlHelper.insertOrUpdate(remote);
			return renderSuccess();
		} else {
			return renderError(m.get("remoteStr.noAuth"));
		}

	}

	@Mapping("getAuth")
	public JsonResult getAuth(String id, String descr, String protocol, String parentId, String ip, String port,
			String name, String pass, String code) {
		return getAuth(remoteForm(id, descr, protocol, parentId, ip, port, name, pass, null), code);
	}

	public JsonResult getAuth(Remote remote, String code) {
		JsonResult error = checkAddress(remote, rawPort(remote));
		if (error != null) return error;
		error = checkNodePermission(getAdmin(), remote);
		if (error != null) return error;

		try {
			Map<String, Object> map = new HashMap<>();
			map.put("name", Base64.encode(Base64.encode(remote.getName())));
			map.put("pass", Base64.encode(Base64.encode(remote.getPass())));
			map.put("code", Base64.encode(Base64.encode(StrUtil.nullToEmpty(code))));
			map.put("remote", 1);
			String codeId = Context.current().session(CODE_ID_SESSION, String.class);
			if (codeId != null) {
				map.put("codeId", codeId);
			}

			String rs = postToRemote(remote.getProtocol() + "://" + remote.getIp() + ":" + remote.getPort() + "/adminPage/login/getAuth", map, 3000);

			if (StrUtil.isNotEmpty(rs)) {
				JsonResult jsonResult = JSONUtil.toBean(rs, JsonResult.class);
				if (jsonResult.isSuccess()) {
					return renderSuccess(jsonResult.getObj());
				} else {
					return renderError(jsonResult.getMsg());
				}
			} else {
				return renderError(m.get("remoteStr.noAuth"));
			}
		} catch (Exception e) {
			logger.error(e.getMessage(), e);
			return renderError(m.get("remoteStr.noAuth"));
		}
	}

	@Mapping("detail")
	public JsonResult detail(String id) {
		Remote remote = sqlHelper.findById(id, Remote.class);
		if (!remoteService.canAccess(getAdmin(), remote)) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		return renderSuccess(RemoteView.of(remote));
	}

	@Mapping("del")
	public JsonResult del(String id) {
		Remote remote = sqlHelper.findById(id, Remote.class);
		if (!remoteService.canAccess(getAdmin(), remote)) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		// 之後都用資料列自己的 id：資料庫比對時可能忽略尾端空白，直接比輸入的 id 會漏掉
		String nodeId = remote.getId();
		// 刪掉配對的備機就沒有辦法請它放掉 VIP
		HaConfig config = haService.load();
		if (config != null && nodeId.equals(config.peerId())) {
			return renderError(m.get("remoteStr.haBlocked"));
		}
		sqlHelper.deleteById(nodeId, Remote.class);
		Context ctx = Context.current();
		if ("remote".equals(ctx.session("localType")) && ctx.session("remote") instanceof Remote current
				&& nodeId.equals(current.getId())) {
			ctx.sessionSet("localType", "local");
			ctx.sessionRemove("remote");
		}

		return renderSuccess();
	}

	@Mapping("content")
	public JsonResult content(String id) {

		Remote remote = sqlHelper.findById(id, Remote.class);
		if (!remoteService.canAccess(getAdmin(), remote)) {
			return renderError(m.get("remoteStr.noPermission"));
		}

		String address = remote.getIp() + ":" + remote.getPort();
		String url = RemoteService.nodeUrl(remote, "/adminPage/remote/readContent");
		try (HttpResponse response = HttpRequest.post(url).form(RemoteService.creditForm(remote))
				.timeout(contentTimeoutSeconds() * 1000).execute()) {
			return renderSuccess(response.body());
		} catch (RuntimeException ex) {
			return renderError(m.get("remoteStr.contentTimeout").replace("{0}", HtmlUtil.escape(address)));
		}
	}

	@Mapping("readContent")
	public String readContent() {

		String nginxPath = NginxPathGuard.check(Kind.CONF, settingService.get("nginxPath")).orElse(null);

		if (nginxPath != null && FileUtil.exist(nginxPath)) {
			return FileUtil.readString(nginxPath, StandardCharsets.UTF_8);
		} else {
			return m.get("remoteStr.noFile");
		}

	}

	String probeVersion(Remote remote) {
		String url = remote.getProtocol() + "://" + remote.getIp() + ":" + remote.getPort() + "/adminPage/remote/version";
		try {
			String body = postToRemote(url, Map.of("creditKey", remote.getCreditKey()), 1000);
			var version = JSON.readTree(body).path("version");
			return version.isTextual() && !version.textValue().isBlank() ? version.textValue() : null;
		} catch (Exception e) {
			return null;
		}
	}

	@Mapping("change")
	public JsonResult change(String id, Context context) {
		Remote remote = sqlHelper.findById(id, Remote.class);

		if (remote == null) {
			context.sessionSet("localType", "local");
			context.sessionRemove("remote");
		} else {
			if (!remoteService.canAccess(getAdmin(), remote)) {
				return renderError(m.get("remoteStr.noPermission"));
			}
			String version = probeVersion(remote);
			if (version == null) {
				return renderError(m.get("remoteStr.changeOffline"));
			}
			if (!version.equals(versionConfig.currentVersion)) {
				// The legacy switch dialog renders the message as HTML.
				return renderError(fillArgs(m.get("remoteStr.changeVersionDiff"), HtmlUtil.escape(version), versionConfig.currentVersion));
			}
			context.sessionSet("localType", "remote");
			context.sessionSet("remote", remote);
		}

		return renderSuccess();
	}

	@Mapping("nginxStatus")
	public JsonResult nginxStatus() {
		if (!RemoteService.isSuperAdmin(getAdmin())) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		Map<String, String> map = new HashMap<>();
		map.put("mail", settingService.get("mail"));

		String nginxMonitor = settingService.get("nginxMonitor");
		map.put("nginxMonitor", nginxMonitor != null ? nginxMonitor : "false");

		return renderSuccess(map);
	}

	@Mapping("nginxOver")
	public JsonResult nginxOver(String mail, String nginxMonitor) {
		if (!RemoteService.isSuperAdmin(getAdmin())) {
			return renderError(m.get("remoteStr.noPermission"));
		}
		String errorKey = MonitorSettingCheck.errorKey(mail, nginxMonitor);
		if (errorKey != null) {
			return renderError(m.get(errorKey));
		}
		settingService.set("mail", MonitorSettingCheck.normalize(mail));
		settingService.set("nginxMonitor", nginxMonitor);

		return renderSuccess();
	}

	@Mapping("setMonitor")
	public JsonResult setMonitor(String id, Integer monitor) {
		if (!"local".equals(id)) {
			if (!remoteService.canAccess(getAdmin(), sqlHelper.findById(id, Remote.class))) {
				return renderError(m.get("remoteStr.noPermission"));
			}
			Remote remote = new Remote();
			remote.setId(id);
			remote.setMonitor(monitor);
			sqlHelper.updateById(remote);
		} else {
			if (!RemoteService.isSuperAdmin(getAdmin())) {
				return renderError(m.get("remoteStr.noPermission"));
			}
			settingService.set("monitorLocal", monitor.toString());
		}

		return renderSuccess();
	}

	static String newCodeId() {
		byte[] bytes = new byte[16];
		RANDOM.nextBytes(bytes);
		return HexFormat.of().formatHex(bytes);
	}

	/** 新增／編輯遠端節點時代為讀取對方的驗證碼圖片；限制見 RemoteCaptchaFetcher */
	@Mapping("/src")
	public void src(String url) throws Exception {
		Context ctx = Context.current();
		String codeId = newCodeId();
		ctx.sessionSet(CODE_ID_SESSION, codeId);
		RemoteCaptchaFetcher.Image image = RemoteCaptchaFetcher.fetch(url, codeId);
		if (image == null) {
			logger.warn("remote/src rejected url: {}", StrUtil.maxLength(StrUtil.nullToEmpty(url), 200));
			ctx.status(400);
			return;
		}
		ctx.contentType(image.contentType());
		ctx.headerSet("Cache-Control", "no-cache");
		ctx.headerSet("X-Content-Type-Options", "nosniff");
		ctx.output(image.body());
	}
}
