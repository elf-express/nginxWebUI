package com.cym.sqlhelper.utils;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.PriorityQueue;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import org.noear.solon.annotation.Component;
import org.noear.solon.annotation.Inject;

import com.cym.config.SQLConstants;
import com.cym.model.WafEvent;
import com.cym.sqlhelper.bean.Page;
import com.cym.sqlhelper.bean.Sort;

/** Global WAF event pagination over mutually exclusive hosts from SELECT DISTINCT. */
@Component
public class WafSiteQuery {
	public static final int HOST_CHUNK = 500;
	private static final int STATEMENT_LIMIT = 160;
	private static final String CANDIDATES = "waf_site_candidates";
	private static final String NO_HOST = "(waf_event.host IS NULL OR waf_event.host = '')";

	@Inject
	SqlHelper sqlHelper;
	@Inject
	JdbcTemplate jdbcTemplate;

	public static class QueryLimit extends RuntimeException {
		private final Long count;

		public QueryLimit(Long count) {
			super("WAF_SITE_QUERY_LIMIT");
			this.count = count;
		}

		public Long count() {
			return count;
		}
	}

	/** One monotonic budget shared by all reads of a restricted PostgreSQL request. */
	public static final class ReadBudget implements AutoCloseable {
		static final ReadBudget UNLIMITED = new ReadBudget();
		private static final ScheduledThreadPoolExecutor TIMERS = timers();
		private final long start;
		private final Connection conn;
		private ScheduledFuture<?> hardStop;
		private volatile boolean cancelled;
		private volatile boolean aborted;
		private boolean closed;
		private Long exactCount;

		private static ScheduledThreadPoolExecutor timers() {
			var timers = new ScheduledThreadPoolExecutor(2, task -> {
				Thread thread = new Thread(task, "waf-site-query-deadline");
				thread.setDaemon(true);
				return thread;
			});
			timers.setRemoveOnCancelPolicy(true);
			return timers;
		}

		private ReadBudget() {
			start = 0;
			conn = null;
		}

		private ReadBudget(Connection conn, long start) {
			this.conn = conn;
			this.start = start;
			// Reserve the last half second for Hikari to discard and replace the session.
			hardStop = TIMERS.schedule(this::abort, remainingMillis(9500), TimeUnit.MILLISECONDS);
		}

		private long remainingMillis(long limit) {
			return limit - TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
		}

		private synchronized void abort() {
			if (closed) return;
			aborted = true;
			try {
				conn.abort(Runnable::run);
			} catch (SQLException ignored) {
				// The owner also evicts the connection before releasing the checkout.
			}
		}

		public interface Watch extends AutoCloseable {
			@Override void close();
		}

		public Watch watch(Statement stmt) {
			if (conn == null) return () -> {};
			check();
			// Retry if expiry races the JDBC call before the driver starts executing.
			var task = TIMERS.scheduleWithFixedDelay(() -> {
				cancelled = true;
				try {
					stmt.cancel();
				} catch (SQLException ignored) {
					// The independent hard stop handles an unresponsive connection.
				}
			}, remainingMillis(8000), 25, TimeUnit.MILLISECONDS);
			return () -> task.cancel(false);
		}

		void check() {
			if (conn != null && remainingMillis(8000) <= 0) throw new QueryLimit(exactCount);
		}

		void counted(long count) {
			if (conn != null) exactCount = count;
		}

		boolean caused(SQLException e) {
			return (cancelled && "57014".equals(e.getSQLState()))
					|| (aborted && e.getSQLState() != null && e.getSQLState().startsWith("08"));
		}

		@Override public synchronized void close() {
			if (conn == null) return;
			closed = true;
			if (hardStop != null) hardStop.cancel(false);
		}
	}

	@FunctionalInterface
	public interface SiteRead<T> {
		T read(boolean useTemporaryTable, ReadBudget budget) throws SQLException;
	}

