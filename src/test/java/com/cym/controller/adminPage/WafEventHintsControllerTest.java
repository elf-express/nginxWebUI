package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.function.Predicate;
import java.util.function.Supplier;

import org.junit.jupiter.api.Test;

import com.cym.service.CrowdSecClient;
import com.cym.testsupport.LogCapture;

import cn.hutool.json.JSONUtil;

/** WAF 事件處理提示的資料來源（E-947）：本機封鎖名單 */
class WafEventHintsControllerTest {

	/** 名單只有這些 value 時的判斷 */
	private static Predicate<String> banned(String... values) {
		return WafEventController.bannedOf(JSONUtil.parseArray(
				List.of(values).stream().map(v -> JSONUtil.createObj().set("type", "ban").set("value", v)).toList()));
	}

	/** 讀本機名單時回 body 的結果（或丟它的例外） */
	private static WafEventController controller(boolean canRead, Supplier<String> body) {
		WafEventController controller = new WafEventController();
		controller.crowdSecClient = new CrowdSecClient() {
			@Override
			public boolean canRead() {
				return canRead;
			}

			@Override
			public String listBansRaw(boolean community) {
				assertFalse(community, "只讀本機名單");
				return body.get();
			}
		};
		return controller;
	}

	@Test
	void bannedMatchesSameIp() {
		Predicate<String> banned = banned("203.0.113.7", "2001:db8::7");
		assertTrue(banned.test("203.0.113.7"));
		assertTrue(banned.test("2001:db8:0:0:0:0:0:7"));
		assertFalse(banned.test("203.0.113.70"));
		assertFalse(banned.test("2001:db8:0:0:0:0:0:8"));
		assertFalse(banned().test("203.0.113.7"));

		// 經 readBanned 讀進來的也一樣；沒有可用 value 的項目略過，null 表示名單是空的
		Predicate<String> read = controller(true,
				() -> "[null,7,{},{\"value\":null},{\"value\":\"TW\"},{\"value\":\"203.0.113.7\"}]").readBanned();
		assertTrue(read.test("203.0.113.7"));
		assertFalse(read.test("203.0.113.8"));
		assertFalse(controller(true, () -> "null").readBanned().test("203.0.113.7"));
	}

	@Test
	void bannedCoversIpv4Range() {
		Predicate<String> banned = banned("198.51.100.0/24");
		assertTrue(banned.test("198.51.100.0"));
		assertTrue(banned.test("198.51.100.255"));
		assertFalse(banned.test("198.51.101.0"));
	}

	@Test
	void bannedCoversIpv6Range() {
		Predicate<String> banned = banned("2001:db8:1::/48");
		assertTrue(banned.test("2001:db8:1:ffff:0:0:0:24"));
		assertFalse(banned.test("2001:db8:2:0:0:0:0:24"));
		assertFalse(banned.test("198.51.100.24"));
	}

	/** 沒設定 bouncer 金鑰是固定狀態：不送請求，也不必每次開頁都記一行 */
	@Test
	void readBannedIsNullWhenBouncerKeyMissing() {
		try (LogCapture log = LogCapture.attach(WafEventController.class)) {
			assertNull(controller(false, () -> fail("不該讀名單")).readBanned());
			assertNull(new WafEventController().readBanned());
			assertEquals(List.of(), log.messages());
		}
	}

	/** 連不上或回應不是名單：回 null，只記例外類別名稱，不含訊息 */
	@Test
	void readBannedIsNullWhenLapiUnreachable() {
		try (LogCapture log = LogCapture.attach(WafEventController.class)) {
			assertNull(controller(true, () -> {
				throw new CrowdSecClient.LapiUnavailableException("http://lapi.example.test:8080 key-123");
			}).readBanned());
			assertNull(controller(true, () -> "{\"message\":\"key-123\"}").readBanned());
			assertEquals(List.of("waf hints: ban list unreadable: LapiUnavailableException",
					"waf hints: ban list unreadable: IllegalStateException"), log.messages());
		}
	}
}
