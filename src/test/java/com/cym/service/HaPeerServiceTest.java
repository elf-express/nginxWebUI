package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Remote;
import com.cym.model.Setting;
import com.cym.service.HaRequestService.HaRequest;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.fasterxml.jackson.databind.ObjectMapper;

/** E-1004：從哪裡找到對方、帶哪一種授權，以及哪些請求算是配對的另一台送來的。失敗訊息不印出授權 */
class HaPeerServiceTest {
	private static final ObjectMapper JSON = new ObjectMapper();
	private static final String KEY = "0123456789abcdef".repeat(4);
	private static final String PRIMARY = "192.0.2.11";
	private static final String STANDBY = "192.0.2.12";
	private static final String VIP = "192.0.2.100";
	private static final String PEER_ID = "11111111-2222-3333-4444-555555555555";
	private static final List<String> PEER_PATHS = List.of("/adminPage/remote/version", "/adminPage/remote/setAsycPack",
			"/adminPage/remote/ha/host", "/adminPage/remote/ha/probe", "/adminPage/remote/ha/apply", "/adminPage/remote/ha/release",
			"/adminPage/remote/ha/applyConf", "/adminPage/remote/ha/syncState", "/adminPage/remote/ha/syncAccounts",
			"/adminPage/remote/ha/syncMail");

	private final AtomicInteger remoteReads = new AtomicInteger();
	private final InMemorySqlHelper sql = new InMemorySqlHelper() {
		@Override
		public <T> T findById(String id, Class<T> clazz) {
			if (clazz == Remote.class) {
				remoteReads.incrementAndGet();
			}
			return super.findById(id, clazz);
		}
	};
	private final SettingService settings = new SettingService();
	private final HaPeerService peers = new HaPeerService();

	@BeforeEach
	void setUp() {
		settings.sqlHelper = sql;
		HaService ha = new HaService();
		ha.settingService = settings;
		HaRequestService requests = new HaRequestService();
		requests.settingService = settings;
		requests.haService = ha;
		peers.sqlHelper = sql;
		peers.settingService = settings;
		peers.haRequestService = requests;
	}

	@Test
	void newPair_usesTheStoredAddressAndKey() {
		pair("master", STANDBY);
		Remote peer = peers.peer();
		assertEquals(PEER_ID, peer.getId());
		assertEquals("https://192.0.2.12:8443/x", RemoteService.nodeUrl(peer, "/x"));
		assertNull(peer.getCreditKey());
		assertForm(peers.form(Map.of("ip", VIP)), "haKey", KEY);
		assertEquals(0, remoteReads.get(), "新配對不需要節點");
	}

	/** E-1010：啟用中的主機、有專用授權、沒有還沒換完的授權，才可以送設定給備機 */
	@Test
	void syncReady_needsAnActivePrimaryWithASettledKey() {
		assertFalse(peers.syncReady(), "沒有配對");
		pair("master", STANDBY);
		assertTrue(peers.syncReady());

		settings.set("ha.rekey", "unconfirmed");
		assertFalse(peers.syncReady());
		settings.remove("ha.rekey");
		settings.remove("ha.pairKey");
		assertFalse(peers.syncReady());

		pair("backup", PRIMARY);
		assertFalse(peers.syncReady());
		pair("master", STANDBY);
		settings.set("ha.enabled", "false");
		assertFalse(peers.syncReady());
	}

	@Test
	void oldPair_usesTheNodeAndItsCreditKey() {
		Remote node = new Remote();
		node.setId("7");
		node.setProtocol("http");
		node.setIp(STANDBY);
		node.setPort(8080);
		node.setCreditKey("credit");
		sql.insertOrUpdate(node);
		settings.set("ha.enabled", "true");
		settings.set("ha.role", "master");
		settings.set("ha.peerId", "7");
		assertEquals("http://192.0.2.12:8080/x", RemoteService.nodeUrl(peers.peer(), "/x"));
		assertForm(peers.form(Map.of("ip", VIP)), "creditKey", "credit");

		sql.deleteById("7", Remote.class);
		assertNull(peers.peer());
	}

	private static void assertForm(Map<String, Object> form, String field, String value) {
		assertEquals(Set.of(field, "ip"), form.keySet());
		assertTrue(value.equals(form.get(field)));
	}

	@Test
	void whileEnabling_thePeerComesFromTheRequest() throws Exception {
		assertNull(peers.peer());
		store("ha.request", HaRequestService.PENDING, System.currentTimeMillis());
		assertNull(peers.peer());
		store("ha.request", HaRequestService.ENABLING, System.currentTimeMillis());
		Remote peer = peers.peer();
		assertEquals(PEER_ID, peer.getId());
		assertEquals("https://192.0.2.12:8443/x", RemoteService.nodeUrl(peer, "/x"));
		assertForm(peers.form(Map.of("ip", VIP)), "haKey", KEY);
	}

