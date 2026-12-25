package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.sql.Connection;
import java.sql.SQLException;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Param;

/** E-659：SqlHelper.runInTx 把一段多步讀寫放進同一個交易；連線池上限 1，用真的資料庫驗證 */
class RunInTxTest {
	private WafDatabaseFixture db;

	@BeforeEach
	void setUp() throws Exception {
		db = WafDatabaseFixture.open();
		db.tableUtils.initTable(Param.class);
	}

	@AfterEach
	void tearDown() {
		db.close();
	}

	@Test
	void commitsAllWritesOnOneConnection() throws Exception {
		long before = db.borrows();

		db.sqlHelper.runInTx(() -> {
			db.sqlHelper.insert(param("a"));
			db.sqlHelper.insert(param("b"));
			assertEquals(2, db.sqlHelper.findAll(Param.class).size());
		});

		assertEquals(1, db.borrows() - before);
		assertEquals(2, stored());
	}

	@Test
	void rollsBackAndRethrowsTheSameException() throws Exception {
		IllegalStateException exception = new IllegalStateException("stop");
		assertSame(exception, assertThrows(IllegalStateException.class, () -> db.sqlHelper.runInTx(() -> {
			db.sqlHelper.insert(param("a"));
			throw exception;
		})));
		assertEquals(0, stored());

		AssertionError error = new AssertionError("stop");
		assertSame(error, assertThrows(AssertionError.class, () -> db.sqlHelper.runInTx(() -> {
			db.sqlHelper.insert(param("a"));
			throw error;
		})));
		assertEquals(0, stored());
	}

	@Test
	void nestedRunInTxJoinsOuter() throws Exception {
		assertThrows(IllegalStateException.class, () -> db.sqlHelper.runInTx(() -> {
			db.sqlHelper.runInTx(() -> db.sqlHelper.insert(param("a")));
			throw new IllegalStateException("stop");
		}));

		assertEquals(0, stored());
	}

	@Test
	void nestedSaveAllInTxJoinsOuter() throws Exception {
		assertThrows(IllegalStateException.class, () -> db.sqlHelper.runInTx(() -> {
			db.sqlHelper.saveAllInTx(List.of(param("a"), param("b")));
			throw new IllegalStateException("stop");
		}));

		assertEquals(0, stored());
	}

	@Test
	void caughtNestedFailureStillRollsBackOuter() throws Exception {
		IllegalStateException failure = new IllegalStateException("stop");

		RuntimeException thrown = assertThrows(RuntimeException.class, () -> db.sqlHelper.runInTx(() -> {
			db.sqlHelper.insert(param("outer"));
			assertSame(failure, assertThrows(IllegalStateException.class, () -> db.sqlHelper.runInTx(() -> {
				db.sqlHelper.insert(param("inner"));
				throw failure;
			})));
		}));

		assertSame(failure, thrown.getCause());
		assertEquals(0, stored());

		db.sqlHelper.runInTx(() -> db.sqlHelper.insert(param("next")));
		assertEquals(1, stored());
	}

	@Test
	void caughtNestedBatchFailureStillRollsBackOuter() throws Exception {
		List<String> sqls = List.of("INSERT INTO param (id, name) VALUES (?, ?)", "INSERT INTO no_such_table (id) VALUES (?)");
		List<Object[]> params = List.of(new Object[] { "1", "a" }, new Object[] { "2" });

		assertThrows(RuntimeException.class, () -> db.sqlHelper.runInTx(
				() -> assertThrows(RuntimeException.class, () -> db.jdbcTemplate.executeInTx(sqls, params))));

		assertEquals(0, stored());
	}

	@Test
	void saveAllInTxStillCommitsOnceAfterFailure() throws Exception {
		failOnce();
		AtomicInteger commits = new AtomicInteger();
		db.observe((connection, operation, sql, hosts) -> {
			if ("commit".equals(operation)) {
				commits.incrementAndGet();
			}
		});

		db.sqlHelper.saveAllInTx(List.of(param("a"), param("b")));

		db.observe(null);
		assertEquals(1, commits.get());
		assertEquals(2, stored());
	}

	@Test
	void commitFailureRollsBackAndThrows() throws Exception {
		SQLException failure = new SQLException("commit failed");
		db.observe((connection, operation, sql, hosts) -> {
			if ("commit".equals(operation)) {
				throw failure;
			}
		});

		RuntimeException thrown = assertThrows(RuntimeException.class,
				() -> db.sqlHelper.runInTx(() -> db.sqlHelper.insert(param("a"))));

		db.observe(null);
		assertSame(failure, thrown.getCause());
		assertEquals(0, stored());
	}

	@Test
	void connectionIsReusableAfterFailure() throws Exception {
		failOnce();

		List<Param> found = CompletableFuture.supplyAsync(() -> db.sqlHelper.findAll(Param.class)).get(5, TimeUnit.SECONDS);

		assertEquals(0, found.size());
		try (Connection connection = db.dataSource.getConnection()) {
			assertTrue(connection.getAutoCommit());
		}
	}

	private void failOnce() {
		assertThrows(IllegalStateException.class, () -> db.sqlHelper.runInTx(() -> {
			db.sqlHelper.insert(param("x"));
			throw new IllegalStateException("stop");
		}));
	}

	private int stored() throws SQLException {
		return db.rows("SELECT * FROM param").size();
	}

	private static Param param(String name) {
		Param param = new Param();
		param.setName(name);
		param.setValue("v");
		return param;
	}
}