	/** The pool lends a dedicated session; return it only after all session state is clean. */
	public <T> T withSnapshot(Connection conn, SiteRead<T> read) throws SQLException {
		long start = System.nanoTime();
		ReadBudget budget = ReadBudget.UNLIMITED;
		boolean auto = conn.getAutoCommit();
		int isolation = conn.getTransactionIsolation();
		String product = conn.getMetaData().getDatabaseProductName();
		boolean temporary = false;
		boolean transaction = false;
		Throwable original = null;
		try {
			// Probe outside the snapshot: PostgreSQL permission failures abort their transaction.
			if (!auto) {
				conn.setAutoCommit(true);
			}
			temporary = createCandidates(conn);
			if (!temporary && "PostgreSQL".equals(product)) {
				budget = new ReadBudget(conn, start);
				budget.check();
			}
			if (temporary && "PostgreSQL".equals(product)) {
				execute(conn, "CREATE INDEX ON " + CANDIDATES + " (host)");
			}
			if (!"SQLite".equals(product)) {
				conn.setTransactionIsolation(Connection.TRANSACTION_REPEATABLE_READ);
			}
			conn.setAutoCommit(false);
			transaction = true;
			if ("MySQL".equals(product)) {
				execute(conn, "START TRANSACTION WITH CONSISTENT SNAPSHOT");
			}
			T result = read.read(temporary, budget);
			budget.check();
			conn.commit();
			transaction = false;
			return result;
		} catch (SQLException | RuntimeException | Error e) {
			if (e instanceof SQLException sql && budget.caused(sql)) {
				QueryLimit limit = new QueryLimit(budget.exactCount);
				limit.initCause(e);
				original = limit;
				throw limit;
			}
			original = e;
			throw e;
		} finally {
			try {
				if (transaction) {
					conn.rollback();
				}
				conn.setAutoCommit(true);
				if (temporary) {
					String drop = "MySQL".equals(product) ? "DROP TEMPORARY TABLE " : "DROP TABLE ";
					execute(conn, drop + CANDIDATES);
				}
				if (isolation != conn.getTransactionIsolation()) {
					conn.setTransactionIsolation(isolation);
				}
				if (!auto) {
					conn.setAutoCommit(false);
				}
			} catch (SQLException | RuntimeException cleanup) {
				jdbcTemplate.evict(conn);
				if (original == null) {
					throw cleanup;
				}
				original.addSuppressed(cleanup);
			} finally {
				budget.close();
				if (budget.aborted) jdbcTemplate.evict(conn);
			}
		}
	}

	public boolean createCandidates(Connection conn) throws SQLException {
		String product = conn.getMetaData().getDatabaseProductName();
		String ddl = switch (product) {
		case "PostgreSQL" -> "CREATE TEMP TABLE " + CANDIDATES + " AS SELECT host FROM waf_event WITH NO DATA";
		case "MySQL" -> mysqlCandidateDdl(conn);
		case "SQLite" -> "CREATE TEMP TABLE " + CANDIDATES + " (host TEXT COLLATE BINARY PRIMARY KEY)";
		default -> throw new SQLException("Unsupported WAF database: " + product);
		};
		try {
			execute(conn, ddl);
			return true;
		} catch (SQLException ex) {
			if (isTemporaryPermissionDenied(product, ex)) {
				return false;
			}
			throw ex;
		}
	}

	static boolean isTemporaryPermissionDenied(String product, SQLException ex) {
		if ("PostgreSQL".equals(product)) {
			return "42501".equals(ex.getSQLState());
		}
		if ("MySQL".equals(product)) {
			return switch (ex.getErrorCode()) {
			case 1044, 1142, 1143, 1227 -> true;
			default -> false;
			};
		}
		return false;
	}

	private static String mysqlCandidateDdl(Connection conn) throws SQLException {
		String query = "SELECT character_set_name, collation_name FROM information_schema.columns"
				+ " WHERE table_schema = DATABASE() AND table_name = 'waf_event' AND column_name = 'host'";
		try (Statement stmt = conn.createStatement(); ResultSet r = stmt.executeQuery(query)) {
			if (!r.next()) {
				throw new SQLException("Missing waf_event.host column metadata");
			}
			String charset = r.getString(1);
			String collation = r.getString(2);
			if (charset == null || collation == null || !charset.matches("[A-Za-z0-9_]+") || !collation.matches("[A-Za-z0-9_]+")) {
				throw new SQLException("Invalid waf_event.host collation metadata");
			}
			return "CREATE TEMPORARY TABLE " + CANDIDATES + " (host TEXT CHARACTER SET `" + charset
					+ "` COLLATE `" + collation + "` NOT NULL, INDEX(host(191)))";
		}
	}

