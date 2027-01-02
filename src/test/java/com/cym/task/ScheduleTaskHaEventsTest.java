package com.cym.task;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.MatchResult;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.HaConfig;
import com.cym.service.HaAccountSync;
import com.cym.service.HaService;
import com.cym.service.SettingService;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.testsupport.LogCapture;
import com.cym.testsupport.TestMessages;
import com.cym.utils.MessageArgs;
import com.cym.utils.MessageUtils;
import com.cym.utils.SendMailUtils;

import cn.hutool.core.util.ReflectUtil;

/** E-960：切換通知信。事件檔的格式照 nwu-keepalived.sh 的 record_transition，信件用替身收 */
class ScheduleTaskHaEventsTest {
	private static final long TIME = 1_790_000_000_000L;
	private static final String MAIL_TO = "ops@example.com";
	private static final String VIP = "192.0.2.100";
	private static final String ADDRESS = "192.0.2.12";
	private static final String GAIN = "remoteStr.haMailGain";
	private static final String LOSS = "remoteStr.haMailLoss";
	private static final String BODY = "remoteStr.haMailBody";
	private static final Pattern PLACEHOLDER = Pattern.compile("\\{\\d+}");

	private record Mail(String to, String title, String msg) {
	}

	@TempDir
	Path home;

	/** 寄信在另一個執行緒 */
	private final List<Mail> mails = new CopyOnWriteArrayList<>();
	/** 寄信當下要做的事；丟例外就是寄信失敗 */
	private Runnable onSend = () -> {
	};
	private int mailReads;
	private boolean settingsDown;

	private final InMemorySqlHelper sql = new InMemorySqlHelper();
	private final SettingService settings = new SettingService() {
		@Override
		public String get(String key) {
			if ("mail".equals(key)) {
				mailReads++;
				if (settingsDown) {
					throw new IllegalStateException("database is down");
				}
			}
			return super.get(key);
		}
	};
	private final MessageUtils messages = TestMessages.load();
	private final HaService haService = new HaService();
	private final ScheduleTask task = new ScheduleTask();
	private Path events;

	@BeforeEach
	void setUp() {
		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home + "/";
		ReflectUtil.setFieldValue(settings, "sqlHelper", sql);
		ReflectUtil.setFieldValue(haService, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(haService, "settingService", settings);
		messages.setSettingService(settings);
		task.settingService = settings;
		task.haService = haService;
		task.m = messages;
		task.sendMailUtils = new SendMailUtils() {
			@Override
			public void sendMailSmtp(String to, String title, String msg) {
				mails.add(new Mail(to, title, msg));
				onSend.run();
			}
		};
		settings.set("mail", MAIL_TO);
		events = home.resolve("ha").resolve("events");
	}

	@Test
	void gain_sendsOnce() throws Exception {
		event(1, "BACKUP", "MASTER");
		task.haEvents();
		assertEquals(List.of(mail(GAIN, VIP, ADDRESS, "MASTER")), mails);
		String body = mails.get(0).msg();
		assertTrue(body.contains(VIP) && body.contains(ADDRESS) && body.contains("MASTER"), body);
		assertNoEvents();

		// 第一次啟動或 state.json 壞掉時不知道原本的狀態，變成 MASTER 仍是取得
		event(2, null, "MASTER");
		task.haEvents();
		assertEquals(List.of(mail(GAIN, VIP, ADDRESS, "MASTER"), mail(GAIN, VIP, ADDRESS, "MASTER")), mails);
		assertNoEvents();
	}

	/** E-1010：主機送來新的收件人之後，備機的切換通知信寄到新的地址 */
	@Test
	void syncedRecipient_isUsed() throws Exception {
		HaAccountSync sync = new HaAccountSync();
		ReflectUtil.setFieldValue(sync, "settingService", settings);
		sync.receiveMail(Map.of("mail", "new-ops@example.com"));

		event(1, "BACKUP", "MASTER");
		task.haEvents();
		assertEquals(List.of("new-ops@example.com"), mails.stream().map(Mail::to).toList());
		assertNoEvents();
	}

	@Test
	void loss_sendsOnce() throws Exception {
		event(1, "MASTER", "BACKUP");
		task.haEvents();
		assertEquals(List.of(mail(LOSS, VIP, ADDRESS, "BACKUP")), mails);
		assertNoEvents();

		event(2, "MASTER", "FAULT");
		task.haEvents();
		assertEquals(List.of(mail(LOSS, VIP, ADDRESS, "BACKUP"), mail(LOSS, VIP, ADDRESS, "FAULT")), mails);
		assertNoEvents();
	}

	@Test
	void masterBackupMaster_sendsTwoThenNone() throws Exception {
		// 後發生的先寫，順序只能來自檔名
		event(10, "BACKUP", "MASTER");
		event(9, "MASTER", "BACKUP");
		List<Mail> expected = List.of(mail(LOSS, VIP, ADDRESS, "BACKUP"), mail(GAIN, VIP, ADDRESS, "MASTER"));
		task.haEvents();
		assertEquals(expected, mails);
		assertNoEvents();

		task.haEvents();
		assertEquals(expected, mails);
	}

	@Test
	void backupToFault_noMail() throws Exception {
		event(1, "BACKUP", "FAULT");
		event(2, "FAULT", "BACKUP");
		event(3, null, "BACKUP");
		event(4, "MASTER", "MASTER");
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			task.haEvents();
			assertEquals(List.of(), log.messages());
		}
		assertEquals(List.of(), mails);
		assertNoEvents();
	}

