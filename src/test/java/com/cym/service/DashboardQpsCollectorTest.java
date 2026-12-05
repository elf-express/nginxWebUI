package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** QPS 採樣（E-485）：S1 為最新樣本、S0 取 60–65 秒前最接近 60 秒且中間不斷段的樣本 */
class DashboardQpsCollectorTest {
	private static final long WALL0 = 1_700_000_000_000L;
	private static final QpsMonitorConf.Endpoint ENDPOINT = new QpsMonitorConf.Endpoint(18081, QpsMonitorConfTest.TOKEN);

	private DashboardQpsCollector collector;
	private final long[] mono = { 0 };
	private final long[] wall = { WALL0 };
	private volatile String state = QpsMonitorConf.APPLIED;
	private volatile QpsMonitorConf.Endpoint endpoint = ENDPOINT;
	private String pid = null;
	private DashboardStatusClient.Probe next;
	private volatile int probeCalls;

	@BeforeEach
	void setUp() {
		collector = new DashboardQpsCollector();
		collector.monotonic = () -> mono[0];
		collector.wallClock = () -> wall[0];
		collector.settings = () -> new QpsMonitorConf.Settings(state, endpoint);
		collector.probe = (port, token) -> {
			probeCalls++;
			return next;
		};
		collector.pidContent = () -> pid;
	}

	private void at(double seconds) {
		mono[0] = Math.round(seconds * DashboardQpsCollector.NANOS);
		wall[0] = WALL0 + Math.round(seconds * 1000);
	}

	private void tick(double seconds, long accepts, long handled, long requests) {
		at(seconds);
		next = new DashboardStatusClient.Probe(new DashboardStatusClient.Counters(accepts, handled, requests), null);
		collector.tick();
	}

	private void tick(double seconds, long requests) {
		tick(seconds, requests, requests, requests);
	}

	private void fail(double seconds, String error) {
		at(seconds);
		next = new DashboardStatusClient.Probe(null, error);
		collector.tick();
	}

	/** 0、5、…、to 秒各採一次，requests = 秒數 × perSecond */
	private void steady(int from, int to, long perSecond) {
		for (int t = from; t <= to; t += 5) {
			tick(t, t * perSecond);
		}
	}

	@Test
	void rateOverSixtySeconds() {
		steady(0, 60, 2);

		DashboardQpsCollector.Result r = collector.current();

		assertNull(r.reason());
		assertEquals(Double.valueOf(2.0), r.rate());
		assertEquals(Double.valueOf(60.0), r.windowSeconds());
		assertEquals(Long.valueOf(WALL0), r.observedFrom());
		assertEquals(Long.valueOf(WALL0 + 60_000L), r.observedTo());
	}

	@Test
	void warmingUpBeforeSixtySeconds() {
		steady(0, 55, 2);

		assertEquals(QpsMonitorConf.WARMING_UP, collector.current().reason());
	}

	@Test
	void emptyIsWarmingUp() {
		DashboardQpsCollector.Result r = collector.current();

		assertEquals(QpsMonitorConf.WARMING_UP, r.reason());
		assertTrue(r.series().isEmpty());
	}

	@Test
	void failedSampleIsGapThenWarmsUpAgain() {
		steady(0, 60, 2);
		fail(65, DashboardStatusClient.FETCH_FAILED);
		assertEquals(QpsMonitorConf.SAMPLE_GAP, collector.current().reason());

		tick(70, 140);
		assertEquals(QpsMonitorConf.WARMING_UP, collector.current().reason());

		for (int t = 75; t <= 130; t += 5) {
			tick(t, t * 2L);
		}
		DashboardQpsCollector.Result r = collector.current();
		assertNull(r.reason());
		assertEquals(Double.valueOf(60.0), r.windowSeconds());
	}

	@Test
	void intervalOverTwelveAndAHalfSecondsBreaks() {
		steady(0, 30, 2);
		tick(42.6, 85);
		for (double t = 47.6; t < 98; t += 5) {
			tick(t, Math.round(t * 2));
		}
		assertEquals(QpsMonitorConf.WARMING_UP, collector.current().reason());

		tick(102.6, 205);
		assertNull(collector.current().reason());
	}

	@Test
	void intervalsOfTenAndTwelveAndAHalfSecondsAreContinuous() {
		for (double t : new double[] { 0, 10, 22.5, 32.5, 42.5, 52.5, 62.5 }) {
			tick(t, Math.round(t * 2));
		}

		DashboardQpsCollector.Result r = collector.current();

		assertNull(r.reason());
		assertEquals(Double.valueOf(62.5), r.windowSeconds());
		assertEquals(Double.valueOf(2.0), r.rate());
		assertEquals(2.0, r.series().get(2).get("rate"));
	}

