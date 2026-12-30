package com.cym.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.io.IOException;
import java.net.ServerSocket;
import java.util.Collections;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.service.HaSyncService.Judgement;
import com.cym.service.HaSyncService.PairState;
import com.cym.service.HaSyncServiceBaselineTest.Node;

/** E-964：主機與備機的設定是否一致。每個測試開始時 9 類都同步過，兩端都沒有待套用 */
class HaSyncServiceJudgeTest {
	private static final List<String> ALL = HaSyncService.CATEGORIES;
	private static final String BACKUP_ID = HaSyncServiceBaselineTest.BACKUP_ID;
	private static final String OTHER = HaSyncServiceBaselineTest.OTHER;
	private static final String CERT_PUSH_PENDING = "ha.certPushPending";

	private final HaSyncServiceBaselineTest pair = new HaSyncServiceBaselineTest();
	private final Node master = pair.master;
	private final Node backup = pair.backup;

	@BeforeEach
	void setUp() throws IOException {
		pair.setUp();
		pair.sync(ALL);
	}

	@AfterEach
	void tearDown() {
		pair.tearDown();
	}

	@Test
	void judge_allSynced_same() {
		assertEquals("same", judge());

		master.add("http", "row2");
		assertEquals("different", judge(), "主機改了 http");
		backup.add("http", "row2");
		pair.sync(List.of("http"));
		assertEquals("same", judge(), "重新同步 http");
		backup.add("cert", "row2");
		assertEquals("different", judge(), "備機改了 cert");
	}

	@Test
	void judge_pendingFailed_different() {
		master.sync.markFailed(BACKUP_ID, List.of("server"));
		backup.sync.markFailed(pair.masterId, List.of("server"));
		assertEquals("same", pairState().baseline(), "基準相符也不可以回 same");
		assertEquals("different", judge());

		backup.sync.clearPending(pair.masterId, List.of("server"));
		assertEquals("different", judge(), "只剩主機那端");
		master.sync.clearPending(BACKUP_ID, List.of("server"));
		assertEquals("same", judge(), "兩端都清了");
	}

	@Test
	void judge_pendingResynced_stillDifferent() {
		master.sync.markFailed(BACKUP_ID, List.of("server"));
		backup.sync.markFailed(pair.masterId, List.of("server"));
		pair.sync(List.of("server"));
		master.sync.markResynced(BACKUP_ID, List.of("server"));
		backup.sync.markResynced(pair.masterId, List.of("server"));
		Map<String, String> resynced = Map.of("server", "resynced");
		assertEquals(new PairState(true, "same", resynced, resynced), pairState());
		assertEquals("different", judge());

		master.sync.clearPending(BACKUP_ID, List.of("server"));
		assertEquals("different", judge(), "只剩備機那端");
		backup.sync.clearPending(pair.masterId, List.of("server"));
		assertEquals("same", judge(), "三步都確認之後");
	}

	@Test
	void judge_pendingOfOtherPair_ignored() {
		master.sync.markFailed(OTHER, List.of("param"));
		backup.sync.markFailed(OTHER, List.of("stream"));
		assertEquals("same", judge());
		assertEquals(new Judgement("same", List.of()), snapshot());

		master.sync.markFailed(BACKUP_ID, List.of("http"));
		assertEquals(new Judgement("different", List.of("http")), snapshot(), "這一組的才算");
	}

	@Test
	void judge_onlyStandbyFailed_different() {
		backup.sync.markFailed(pair.masterId, List.of("cert"));
		assertEquals(Map.of(), master.sync.pending(BACKUP_ID));
		assertEquals("same", pairState().baseline());
		assertEquals("different", judge());
	}

	@Test
	void judge_certPending_differentWithoutCallingPeer() {
		for (String value : List.of("false", "")) {
			master.settings.set(CERT_PUSH_PENDING, value);
			assertEquals("same", judge(), "不是 true：" + value);
			assertCalls(1);
		}
		master.settings.set(CERT_PUSH_PENDING, "true");
		assertEquals("different", judge(), "其他都一致");
		assertCalls(0);
		assertEquals(new Judgement("different", List.of()), master.sync.snapshot(null), "節點已刪除");
	}

	@Test
	void judge_localFailed_peerDown_unknown() {
		master.settings.set("ha.configSame", "different");
		master.sync.markFailed(BACKUP_ID, List.of("cert"));
		assertEquals("different", judge(), "連得到");
		pair.replyStatus = 404;
		assertEquals("unknown", judge());
	}

	@Test
	void judge_localFailed_peerDown_certPending_different() {
		master.sync.markFailed(BACKUP_ID, List.of("cert"));
		pair.replyStatus = 404;
		assertEquals("unknown", judge(), "還沒有待推送");
		master.settings.set(CERT_PUSH_PENDING, "true");
		assertEquals("different", judge());
	}