	@Test
	void noMailSetting_noSendButConsumed() throws Exception {
		settings.remove("mail");
		event(1, "BACKUP", "MASTER");
		task.haEvents();
		assertNoEvents();

		settings.set("mail", " ");
		event(2, "MASTER", "BACKUP");
		task.haEvents();
		assertNoEvents();

		// 之後才設定信箱，也不補寄已經處理過的事件
		settings.set("mail", MAIL_TO);
		mailReads = 0;
		task.haEvents();
		assertEquals(List.of(), mails);
		assertEquals(0, mailReads, "沒有事件時不讀設定");
	}

	@Test
	void sendFails_loggedAndConsumed() throws Exception {
		Path first = event(1, "MASTER", "BACKUP");
		event(2, "BACKUP", "MASTER");
		onSend = () -> {
			if (mails.size() == 1) {
				throw new IllegalStateException("smtp password Secret960", new IOException("refused"));
			}
		};
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			task.haEvents();
			assertEquals(List.of("ha event " + first.getFileName() + ": cannot send the mail (IOException)"), log.messages());
		}
		List<Mail> expected = List.of(mail(LOSS, VIP, ADDRESS, "BACKUP"), mail(GAIN, VIP, ADDRESS, "MASTER"));
		assertEquals(expected, mails);
		assertNoEvents();

