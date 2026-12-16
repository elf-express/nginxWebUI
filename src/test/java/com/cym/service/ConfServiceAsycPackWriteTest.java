package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.ext.AsycPack;
import com.cym.model.Param;
import com.cym.model.Stream;
import com.cym.model.Template;
import com.cym.model.Upstream;
import com.cym.sqlhelper.utils.ConditionWrapper;
import com.cym.sqlhelper.utils.SqlHelper;

class ConfServiceAsycPackWriteTest {
	private final RecordingSqlHelper sql = new RecordingSqlHelper();
	private final ConfService service = new ConfService();
	private final AsycPack pack = new AsycPack();

	ConfServiceAsycPackWriteTest() {
		service.sqlHelper = sql;
		pack.setUpstreamList(List.of(new Upstream()));
		pack.setUpstreamServerList(List.of());
		pack.setStreamList(List.of(new Stream()));
		pack.setTemplateList(List.of());
		pack.setParamList(List.of(new Param()));
	}

	@Test
	void streamFailurePreservesEarlierWritesAndStopsBeforeTemplate() {
		sql.failOn = Stream.class;
		AsycPackWriteException error = assertThrows(AsycPackWriteException.class, () -> service.setAsycPack(pack));
		assertEquals("streamList", error.getSegment());
		assertSame(sql.failure, error.getCause());
		assertEquals(pack.getUpstreamList(), sql.inserted);
		assertFalse(sql.deleted.contains(Template.class));
	}

	@Test
	void missingParamsFailAfterTemplateReplacement() {
		pack.setParamList(null);
		AsycPackWriteException error = assertThrows(AsycPackWriteException.class, () -> service.setAsycPack(pack));
		assertEquals("paramList", error.getSegment());
		assertInstanceOf(NullPointerException.class, error.getCause());
		assertTrue(sql.deleted.contains(Param.class));
	}

	@Test
	void validPackWritesThroughLastProvidedList() {
		assertDoesNotThrow(() -> service.setAsycPack(pack));
		assertEquals(List.of(pack.getUpstreamList().get(0), pack.getStreamList().get(0), pack.getParamList().get(0)), sql.inserted);
	}

	private static final class RecordingSqlHelper extends SqlHelper {
		final List<Class<?>> deleted = new ArrayList<>();
		final List<Object> inserted = new ArrayList<>();
		final RuntimeException failure = new RuntimeException("insert failed");
		Class<?> failOn;

		@Override
		public void deleteByQuery(ConditionWrapper condition, Class<?> type) {
			deleted.add(type);
		}

		@Override
		public <T> void insertAll(List<T> rows) {
			for (T row : rows) {
				if (row.getClass() == failOn) {
					throw failure;
				}
				inserted.add(row);
			}
		}
	}
}