	private static void execute(Connection conn, String sql) throws SQLException {
		try (Statement stmt = conn.createStatement()) {
			stmt.execute(sql);
		}
	}

	/** @param includeNoHost 另外併入沒有 Host（null 或空字串）的事件；distinctSiteHosts 不含空白 host，兩者不重疊 */
	public Page<WafEvent> findPage(Connection conn, ConditionAndWrapper filters, Sort sort, Page<WafEvent> page,
			List<String> distinctSiteHosts, boolean includeNoHost, boolean useTemporaryTable, ReadBudget budget) throws SQLException {
		if (distinctSiteHosts.isEmpty() && !includeNoHost) {
			budget.counted(0);
			page.setCount(0L);
			page.setRecords(List.of());
			return page;
		}
		List<String> params = new ArrayList<>();
		String filter = filters.build(params);
		String where = filter.isEmpty() ? " WHERE " : " WHERE (" + filter + ") AND ";
		long offset = (long) (page.getCurr() - 1) * page.getLimit();
		if (!useTemporaryTable) {
			return fallback(conn, where, params, sort, page, distinctSiteHosts, includeNoHost, offset, budget);
		}
		for (int i = 0; i < distinctSiteHosts.size(); i += HOST_CHUNK) {
			List<String> hosts = distinctSiteHosts.subList(i, Math.min(i + HOST_CHUNK, distinctSiteHosts.size()));
			String values = String.join(",", Collections.nCopies(hosts.size(), "(?)"));
			try (PreparedStatement stmt = conn.prepareStatement("INSERT INTO " + CANDIDATES + " (host) VALUES " + values)) {
				bind(stmt, hosts);
				stmt.executeUpdate();
			}
		}
		String site = "EXISTS (SELECT 1 FROM " + CANDIDATES + " t WHERE waf_event.host = t.host)";
		String from = " FROM waf_event" + where + (includeNoHost ? "(" + site + " OR " + NO_HOST + ")" : site);
		try (PreparedStatement stmt = conn.prepareStatement("SELECT COUNT(*)" + from)) {
			bind(stmt, params);
			try (ResultSet r = stmt.executeQuery()) {
				r.next();
				page.setCount(r.getLong(1));
			}
		}
		if (offset < page.getCount()) {
			String query = "SELECT *" + from + sort + " LIMIT " + page.getLimit() + " OFFSET " + offset;
			page.setRecords(sqlHelper.buildObjects(jdbcTemplate.queryForList(conn, query, params), WafEvent.class));
		} else {
			page.setRecords(List.of());
		}
		return page;
	}

	private record Key(String time, long id, String rawId) {
	}

	private static final class Batch {
		/** null：沒有 Host 的事件 */
		final List<String> hosts;
		final ArrayDeque<Key> keys = new ArrayDeque<>();
		long total;
		long fetched;

		Batch(List<String> hosts) {
			this.hosts = hosts;
		}
	}