	@Test
	void skippedRoundWithJitterStillFindsWindow() {
		// 原本約在 T−60 的那筆被略過：前後間隔 12.5 秒，往前一筆的年齡 67.5 秒
		tick(0, 0);
		for (double t = 12.5; t < 68; t += 5) {
			tick(t, Math.round(t * 4));
		}

		DashboardQpsCollector.Result r = collector.current();

		assertNull(r.reason());
		assertEquals(Double.valueOf(67.5), r.windowSeconds());
		assertEquals(Double.valueOf(4.0), r.rate());
	}

	@Test
	void windowUpperBoundIsSixtySevenAndAHalfSeconds() {
		for (double t : new double[] { 0, 8, 18, 28, 38, 48, 58, 67.5 }) {
			tick(t, Math.round(t * 2));
		}
		DashboardQpsCollector.Result r = collector.current();
		assertNull(r.reason());
		assertEquals(Double.valueOf(67.5), r.windowSeconds());
	}

	@Test
	void windowOverSixtySevenAndAHalfSecondsIsGap() {
		for (double t : new double[] { 0, 8, 18, 28, 38, 48, 58, 67.6 }) {
			tick(t, Math.round(t * 2));
		}
		DashboardQpsCollector.Result r = collector.current();
		assertEquals(QpsMonitorConf.SAMPLE_GAP, r.reason());
		assertNull(r.rate());
	}

	@Test
	void windowLowerBoundIsSixtySeconds() {
		for (double t : new double[] { 0, 10, 20, 30, 40, 50, 59.9 }) {
			tick(t, Math.round(t * 2));
		}
		assertEquals(QpsMonitorConf.WARMING_UP, collector.current().reason());

		tick(60, 120);
		DashboardQpsCollector.Result r = collector.current();
		assertNull(r.reason());
		assertEquals(Double.valueOf(60.0), r.windowSeconds());
	}

	@Test
	void staleLatestSampleIsGapUntilTicksResume() {
		steady(0, 60, 2);

		at(72.5);
		assertNull(collector.current().reason());

		at(72.6);
		DashboardQpsCollector.Result stale = collector.current();
		assertEquals(QpsMonitorConf.SAMPLE_GAP, stale.reason());
		assertNull(stale.rate());
		assertEquals(13, stale.series().size());

		tick(75, 150);
		assertEquals(QpsMonitorConf.WARMING_UP, collector.current().reason());
		for (int t = 80; t <= 135; t += 5) {
			tick(t, t * 2L);
		}
		DashboardQpsCollector.Result r = collector.current();
		assertNull(r.reason());
		assertEquals(Double.valueOf(2.0), r.rate());
		assertEquals(Double.valueOf(60.0), r.windowSeconds());
	}

	@Test
	void staleTokenMismatchIsGap() {
		steady(0, 60, 2);
		fail(65, DashboardStatusClient.TOKEN_MISMATCH);
		at(77.6);

		assertEquals(QpsMonitorConf.SAMPLE_GAP, collector.current().reason());
	}

	@Test
	void unavailableResultsNeverCarryRate() {
		assertUnavailable(QpsMonitorConf.WARMING_UP, collector.current());

		steady(0, 55, 2);
		assertUnavailable(QpsMonitorConf.WARMING_UP, collector.current());

		tick(60, 120);
		fail(65, DashboardStatusClient.FETCH_FAILED);
		assertUnavailable(QpsMonitorConf.SAMPLE_GAP, collector.current());

		fail(70, DashboardStatusClient.TOKEN_MISMATCH);
		assertUnavailable(QpsMonitorConf.TOKEN_MISMATCH, collector.current());
	}

	@Test
	void windowGapCarriesNoRate() {
		for (int t : new int[] { 0, 2, 12, 22, 32, 42, 52, 62, 70 }) {
			tick(t, t * 3L);
		}
		assertUnavailable(QpsMonitorConf.SAMPLE_GAP, collector.current());
	}

	private static void assertUnavailable(String reason, DashboardQpsCollector.Result r) {
		assertEquals(reason, r.reason());
		assertFalse(r.available());
		assertNull(r.rate());
		assertNull(r.windowSeconds());
		assertNull(r.observedFrom());
		assertNull(r.observedTo());
	}

