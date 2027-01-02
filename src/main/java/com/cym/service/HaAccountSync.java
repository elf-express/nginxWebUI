package com.cym.service;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.model.Admin;
import com.cym.model.Remote;
import com.cym.service.HaAutoSyncService.SyncResult;
import com.cym.sqlhelper.utils.SqlHelper;
import com.cym.utils.MessageArgs;
import com.cym.utils.MessageUtils;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import cn.hutool.core.util.NumberUtil;
import cn.hutool.core.util.StrUtil;
import cn.hutool.crypto.digest.DigestUtil;

/**
 * 主機把登入帳號與郵件設定送給備機（E-1010）。這兩項存了就生效，不必等套用，所以和 9 類分開送；備機以主機的為準，整份換掉。
 * 送達的內容只記雜湊，和現在的不同就是還沒送到。內容有密碼雜湊、兩步驗證金鑰與郵件密碼，不可以寫進 log、例外訊息或給畫面的原因。
 */
@Component
public class HaAccountSync {
	static final String ACCOUNTS = "accounts";
	static final String MAIL = "mail";
	private static final Map<String, String> PATHS = Map.of(ACCOUNTS, "/adminPage/remote/ha/syncAccounts", MAIL,
			"/adminPage/remote/ha/syncMail");
	private static final Map<String, String> NAMES = Map.of(ACCOUNTS, "remoteStr.haStepAccounts", MAIL, "remoteStr.haStepMail");
	/** 後面接 accounts 或 mail：備機確認收下的那一份的雜湊 */
	private static final String SENT = "ha.sent.";
	/** 登入需要的欄位；API token 與自動登入憑證是各台自己的，不送 */
	private static final Set<String> FIELDS = Set.of("id", "name", "pass", "key", "auth", "type", "api");
	/** 備機要在一次交易裡換掉整份帳號 */
	private static final int READ_TIMEOUT_MILLIS = 15_000;
	private static final ObjectMapper JSON = new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

	@Inject
	SqlHelper sqlHelper;
	@Inject
	SettingService settingService;
	@Inject
	CreditService creditService;
	@Inject
	HaPeerService haPeerService;
	@Inject
	MessageUtils m;

	/** 兩項都送，不論有沒有變更；能不能送由呼叫端先確認 */
	public SyncResult push(Remote peer) {
		return push(peer, true, () -> true);
	}

	/**
	 * 先送帳號，備機確認了才送郵件設定。all 是 false 時只送和上次送達的不同的。每次送出前都問一次 ready，不成立就不送。
	 * 沒有確認時 step 是 accounts 或 mail。
	 */
	SyncResult push(Remote peer, boolean all, BooleanSupplier ready) {
		SyncResult accounts = send(peer, ACCOUNTS, all, ready);
		return accounts.ok() ? send(peer, MAIL, all, ready) : accounts;
	}

	/** 備機的帳號還不是現在這一份；沒有配對時是 false */
	boolean accountsPending() {
		return isPending(ACCOUNTS);
	}

	/** 備機的郵件設定還不是現在這一份；沒有配對時是 false */
	public boolean mailPending() {
		return isPending(MAIL);
	}

	/**
	 * 備機收下主機的全部帳號，取代自己的。整份先驗過，不能用就丟 IllegalArgumentException；寫到一半失敗會全部還原。
	 * 所有帳號的節點授權、API token 與自動登入都會作廢，已刪除或改過密碼的帳號才不能繼續用。
	 */
	public void receiveAccounts(String json) {
		List<Admin> accounts = parse(json);
		creditService.runWithRevocation(() -> replaceAll(accounts));
	}

	/** 備機收下主機的郵件設定；主機沒有的項目也刪掉，其他鍵不理會 */
	public void receiveMail(Map<String, String> mail) {
		Map<String, String> set = new HashMap<>();
		Set<String> remove = new HashSet<>();
		for (String key : HaEnableService.MAIL_KEYS) {
			String value = mail.get(key);
			if (value == null) {
				remove.add(key);
			} else {
				set.put(key, value);
			}
		}
		settingService.applyChanges(set, remove);
	}

	private SyncResult send(Remote peer, String part, boolean all, BooleanSupplier ready) {
		Map<String, Object> form = form(part);
		if (!all && peer != null && mark(peer, form).equals(settingService.get(SENT + part))) {
			return new SyncResult(true, null, null);
		}
		if (peer == null || !ready.getAsBoolean()) {
			return new SyncResult(false, "notReady", null);
		}
		// 先刪掉記錄：備機寫入了但主機沒收到確認時，就算改回原本的內容也要再送
		settingService.remove(SENT + part);
		JsonNode reply = HaSyncService.postPeer(peer, PATHS.get(part), form, READ_TIMEOUT_MILLIS);
		if (reply == null || !reply.path("applied").booleanValue()) {
			return new SyncResult(false, part, MessageArgs.fillArgs(m.get("remoteStr.haApplyPending"), m.get(NAMES.get(part))));
		}
		settingService.set(SENT + part, mark(peer, form));
		return new SyncResult(true, null, null);
	}