		task.haEvents();
		assertEquals(expected, mails, "失敗的不重寄");
	}

	/** SMTP 連線卡住：不可以擋住後面的事件，也不重寄 */
	@Test
	void sendNeverReturns_nextStillSent() throws Exception {
		Path first = event(1, "MASTER", "BACKUP");
		event(2, "BACKUP", "MASTER");
		CountDownLatch release = new CountDownLatch(1);
		CountDownLatch released = new CountDownLatch(1);
		onSend = () -> {
			if (mails.size() == 1) {
				await(release);
				released.countDown();
			}
		};
		task.haMailWaitMs = 1_000;
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			task.haEvents();
			assertEquals(List.of("ha event " + first.getFileName() + ": the mail was not sent in time"), log.messages());
			List<Mail> expected = List.of(mail(LOSS, VIP, ADDRESS, "BACKUP"), mail(GAIN, VIP, ADDRESS, "MASTER"));
			assertEquals(expected, mails);
			assertNoEvents();

			task.haEvents();
			assertEquals(expected, mails, "逾時的不重寄");
			assertEquals(1, log.messages().size());
			assertEquals(1, released.getCount(), "第一筆到這時都還沒返回");
		} finally {
			release.countDown();
		}
		assertTrue(released.await(20, TimeUnit.SECONDS));
	}

	@Test
	void oldEventAfterRepair_usesEventVip() throws Exception {
		haService.save(config(VIP, ADDRESS));
		event(1, "BACKUP", "MASTER");
		haService.clear();
		haService.save(config("198.51.100.200", "198.51.100.7"));
		assertEquals("198.51.100.200", haService.load().vip());

		task.haEvents();
		assertEquals(List.of(mail(GAIN, VIP, ADDRESS, "MASTER")), mails);
		assertNoEvents();
	}

	@Test
	void brokenEvent_skipped() throws Exception {
		String valid = json("\"BACKUP\"", "\"MASTER\"", "\"" + VIP + "\"", "\"" + ADDRESS + "\"");
		List<String> broken = List.of("", "not json", "null", "[]", valid.substring(0, valid.length() - 1), valid + "x",
				json("\"MASTER\"", "\"STOP\"", "\"" + VIP + "\"", "\"" + ADDRESS + "\""),
				json("\"MASTER\"", "null", "\"" + VIP + "\"", "\"" + ADDRESS + "\""),
				json("\"MASTER\"", "1", "\"" + VIP + "\"", "\"" + ADDRESS + "\""),
				json("\"BACKUP\"", "\"MASTER\"", "\"192.0.2\"", "\"" + ADDRESS + "\""),
				json("\"BACKUP\"", "\"MASTER\"", "\"\"", "\"" + ADDRESS + "\""),
				json("\"BACKUP\"", "\"MASTER\"", "\"" + VIP + "\"", "\"2001:db8::1\""),
				json("\"BACKUP\"", "\"MASTER\"", "\"" + VIP + "\"", "12"));
		List<String> expectedLog = new ArrayList<>();
		for (int i = 0; i < broken.size(); i++) {
			expectedLog.add("ha event " + write(i + 1, broken.get(i)).getFileName() + " is damaged, skipped");
		}
		// 排在壞掉的後面，證明不會被卡住
		write(broken.size() + 1, valid);

		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			task.haEvents();
			assertEquals(expectedLog, log.messages());
		}
		assertEquals(List.of(mail(GAIN, VIP, ADDRESS, "MASTER")), mails);
		assertNoEvents();
	}

	@Test
	void afterDisable_stillMailsFromEvent() throws Exception {
		haService.save(config(VIP, ADDRESS));
		event(1, "MASTER", "FAULT");
		haService.clear();
		assertNull(haService.load());

		task.haEvents();
		assertEquals(List.of(mail(LOSS, VIP, ADDRESS, "FAULT")), mails);
		assertNoEvents();
	}

	@Test
	void nullVipOrAddress_stillMails() throws Exception {
		write(1, json("\"BACKUP\"", "\"MASTER\"", "null", "null"));
		write(2, json("\"MASTER\"", "\"BACKUP\"", "null", "\"" + ADDRESS + "\""));
		write(3, json("\"BACKUP\"", "\"MASTER\"", "\"" + VIP + "\"", "null"));
		task.haEvents();
		assertEquals(List.of(mail(GAIN, "-", "-", "MASTER"), mail(LOSS, "-", ADDRESS, "BACKUP"), mail(GAIN, VIP, "-", "MASTER")),
				mails);
		assertNoEvents();
	}

	@Test
	void cannotDelete_notSentAgain() throws Exception {
		Path event = event(1, "BACKUP", "MASTER");
		String content = Files.readString(event);
		// 有內容的資料夾刪不掉；真的 pollEvents 不收資料夾，這裡固定回同一個路徑。不用權限，root 不受限
		task.haService = new HaService() {
			@Override
			public List<Path> pollEvents() {
				return List.of(event);
			}
		};
		onSend = () -> replaceWithFolder(event);
		List<Mail> expected = List.of(mail(GAIN, VIP, ADDRESS, "MASTER"));
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			task.haEvents();
			task.haEvents();
			task.haEvents();
			assertTrue(Files.exists(event));
			assertEquals(expected, mails);
			assertEquals(List.of("cannot delete ha event " + event.getFileName() + ", trying again"), log.messages());

			// 內容又讀得到了也不重寄，只把它刪掉
			Files.delete(event.resolve("child"));
			Files.delete(event);
			Files.writeString(event, content);
			task.haEvents();
			assertFalse(Files.exists(event));
			assertEquals(expected, mails);
			assertEquals(1, log.messages().size());
		}
	}

	@Test
	void previousRoundRunning_skipped() throws Exception {
		event(1, "MASTER", "BACKUP");
		Path[] second = new Path[1];
		int[] mailsWhileRunning = new int[1];
		boolean[] secondKept = new boolean[1];
		onSend = () -> {
			if (second[0] == null) {
				second[0] = event(2, "BACKUP", "MASTER");
				task.haEvents();
				task.haEvents();
				mailsWhileRunning[0] = mails.size();
				secondKept[0] = Files.exists(second[0]);
			}
		};
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			task.haEvents();
			assertEquals(List.of("ha events skipped, the previous round is still running"), log.messages());
		}
		assertEquals(1, mailsWhileRunning[0]);
		assertTrue(secondKept[0]);

		task.haEvents();
		assertEquals(List.of(mail(LOSS, VIP, ADDRESS, "BACKUP"), mail(GAIN, VIP, ADDRESS, "MASTER")), mails);
		assertNoEvents();
	}

	@Test
	void cannotRead_keptAndLoggedOnce() throws Exception {
		// 設定讀不到時不知道要不要寄，事件留著，恢復後照樣寄出
		event(1, "BACKUP", "MASTER");
		settingsDown = true;
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			task.haEvents();
			task.haEvents();
			assertEquals(List.of("ha events failed, trying again"), log.messages());
		}
		assertEquals(List.of(), mails);
		assertEquals(1, haService.pollEvents().size());
		settingsDown = false;
		task.haEvents();
		List<Mail> expected = List.of(mail(GAIN, VIP, ADDRESS, "MASTER"));
		assertEquals(expected, mails);
		assertNoEvents();

		// 資料夾讀不出內容；列出之後才不見的檔案不算錯
		Path unreadable = Files.createDirectory(events.resolve(name(2)));
		Path gone = events.resolve(name(3));
		task.haService = new HaService() {
			@Override
			public List<Path> pollEvents() {
				return List.of(unreadable, gone);
			}
		};
		try (LogCapture log = LogCapture.attach(ScheduleTask.class)) {
			task.haEvents();
			task.haEvents();
			assertEquals(List.of("cannot read ha event " + unreadable.getFileName() + ", trying again"), log.messages());
		}
		assertTrue(Files.exists(unreadable));
		assertEquals(expected, mails);
	}

	@Test
	void pollEvents_regularJsonFilesInOrder() throws Exception {
		try (LogCapture log = LogCapture.attach(HaService.class)) {
			assertEquals(List.of(), haService.pollEvents());
			assertFalse(Files.exists(home.resolve("ha")), "沒有用 keepalived 服務時不建資料夾");
			assertEquals(List.of(), log.messages());
		}

		Path third = event(100, "BACKUP", "MASTER");
		Path first = event(9, "BACKUP", "MASTER");
		Path second = event(10, "BACKUP", "MASTER");
		Files.writeString(events.resolve("note.txt"), "x");
		Files.createDirectory(events.resolve(name(11)));
		assertEquals(List.of(first, second, third), haService.pollEvents());
	}

	@Test
	void mailKeys_inThreeFiles() {
		Properties en = messages.getPropertiesEN();
		assertEquals("VIP {0} is now on this node ({1})", en.getProperty(GAIN));
		assertEquals("VIP {0} has left this node ({1})", en.getProperty(LOSS));
		assertEquals("VIP: {0}, node: {1}, new state: {2}", en.getProperty(BODY));
		Properties tw = messages.getPropertiesTW();
		assertEquals("VIP {0} 已到本機（{1}）", tw.getProperty(GAIN));
		assertEquals("VIP {0} 已離開本機（{1}）", tw.getProperty(LOSS));
		assertEquals("VIP：{0}，本機位址：{1}，新狀態：{2}", tw.getProperty(BODY));

		for (String key : List.of(GAIN, LOSS, BODY)) {
			String value = messages.getProperties().getProperty(key);
			assertNotNull(value, key);
			assertEquals(placeholders(en.getProperty(key)), placeholders(value), key);
			assertEquals(placeholders(en.getProperty(key)), placeholders(tw.getProperty(key)), key);
		}
	}

	private static void await(CountDownLatch latch) {
		try {
			latch.await(60, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}

	private static List<String> placeholders(String value) {
		return PLACEHOLDER.matcher(value).results().map(MatchResult::group).sorted().toList();
	}

	/** 沒有設定語言時用 messages.properties */
	private Mail mail(String titleKey, String vip, String address, String state) {
		Properties dict = messages.getProperties();
		return new Mail(MAIL_TO, MessageArgs.fillArgs(dict.getProperty(titleKey), vip, address),
				MessageArgs.fillArgs(dict.getProperty(BODY), vip, address, state));
	}

	private static HaConfig config(String vip, String selfIp) {
		return new HaConfig("master", vip, "1", "192.0.2.13", selfIp, "eth1", 24, 251, "Ha960Xyz");
	}

	private Path event(int seq, String from, String to) {
		return write(seq, json(from == null ? "null" : "\"" + from + "\"", "\"" + to + "\"", "\"" + VIP + "\"", "\"" + ADDRESS + "\""));
	}

	/** 四個參數都是 JSON 的值，字串要自己帶引號 */
	private static String json(String from, String to, String vip, String address) {
		return "{\"time\":" + TIME + ",\"from\":" + from + ",\"to\":" + to + ",\"vip\":" + vip + ",\"address\":" + address + "}";
	}

	private Path write(int seq, String content) {
		try {
			Files.createDirectories(events);
			return Files.writeString(events.resolve(name(seq)), content);
		} catch (IOException e) {
			throw new AssertionError(e);
		}
	}

	private static String name(int seq) {
		return "%d-%08d.json".formatted(TIME, seq);
	}

	private static void replaceWithFolder(Path file) {
		try {
			Files.delete(file);
			Files.createDirectories(file.resolve("child"));
		} catch (IOException e) {
			throw new AssertionError(e);
		}
	}

	private void assertNoEvents() throws IOException {
		try (Stream<Path> files = Files.list(events)) {
			assertEquals(List.of(), files.toList());
		}
	}
}