	@Test
	void requestsGoingBackwardsBreaks() {
		steady(0, 60, 2);
		tick(65, 5);

		assertEquals(QpsMonitorConf.WARMING_UP, collector.current().reason());
	}

	@Test
	void acceptsGoingBackwardsBreaks() {
		for (int t = 0; t <= 60; t += 5) {
			tick(t, 1000, 10, t * 2L);
		}
		tick(65, 999, 10, 130);

		assertEquals(QpsMonitorConf.WARMING_UP, collector.current().reason());
	}

	@Test
	void tokenMismatchIsReported() {
		steady(0, 60, 2);
		fail(65, DashboardStatusClient.TOKEN_MISMATCH);

		assertEquals(QpsMonitorConf.TOKEN_MISMATCH, collector.current().reason());
	}

	@Test
	void pidChangeBreaks() {
		pid = "100";
		steady(0, 60, 2);
		pid = "200";
		tick(65, 130);

		assertEquals(QpsMonitorConf.WARMING_UP, collector.current().reason());
	}

	@Test
	void unreadablePidDoesNotBreak() {
		for (int t = 0; t <= 60; t += 5) {
			pid = (t / 5) % 2 == 0 ? "100" : null;
			tick(t, t * 2L);
		}

		assertNull(collector.current().reason());
	}

	@Test
	void monotonicClockGoingBackwardsBreaks() {
		steady(0, 60, 2);
		tick(59, 130);

		assertEquals(QpsMonitorConf.WARMING_UP, collector.current().reason());
	}

	@Test
	void keepsAtMost180Samples() {
		for (int i = 0; i < 200; i++) {
			tick(i * 5, i * 10L);
		}

		assertEquals(DashboardQpsCollector.MAX_SAMPLES, collector.current().series().size());
	}

	@Test
	void seriesHasPerIntervalRatesAndNoRateAtGaps() {
		tick(0, 0);
		tick(5, 10);
		tick(10, 30);
		fail(15, DashboardStatusClient.FETCH_FAILED);
		tick(20, 40);

		List<Map<String, Object>> series = collector.current().series();

		assertEquals(5, series.size());
		assertEquals(WALL0, series.get(0).get("at"));
		assertFalse(series.get(0).containsKey("rate"));
		assertEquals(2.0, series.get(1).get("rate"));
		assertEquals(4.0, series.get(2).get("rate"));
		assertFalse(series.get(3).containsKey("rate"));
		assertFalse(series.get(4).containsKey("rate"));
	}

	@Test
	void picksSampleClosestToSixtySeconds() {
		tick(0, 0);
		for (int t = 4; t <= 64; t += 5) {
			tick(t, t * 3L);
		}

		DashboardQpsCollector.Result r = collector.current();

		assertNull(r.reason());
		assertEquals(Double.valueOf(60.0), r.windowSeconds());
		assertEquals(Double.valueOf(3.0), r.rate());
	}

	@Test
	void noSampleInsideWindowIsGap() {
		for (int t : new int[] { 0, 2, 12, 22, 32, 42, 52, 62, 70 }) {
			tick(t, t * 3L);
		}

		assertEquals(QpsMonitorConf.SAMPLE_GAP, collector.current().reason());
	}

	@Test
	void notAppliedClearsAndDoesNotProbe() {
		steady(0, 60, 2);
		int calls = probeCalls;
		state = QpsMonitorConf.PENDING;

		collector.tick();

		assertEquals(calls, probeCalls);
		DashboardQpsCollector.Result r = collector.current();
		assertEquals(QpsMonitorConf.WARMING_UP, r.reason());
		assertTrue(r.series().isEmpty());
	}

	@Test
	void rateIsRoundedToTwoDecimals() {
		for (int t = 0; t <= 55; t += 5) {
			tick(t, 0);
		}
		tick(60, 200);

		assertEquals(Double.valueOf(3.33), collector.current().rate());
	}

	@Test
	void currentReturnsWhileFetchBlocks() throws Exception {
		steady(0, 60, 2);
		CountDownLatch entered = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		collector.probe = (port, token) -> {
			entered.countDown();
			await(release);
			return new DashboardStatusClient.Probe(new DashboardStatusClient.Counters(130, 130, 130), null);
		};
		at(65);
		Thread sampler = new Thread(collector::tick);
		sampler.start();
		try {
			assertTrue(entered.await(5, TimeUnit.SECONDS));

			DashboardQpsCollector.Result r = assertTimeoutPreemptively(Duration.ofSeconds(1), collector::current);

			assertNull(r.reason());
			assertEquals(13, r.series().size());
		} finally {
			release.countDown();
			sampler.join(5000);
		}
		assertEquals(14, collector.current().series().size());
	}