	private boolean isPending(String part) {
		Remote peer = haPeerService.peer();
		return peer != null && !mark(peer, form(part)).equals(settingService.get(SENT + part));
	}

	/** 連同是哪一組配對一起算，換了備機就會重送 */
	private static String mark(Remote peer, Map<String, Object> form) {
		ObjectNode content = JSON.createObjectNode();
		form.forEach((key, value) -> content.put(key, (String) value));
		return DigestUtil.sha256Hex(HaPeerService.pairMark(peer) + content);
	}

	/** 鍵的順序固定，同樣的內容才會算出同樣的雜湊 */
	private Map<String, Object> form(String part) {
		if (ACCOUNTS.equals(part)) {
			return Map.of(ACCOUNTS, accounts());
		}
		Map<String, Object> mail = new LinkedHashMap<>();
		for (String key : HaEnableService.MAIL_KEYS) {
			String value = settingService.get(key);
			if (value != null) {
				mail.put(key, value);
			}
		}
		return mail;
	}

	/** 逐欄列出要送的，Admin 之後多了欄位也不會跟著送出去 */
	private String accounts() {
		List<Admin> admins = new ArrayList<>(sqlHelper.findAll(Admin.class));
		admins.sort(Comparator.comparing(Admin::getId));
		ArrayNode list = JSON.createArrayNode();
		for (Admin admin : admins) {
			list.addObject().put("id", admin.getId()).put("name", admin.getName()).put("pass", admin.getPass()).put("key", admin.getKey())
					.put("auth", Boolean.TRUE.equals(admin.getAuth())).put("type", admin.getType())
					.put("api", Boolean.TRUE.equals(admin.getApi()));
		}
		return list.toString();
	}

	/** 在 {@link CreditService#runWithRevocation} 的交易裡執行 */
	private void replaceAll(List<Admin> accounts) {
		Map<String, Admin> old = new HashMap<>();
		sqlHelper.findAll(Admin.class).forEach(admin -> old.put(admin.getId(), admin));
		List<Admin> added = new ArrayList<>();
		for (Admin admin : accounts) {
			Admin before = old.remove(admin.getId());
			if (before == null) {
				added.add(admin);
				continue;
			}
			admin.setCreateTime(before.getCreateTime());
			admin.setUpdateTime(System.currentTimeMillis());
			// 沒有送來的欄位（API token、自動登入憑證）也寫成空的
			sqlHelper.updateAllColumnById(admin);
		}
		old.keySet().forEach(id -> sqlHelper.deleteById(id, Admin.class));
		// 保留主機的 id；insertOrUpdate 會換成新的
		sqlHelper.insertAll(added);
		creditService.revokeAll();
	}

	private static List<Admin> parse(String json) {
		JsonNode list;
		try {
			list = json == null ? null : JSON.readTree(json);
		} catch (JsonProcessingException e) {
			// 原本的例外帶有內容片段，不往外帶
			throw new IllegalArgumentException("accounts are not valid JSON");
		}
		require(list != null && list.isArray(), "accounts are not a list");
		List<Admin> accounts = new ArrayList<>();
		Set<String> ids = new HashSet<>();
		Set<String> names = new HashSet<>();
		boolean hasSuperAdmin = false;
		for (JsonNode node : list) {
			Admin admin = account(node);
			require(ids.add(admin.getId()) && names.add(admin.getName()), "duplicate account");
			hasSuperAdmin |= RemoteService.isSuperAdmin(admin);
			accounts.add(admin);
		}
		// 換掉之後沒有人能管理備機
		require(hasSuperAdmin, "no super administrator");
		return accounts;
	}

	private static Admin account(JsonNode node) {
		Set<String> fields = new HashSet<>();
		node.fieldNames().forEachRemaining(fields::add);
		require(fields.equals(FIELDS), "unexpected account fields");
		String id = node.get("id").textValue();
		// 有的資料庫把 id 當整數排序，不是整數的會讓整張表讀不出來
		require(id != null && id.matches("[0-9]+") && NumberUtil.isLong(id), "invalid account id");
		String name = node.get("name").textValue();
		require(StrUtil.isNotBlank(name), "blank account name");
		require(isTextOrNull(node.get("pass")) && isTextOrNull(node.get("key")) && node.get("auth").isBoolean()
				&& node.get("api").isBoolean() && node.get("type").isInt(), "invalid account field");
		Admin admin = new Admin();
		admin.setId(id);
		admin.setName(name);
		admin.setPass(node.get("pass").textValue());
		admin.setKey(node.get("key").textValue());
		admin.setAuth(node.get("auth").booleanValue());
		admin.setType(node.get("type").intValue());
		admin.setApi(node.get("api").booleanValue());
		return admin;
	}

	private static boolean isTextOrNull(JsonNode node) {
		return node.isTextual() || node.isNull();
	}

	/** message 不可以帶到收到的內容 */
	private static void require(boolean valid, String message) {
		if (!valid) {
			throw new IllegalArgumentException(message);
		}
	}
}
