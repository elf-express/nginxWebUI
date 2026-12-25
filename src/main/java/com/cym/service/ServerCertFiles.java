package com.cym.service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.cym.config.HomeConfig;
import com.cym.model.Server;
import com.cym.utils.MessageUtils;
import com.cym.utils.PemFileCheck;
import com.cym.utils.PemFileCheck.Kind;
import com.cym.utils.PemFileCheck.Result;
import com.cym.utils.ToolUtils;

import cn.hutool.core.util.StrUtil;

/**
 * E-630：反向代理站台 {@code pem}／{@code key} 的上傳代號與既有檔案處理。
 * <p>
 * 後台與對外 API 共用同一套判斷：{@link #check} 只判斷；後台再依序 {@link #install}、
 * 寫入成功後 {@link #commit}、寫入失敗時 {@link #rollback}。日誌與錯誤訊息不印路徑與內容。
 * </p>
 */
@Component
public class ServerCertFiles {
	private static final Logger logger = LoggerFactory.getLogger(ServerCertFiles.class);

	@Inject
	UploadTicketService uploadTicketService;
	@Inject
	HomeConfig homeConfig;

	/** 判斷結果；通過時帶著待搬清單與換好的路徑 */
	public static final class Plan {
		private String errorKey;
		private String errorField;
		private String pem;
		private String key;
		/** 待搬（尚未搬）與已搬的項目，依 pem、key 順序 */
		private final List<Item> items = new ArrayList<>();

		/** null 表示通過 */
		public String errorKey() {
			return errorKey;
		}

		/** 只有欄位規則錯誤時是 {@code pem} 或 {@code key} */
		public String errorField() {
			return errorField;
		}

		public String message(MessageUtils m) {
			return errorField == null ? m.get(errorKey) : m.get(errorKey) + " " + errorField;
		}

		public String pem() {
			return pem;
		}

		public String key() {
			return key;
		}
	}

	private static final class Item {
		final Path from;
		final Path to;
		final String ticket;
		boolean moved;

		Item(Path from, Path to, String ticket) {
			this.from = from;
			this.to = to;
			this.ticket = ticket;
		}
	}

	/**
	 * @param existing       資料庫現有的那一筆，新增時為 null
	 * @param ticketsAllowed 後台為 true；對外 API 為 false（代號形狀的路徑一律拒絕）
	 */
	public Plan check(String pem, String key, Server existing, boolean ticketsAllowed) {
		Plan plan = new Plan();
		plan.pem = pem;
		plan.key = key;

		if (uploadTicketService.isTicketShaped(pem) && uploadTicketService.isTicketShaped(key) && Objects.equals(pem, key)) {
			return fail(plan, "certStr.uploadInvalid", null);
		}

		Path[] sources = new Path[2];
		String[] values = { pem, key };
		String[] fields = { "pem", "key" };
		Kind[] kinds = { Kind.CERTIFICATE, Kind.PRIVATE_KEY };
		String[] currents = { existing == null ? null : existing.getPem(), existing == null ? null : existing.getKey() };

		for (int i = 0; i < 2; i++) {
			String value = values[i];
			if (StrUtil.isEmpty(value)) {
				continue;
			}
			if (uploadTicketService.isTicketShaped(value)) {
				if (!ticketsAllowed || !uploadTicketService.isValid(value)) {
					return fail(plan, "certStr.uploadInvalid", null);
				}
				String name = Paths.get(value).getFileName().toString();
				if (!ToolUtils.handlePath(name).equals(name) || hasForbiddenChar(name)) {
					return fail(plan, "serverStr.invalidField", fields[i]);
				}
				if (PemFileCheck.inspect(value, kinds[i]) != Result.VALID) {
					return fail(plan, "serverStr.certFileInvalid", null);
				}
				sources[i] = Paths.get(value);
				continue;
			}
			if (Objects.equals(value, currents[i])) {
				continue;
			}
			if (PemFileCheck.inspect(value, kinds[i]) == Result.INVALID) {
				return fail(plan, "serverStr.certFileInvalid", null);
			}
		}

		// 全部通過後才分配目的地：先 pem 後 key
		Path dir = Paths.get(homeConfig.home + "cert/");
		List<Path> taken = new ArrayList<>();
		for (int i = 0; i < 2; i++) {
			if (sources[i] == null) {
				continue;
			}
			Path to = dir.resolve(sources[i].getFileName().toString());
			while (Files.exists(to, LinkOption.NOFOLLOW_LINKS) || taken.contains(to)) {
				to = dir.resolve(to.getFileName().toString() + "_1");
			}
			taken.add(to);
			plan.items.add(new Item(sources[i], to, values[i]));
			String stored = to.toString().replace("\\", "/");
			if (i == 0) {
				plan.pem = stored;
			} else {
				plan.key = stored;
			}
		}
		return plan;
	}

	/** 把代號檔搬到目的地；中途失敗時把已搬的搬回再丟 {@link IOException} */
	public void install(Plan plan) throws IOException {
		if (plan.items.isEmpty()) {
			return;
		}
		try {
			Files.createDirectories(plan.items.get(0).to.getParent());
			for (Item item : plan.items) {
				move(item.from, item.to);
				item.moved = true;
			}
		} catch (IOException e) {
			rollback(plan);
			throw e;
		}
	}

	/** 把已搬的檔搬回原本的暫存路徑；搬回失敗只記一行日誌 */
	public void rollback(Plan plan) {
		for (Item item : plan.items) {
			if (!item.moved) {
				continue;
			}
			try {
				Files.createDirectories(item.from.getParent());
				move(item.to, item.from);
				item.moved = false;
			} catch (IOException e) {
				logger.error("cannot restore uploaded certificate file");
			}
		}
	}

	/** 寫入成功後作廢已安裝的代號 */
	public void commit(Plan plan) {
		for (Item item : plan.items) {
			if (item.moved) {
				uploadTicketService.consume(item.ticket);
			}
		}
	}

	/** 預設不帶 REPLACE_EXISTING：目的地冒出同名檔時丟例外，不覆蓋；測試可覆寫 */
	protected void move(Path from, Path to) throws IOException {
		Files.move(from, to);
	}

	private static Plan fail(Plan plan, String key, String field) {
		plan.errorKey = key;
		plan.errorField = field;
		return plan;
	}

	private static boolean hasForbiddenChar(String name) {
		for (int i = 0; i < name.length(); i++) {
			char c = name.charAt(i);
			if (c == '{' || c == '}' || c <= 0x1F || c == 0x7F) {
				return true;
			}
		}
		return false;
	}
}