	@Test
	void overlappingTickIsSkipped() throws Exception {
		CountDownLatch entered = new CountDownLatch(1);
		CountDownLatch release = new CountDownLatch(1);
		collector.probe = (port, token) -> {
			probeCalls++;
			entered.countDown();
			await(release);
			return new DashboardStatusClient.Probe(new DashboardStatusClient.Counters(0, 0, 0), null);
		};
		Thread sampler = new Thread(collector::tick);
		sampler.start();
		try {
			assertTrue(entered.await(5, TimeUnit.SECONDS));

			assertTimeoutPreemptively(Duration.ofSeconds(1), () -> collector.tick());

			assertEquals(1, probeCalls);
		} finally {
			release.countDown();
			sampler.join(5000);
		}
		assertEquals(1, collector.current().series().size());
	}

	@Test
	void stateChangeDuringFetchDiscardsResult() {
		steady(0, 60, 2);
		at(65);
		collector.probe = (port, token) -> {
			state = QpsMonitorConf.DISABLED;
			return new DashboardStatusClient.Probe(new DashboardStatusClient.Counters(130, 130, 130), null);
		};

		collector.tick();

		DashboardQpsCollector.Result r = collector.current();
		assertEquals(QpsMonitorConf.WARMING_UP, r.reason());
		assertTrue(r.series().isEmpty());
	}

	@Test
	void endpointChangeDuringFetchDiscardsResult() {
		steady(0, 60, 2);
		at(65);
		collector.probe = (port, token) -> {
			endpoint = new QpsMonitorConf.Endpoint(18082, QpsMonitorConfTest.TOKEN);
			return new DashboardStatusClient.Probe(new DashboardStatusClient.Counters(130, 130, 130), null);
		};

		collector.tick();

		assertTrue(collector.current().series().isEmpty());
	}

	@Test
	void endpointChangeBetweenTicksStartsOver() {
		steady(0, 60, 2);
		endpoint = new QpsMonitorConf.Endpoint(18082, QpsMonitorConfTest.TOKEN);

		tick(65, 130);

		DashboardQpsCollector.Result r = collector.current();
		assertEquals(QpsMonitorConf.WARMING_UP, r.reason());
		assertEquals(1, r.series().size());
	}

	private static void await(CountDownLatch latch) {
		try {
			latch.await(5, TimeUnit.SECONDS);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}

	@Test
	void pidPathFromBasicOrConfigureArgs() {
		assertEquals("/run/nginx.pid", DashboardQpsCollector.pidPath(" /run/nginx.pid; ", null));
		assertNull(DashboardQpsCollector.pidPath("logs/nginx.pid", "--pid-path=/var/run/nginx.pid"));
		assertEquals("/var/run/nginx.pid",
				DashboardQpsCollector.pidPath(null, "configure arguments: --prefix=/etc/nginx --pid-path=/var/run/nginx.pid --with-http_stub_status_module"));
		assertNull(DashboardQpsCollector.pidPath(null, "configure arguments: --prefix=/etc/nginx"));
		assertNull(DashboardQpsCollector.pidPath(null, null));
	}

	@Test
	void readPidFileTrimsContent(@TempDir Path dir) throws Exception {
		Path plain = dir.resolve("plain.pid");
		Files.writeString(plain, "12345");
		Path newline = dir.resolve("newline.pid");
		Files.writeString(newline, "12345\n");
		Path text = dir.resolve("text.pid");
		Files.writeString(text, "abc\n");

		assertEquals("12345", DashboardQpsCollector.readPidFile(plain));
		assertEquals("12345", DashboardQpsCollector.readPidFile(newline));
		assertEquals("abc", DashboardQpsCollector.readPidFile(text));
	}

	@Test
	void readPidFileMissingOrUnreadableIsNull(@TempDir Path dir) {
		assertNull(DashboardQpsCollector.readPidFile(dir.resolve("missing.pid")));
		assertNull(DashboardQpsCollector.readPidFile(dir));
	}

	@Test
	void readPidFileReadsOnlyTheFirst64Bytes(@TempDir Path dir) throws Exception {
		Path big = dir.resolve("big.pid");
		Files.writeString(big, "7".repeat(100_000) + "\n");

		assertEquals("7".repeat(DashboardQpsCollector.PID_READ_LIMIT), DashboardQpsCollector.readPidFile(big));
	}
}