	@Test
	void isPeerCall_enabledStandby() {
		pair("backup", PRIMARY);
		assertOnlyThePeerIsAccepted();
	}

	@Test
	void isPeerCall_confirmedRequest() throws Exception {
		store("ha.incoming", HaRequestService.CONFIRMED, System.currentTimeMillis());
		assertOnlyThePeerIsAccepted();

		store("ha.incoming", HaRequestService.CONFIRMED, System.currentTimeMillis() - TimeUnit.MINUTES.toMillis(15));
		assertFalse(call(PEER_PATHS.get(0), KEY, PRIMARY), "逾時就失效");
		for (String state : List.of(HaRequestService.INCOMING, HaRequestService.CANCELLED)) {
			store("ha.incoming", state, System.currentTimeMillis());
			assertFalse(call(PEER_PATHS.get(0), KEY, PRIMARY), state);
		}
	}

	private void assertOnlyThePeerIsAccepted() {
		for (String path : PEER_PATHS) {
			assertTrue(call(path, KEY, PRIMARY), path);
			assertTrue(call(path, KEY, "::ffff:" + PRIMARY), path);
		}
		for (String path : List.of("/adminPage/remote/ha/status", "/adminPage/remote/ha/enable", "/adminPage/remote/ha/disable",
				"/adminPage/remote/ha/request", "/adminPage/remote/ha/confirm", "/adminPage/remote/getAsycPack", "/adminPage/remote",
				"/adminPage/remote/ha/host/x", "/adminPage/remote/ha/host/../status", "/adminPage/conf/replace", "/api/server/insertOrUpdate")) {
			assertFalse(call(path, KEY, PRIMARY), path);
		}
		String path = PEER_PATHS.get(2);
		for (String source : new String[] { STANDBY, "", null, "::1", "192.0.2.111" }) {
			assertFalse(call(path, KEY, source), source);
		}
		for (String key : new String[] { null, "", KEY.substring(1), KEY + "0", KEY.replace('0', '1') }) {
			assertFalse(call(path, key, PRIMARY));
		}
		assertFalse(peers.isPeerCall(from(path, STANDBY).param("haKey", KEY).header("X-Forwarded-For", PRIMARY)
				.header("X-Real-IP", PRIMARY)), "標頭可以偽造");
	}

	/** 主備的呼叫都是主機送給備機，主機不接受；沒有授權的舊配對也不接受 */
	@Test
	void isPeerCall_neverOnThePrimaryOrWithoutAKey() throws Exception {
		pair("master", STANDBY);
		assertFalse(call(PEER_PATHS.get(0), KEY, STANDBY));

		pair("backup", PRIMARY);
		settings.remove("ha.pairKey");
		// 啟用後不看留下來的要求
		store("ha.incoming", HaRequestService.CONFIRMED, System.currentTimeMillis());
		assertFalse(call(PEER_PATHS.get(0), KEY, PRIMARY));
		assertFalse(call(PEER_PATHS.get(0), "", PRIMARY));
	}

	@Test
	void clear_forgetsThePairKeyOnly() {
		pair("backup", PRIMARY);
		peers.clear();
		assertFalse(call(PEER_PATHS.get(0), KEY, PRIMARY));
		assertEquals(Set.of("ha.enabled", "ha.role"), Set.copyOf(sql.findAll(Setting.class).stream().map(Setting::getKey).toList()));
	}

	private void pair(String role, String peerIp) {
		settings.set("ha.enabled", "true");
		settings.set("ha.role", role);
		settings.set("ha.peerId", PEER_ID);
		settings.set("ha.peerIp", peerIp);
		settings.set("ha.peerProtocol", "https");
		settings.set("ha.peerPort", "8443");
		settings.set("ha.pairKey", KEY);
	}

	private void store(String setting, String state, long since) throws Exception {
		settings.set(setting,
				JSON.writeValueAsString(new HaRequest("ab".repeat(16), state, since, PRIMARY, STANDBY, VIP, "https", 8443, KEY, PEER_ID)));
	}

	private boolean call(String path, String key, String source) {
		FakeContext context = from(path, source);
		if (key != null) {
			context.param("haKey", key);
		}
		return peers.isPeerCall(context);
	}

	private static FakeContext from(String path, String source) {
		return new FakeContext(path) {
			@Override
			public String remoteIp() {
				return source;
			}
		}.method("POST");
	}
}