	@Test
	void judge_peerDown_unknown() throws IOException {
		master.settings.set("ha.configSame", "same");
		assertEquals("same", judge());
		pair.replyStatus = 404;
		assertEquals("unknown", judge(), "不可以沿用上次的結果");
		pair.replyStatus = 200;
		assertEquals("same", judge(), "恢復");

		try (ServerSocket closed = new ServerSocket(0)) {
			pair.remote.setPort(closed.getLocalPort());
		}
		assertEquals("unknown", judge(), "沒有服務在聽的埠");
		assertEquals("unknown", master.sync.judge(null), "節點已刪除");
		assertEquals(new Judgement("unknown", List.of()), master.sync.snapshot(null));
	}

	@Test
	void judge_callsSyncStateOnce() {
		assertEquals("same", judge());
		assertCalls(1);

		master.sync.markFailed(BACKUP_ID, List.of("http"));
		assertEquals("different", judge(), "有待套用");
		assertCalls(1);

		master.sync.clearPending(BACKUP_ID, List.of("http"));
		master.add("http", "row2");
		assertEquals("different", judge(), "基準不同");
		assertCalls(1);

		pair.replyStatus = 404;
		assertEquals("unknown", judge(), "失敗也不重試");
		assertCalls(1);
	}

	@Test
	void snapshot_certPending_zeroCalls_localOnly() {
		markBothEnds();
		master.settings.set(CERT_PUSH_PENDING, "true");
		assertEquals(new Judgement("different", List.of("server", "cert")), snapshot());
		assertCalls(0);
	}

	@Test
	void snapshot_normal_oneCall_union() {
		assertEquals(new Judgement("same", List.of()), snapshot());
		assertCalls(1);

		// 兩端都有 server，只列一次；順序照 CATEGORIES，不是先主機再備機
		markBothEnds();
		assertEquals(new Judgement("different", List.of("http", "server", "cert")), snapshot());
		assertCalls(1);

		master.sync.clearPending(BACKUP_ID, ALL);
		backup.sync.clearPending(pair.masterId, ALL);
		master.add("stream", "row2");
		assertEquals(new Judgement("different", List.of()), snapshot(), "改過的類別不是待套用");
		assertCalls(1);
	}

	@Test
	void snapshot_peerDown_oneCall_localOnly() {
		markBothEnds();
		pair.replyStatus = 404;
		assertEquals(new Judgement("unknown", List.of("server", "cert")), snapshot());
		assertCalls(1);
	}

	@Test
	void judge_writesNothing() {
		master.settings.set("ha.configSame", "old");
		master.settings.set("ha.configCheckTime", "1");
		assertWritesNothing("same", List.of());
		markBothEnds();
		assertWritesNothing("different", List.of("http", "server", "cert"));
		pair.replyStatus = 404;
		assertWritesNothing("unknown", List.of("server", "cert"));
		master.settings.set(CERT_PUSH_PENDING, "true");
		assertWritesNothing("different", List.of("server", "cert"));

		// 本機沒有識別：不產生，也不問備機
		Node empty = new Node();
		empty.sync.markFailed(BACKUP_ID, List.of("cert"));
		List<String> before = empty.settingRows();
		pair.calls.clear();
		assertEquals("different", empty.sync.judge(pair.remote));
		assertEquals(new Judgement("different", List.of("cert")), empty.sync.snapshot(pair.remote));
		assertEquals(before, empty.settingRows());
		assertNull(empty.sync.nodeId());
		assertCalls(0);
	}

	/** 主機那端 server、cert，備機那端 http、server；失敗與已重新同步都有 */
	private void markBothEnds() {
		master.sync.markFailed(BACKUP_ID, List.of("server", "cert"));
		master.sync.markResynced(BACKUP_ID, List.of("cert"));
		backup.sync.markFailed(pair.masterId, List.of("http", "server"));
		backup.sync.markResynced(pair.masterId, List.of("http"));
	}

	private void assertWritesNothing(String result, List<String> applyPending) {
		List<String> masterBefore = master.settingRows();
		List<String> backupBefore = backup.settingRows();
		assertFalse(masterBefore.isEmpty());
		assertEquals(result, judge());
		assertEquals(new Judgement(result, applyPending), snapshot());
		assertEquals(masterBefore, master.settingRows(), result);
		assertEquals(backupBefore, backup.settingRows(), result);
	}

	private String judge() {
		return master.sync.judge(pair.remote);
	}

	private Judgement snapshot() {
		return master.sync.snapshot(pair.remote);
	}

	private PairState pairState() {
		return master.sync.pairState(pair.remote);
	}

	/** 從上次檢查到現在，對備機的請求正好是這幾次 syncState，沒有別的 */
	private void assertCalls(int expected) {
		assertEquals(Collections.nCopies(expected, "/adminPage/remote/ha/syncState"),
				pair.calls.stream().map(HaSyncServiceBaselineTest.Call::uri).toList());
		pair.calls.clear();
	}
}