	private Page<WafEvent> fallback(Connection conn, String where, List<String> params, Sort sort, Page<WafEvent> page,
			List<String> hosts, boolean includeNoHost, long offset, ReadBudget budget) throws SQLException {
		// 沒有 Host 的事件只當一個額外批次；加進每一批會重複計數
		int batches = (hosts.size() + HOST_CHUNK - 1) / HOST_CHUNK + (includeNoHost ? 1 : 0);
		if (batches > STATEMENT_LIMIT) {
			throw new QueryLimit(null);
		}
		boolean nullsFirst = "PostgreSQL".equals(conn.getMetaData().getDatabaseProductName());
		Comparator<String> times = nullsFirst ? Comparator.nullsFirst(Comparator.reverseOrder())
				: Comparator.nullsLast(Comparator.reverseOrder());
		Comparator<Key> order = Comparator.comparing(Key::time, times).thenComparing(Key::id, Comparator.reverseOrder());
		PriorityQueue<Batch> queue = new PriorityQueue<>(Comparator.comparing(b -> b.keys.element(), order));
		int size = page.getLimit();
		long total = 0;
		for (int i = 0; i < batches; i++) {
			int first = i * HOST_CHUNK;
			Batch b = new Batch(first < hosts.size() ? hosts.subList(first, Math.min(first + HOST_CHUNK, hosts.size())) : null);
			readKeys(conn, where, params, sort, size, b, null, nullsFirst, budget);
			total += b.total;
			if (!b.keys.isEmpty()) {
				queue.add(b);
			}
		}
		budget.counted(total);
		budget.check();
		page.setCount(total);
		page.setRecords(List.of());
		if (offset >= total) {
			return page;
		}
		long end = Math.min(total, offset + size);
		if (batches + (end - 1) / size > STATEMENT_LIMIT) {
			throw new QueryLimit(total);
		}
		List<String> ids = new ArrayList<>();
		for (long position = 0; position < end; position++) {
			Batch batch = queue.remove();
			Key key = batch.keys.remove();
			if (position >= offset) {
				ids.add(key.rawId());
			}
			if (position + 1 < end && batch.keys.isEmpty() && batch.fetched < batch.total) {
				readKeys(conn, where, params, sort, size, batch, key, nullsFirst, budget);
			}
			if (!batch.keys.isEmpty()) {
				queue.add(batch);
			}
		}
		String query = "SELECT * FROM waf_event WHERE id IN (" + marks(ids.size()) + ")";
		Map<String, WafEvent> events = new HashMap<>();
		for (WafEvent event : sqlHelper.buildObjects(jdbcTemplate.queryForList(conn, query, ids, budget), WafEvent.class)) {
			events.put(event.getId(), event);
		}
		page.setRecords(ids.stream().map(events::get).toList());
		return page;
	}

	private static String marks(int count) {
		return String.join(",", Collections.nCopies(count, "?"));
	}

	private static void bind(PreparedStatement stmt, List<String> values) throws SQLException {
		for (int i = 0; i < values.size(); i++) {
			stmt.setString(i + 1, values.get(i));
		}
	}

	private static void readKeys(Connection conn, String where, List<String> params, Sort sort, int size,
			Batch batch, Key cursor, boolean nullsFirst, ReadBudget budget) throws SQLException {
		List<String> values = new ArrayList<>(params);
		boolean noHost = batch.hosts == null;
		boolean hostArray = nullsFirst && !noHost;
		if (!nullsFirst && !noHost) values.addAll(batch.hosts);
		String projection = cursor == null ? "id,event_time,COUNT(*) OVER()" : "id,event_time";
		String from = noHost ? " FROM waf_event" + where + NO_HOST : hostArray
				? " FROM unnest(?::text[]) h(host) CROSS JOIN LATERAL (SELECT id,event_time FROM waf_event"
						+ where + "waf_event.host=h.host) matched WHERE TRUE"
				: " FROM waf_event" + where + "host IN (" + marks(batch.hosts.size()) + ")";
		String sql = "SELECT " + projection + from;
		if (cursor != null) {
			String smallerId = "CAST(id AS " + SQLConstants.ORDER_TYPE_INT + ") < CAST(? AS " + SQLConstants.ORDER_TYPE_INT + ")";
			if (cursor.time() == null) {
				sql += " AND ((event_time IS NULL AND " + smallerId + ")" + (nullsFirst ? " OR event_time IS NOT NULL)" : ")");
			} else {
				sql += " AND (event_time < ? OR (event_time = ? AND " + smallerId + ")" + (nullsFirst ? ")" : " OR event_time IS NULL)");
				values.add(cursor.time());
				values.add(cursor.time());
			}
			values.add(cursor.rawId());
		}
		budget.check();
		java.sql.Array hosts = hostArray ? conn.createArrayOf("text", batch.hosts.toArray()) : null;
		try (PreparedStatement stmt = conn.prepareStatement(sql + sort + " LIMIT " + size);
				var watch = budget.watch(stmt)) {
			int index = 1;
			if (hosts != null) stmt.setArray(index++, hosts);
			for (String value : values) stmt.setString(index++, value);
			try (ResultSet r = stmt.executeQuery()) {
				while (r.next()) {
					batch.keys.add(new Key(r.getString(2), r.getLong(1), r.getString(1)));
					if (cursor == null) {
						batch.total = r.getLong(3);
					}
					batch.fetched++;
				}
			}
		} finally {
			if (hosts != null) hosts.free();
		}
	}
}
