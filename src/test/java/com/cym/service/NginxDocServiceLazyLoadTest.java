package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.Test;

class NginxDocServiceLazyLoadTest {
	@Test
	void loadsOnceEvenWhenCalledConcurrently() throws Exception {
		AtomicInteger loads = new AtomicInteger();
		NginxDocService svc = new NginxDocService() {
			@Override
			public void loadFromClasspath() {
				loads.incrementAndGet();
				try {
					Thread.sleep(100);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
				}
				super.loadFromClasspath();
			}
		};
		CountDownLatch start = new CountDownLatch(1);
		ExecutorService pool = Executors.newFixedThreadPool(8);
		List<Future<?>> futures = new ArrayList<>();
		for (int i = 0; i < 8; i++) {
			futures.add(pool.submit(() -> {
				start.await();
				svc.ensureLoaded();
				return null;
			}));
		}
		start.countDown();
		for (Future<?> f : futures) {
			f.get();
		}
		pool.shutdown();
		assertEquals(1, loads.get());
	}

	@Test
	void loadSharesTheLockWithEnsureLoaded() throws Exception {
		// 啟動時的 loadFromClasspath 與第一次 AI 修正的 ensureLoaded 重疊時，不能同時改同一組索引
		assertTrue(java.lang.reflect.Modifier.isSynchronized(NginxDocService.class.getMethod("load", List.class).getModifiers()));
	}

	@Test
	void anEmptyLoadCanBeRetried() {
		AtomicInteger loads = new AtomicInteger();
		NginxDocService svc = new NginxDocService() {
			@Override
			public void loadFromClasspath() {
				if (loads.incrementAndGet() == 1) {
					load(List.of());
				} else {
					super.loadFromClasspath();
				}
			}
		};
		svc.ensureLoaded();
		assertEquals(0, svc.size());
		svc.ensureLoaded();
		assertEquals(2, loads.get());
		assertTrue(svc.size() > 900);
		svc.ensureLoaded();
		assertEquals(2, loads.get());
	}

	@Test
	void skipsWhenAlreadyLoadedByMcpStartup() {
		AtomicInteger loads = new AtomicInteger();
		NginxDocService svc = new NginxDocService() {
			@Override
			public void loadFromClasspath() {
				loads.incrementAndGet();
				super.loadFromClasspath();
			}
		};
		svc.loadFromClasspath();
		int sizeAfterStartup = svc.size();
		svc.ensureLoaded();
		svc.ensureLoaded();
		assertEquals(1, loads.get());
		assertEquals(sizeAfterStartup, svc.size());
	}

	@Test
	void loadsTheSameIndexAsLoadFromClasspath() {
		NginxDocService eager = new NginxDocService();
		eager.loadFromClasspath();
		NginxDocService lazy = new NginxDocService();
		lazy.ensureLoaded();
		assertTrue(lazy.size() > 900);
		assertEquals(eager.size(), lazy.size());
		for (String name : List.of("gzip", "proxy_pass", "limit_req_zone", "listen")) {
			assertFalse(lazy.directive(name).isEmpty(), name);
			assertEquals(eager.directive(name), lazy.directive(name), name);
		}
		assertTrue(lazy.directive("gzp").isEmpty());
	}
}
