package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.testsupport.InMemorySqlHelper;

import cn.hutool.core.util.ReflectUtil;

/** E-628：編輯 server 時 location 描述先用舊 id 對回，再退回 path＋type；寫入前清掉送來的 id。 */
class ServerServiceTest {
	private InMemorySqlHelper sql;
	private ServerService service;

	@BeforeEach
	void setUp() {
		sql = new InMemorySqlHelper();
		service = new ServerService();
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
	}

	@Test
	void locationDescrFollowsIdWhenPathOrTypeChanges() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, "d");

		service.addOver(server("s1"), "[]", locations(sent("L1", "/b", 0)));

		List<Location> now = stored("s1");
		assertEquals(1, now.size());
		assertEquals("/b", now.get(0).getPath());
		assertEquals("d", now.get(0).getDescr());
		assertNotEquals("L1", now.get(0).getId());

		String keptId = now.get(0).getId();
		service.addOver(server("s1"), "[]", locations(sent(keptId, "/b", 1)));

		now = stored("s1");
		assertEquals(1, now.size());
		assertEquals(1, now.get(0).getType());
		assertEquals("d", now.get(0).getDescr());
	}

	@Test
	void locationDescrFallsBackToPathAndType() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, "d");

		service.addOver(server("s1"), "[]", locations(sent(null, "/a", 0)));
		assertEquals("d", stored("s1").get(0).getDescr());

		service.addOver(server("s1"), "[]", locations(sent("no-such-id", "/a", 0)));
		assertEquals("d", stored("s1").get(0).getDescr());
	}

	@Test
	void idMatchWinsOverPathMatch() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, "d1");
		seedLocation("s1", "L2", "/b", 0, "d2");

		service.addOver(server("s1"), "[]", locations(sent("L1", "/b", 0)));

		assertEquals("d1", stored("s1").get(0).getDescr());
	}

	@Test
	void idMatchWithoutDescrDoesNotFallBack() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, null);
		seedLocation("s1", "L2", "/b", 0, "d2");

		service.addOver(server("s1"), "[]", locations(sent("L1", "/b", 0)));

		assertNull(stored("s1").get(0).getDescr());
	}

	@Test
	void locationIdOfAnotherServerIsIgnored() {
		seedServer("s1");
		seedServer("s2");
		seedLocation("s2", "L2", "/p", 0, "x");

		service.addOver(server("s1"), "[]", locations(sent("L2", "/q", 0)));

		List<Location> mine = stored("s1");
		assertEquals(1, mine.size());
		assertNull(mine.get(0).getDescr());
		Location other = sql.findById("L2", Location.class);
		assertNotNull(other);
		assertEquals("s2", other.getServerId());
		assertEquals("/p", other.getPath());
		assertEquals("x", other.getDescr());
	}

	@Test
	void locationIdIsClearedBeforeInsert() {
		seedServer("s1");

		service.addOver(server("s1"), "[]", locations(sent("ext-1", "/a", 0)));

		List<Location> now = stored("s1");
		assertEquals(1, now.size());
		assertNotEquals("ext-1", now.get(0).getId());
	}

	@Test
	void locationParamsStayOnNewLocationId() {
		seedServer("s1");
		Location l = sent("ext-1", "/a", 0);
		l.setLocationParamJson("[{\"name\":\"proxy_read_timeout\",\"value\":\"60s\"}]");

		service.addOver(server("s1"), "[]", locations(l));

		Location now = stored("s1").get(0);
		List<Param> params = sql.findAll(Param.class);
		assertEquals(1, params.size());
		assertEquals(now.getId(), params.get(0).getLocationId());
		assertNotEquals("ext-1", params.get(0).getLocationId());
	}

	@Test
	void nullPathOrTypeDoesNotThrow() {
		seedServer("s1");
		seedLocation("s1", "L1", null, null, "old");

		assertDoesNotThrow(() -> service.addOver(server("s1"), "[]", locations(sent(null, "/x", 0))));

		assertNull(stored("s1").get(0).getDescr());

		// path 相同、只有舊 type 為 null：不可在比 type 時丟例外
		seedServer("s3");
		seedLocation("s3", "L3", "/x", null, "old");
		assertDoesNotThrow(() -> service.addOver(server("s3"), "[]", locations(sent(null, "/x", 0))));
		assertNull(stored("s3").get(0).getDescr());
	}

	@Test
	void sentLocationDescrIsNotAdopted() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, "d");
		Location withDescr = sent(null, "/a", 0);
		withDescr.setDescr("x");

		service.addOver(server("s1"), "[]", locations(withDescr));
		assertEquals("d", stored("s1").get(0).getDescr());

		Location unmatched = sent(null, "/zzz", 0);
		unmatched.setDescr("x");
		service.addOver(server("s1"), "[]", locations(unmatched));
		assertNull(stored("s1").get(0).getDescr());
	}

	@Test
	void oversizedStoredLocationDescrSurvivesEdit() {
		seedServer("s1");
		String longDescr = "字".repeat(1500);
		seedLocation("s1", "L1", "/a", 0, longDescr);

		service.addOver(server("s1"), "[]", locations(sent("L1", "/b", 0)));

		List<Location> now = stored("s1");
		assertEquals(1, now.size());
		assertEquals("/b", now.get(0).getPath());
		assertEquals(longDescr, now.get(0).getDescr());
	}

	@Test
	void claimedOldLocationIsNotCopiedByPathFallback() {
		seedServer("s1");
		seedLocation("s1", "L1", "/a", 0, "d");

		service.addOver(server("s1"), "[]", locations(sent("L1", "/b", 0), sent(null, "/a", 0)));
		assertEquals("d", descrOf("/b"));
		assertNull(descrOf("/a"));

		seedServer("s2");
		seedLocation("s2", "L1", "/a", 0, "d");
		service.addOver(server("s2"), "[]", locations(sent(null, "/a", 0), sent("L1", "/b", 0)));
		List<Location> now = stored("s2");
		assertEquals(2, now.size());
		for (Location l : now) {
			assertEquals("/b".equals(l.getPath()) ? "d" : null, l.getDescr());
		}
	}

	private String descrOf(String path) {
		for (Location l : stored("s1")) {
			if (path.equals(l.getPath())) {
				return l.getDescr();
			}
		}
		throw new AssertionError("no location " + path);
	}

	private void seedServer(String id) {
		Server s = server(id);
		sql.insertOrUpdate(s);
	}

	private static Server server(String id) {
		Server s = new Server();
		s.setId(id);
		s.setProxyType(0);
		s.setListen("80");
		return s;
	}

	/** 舊資料直接寫入（InMemorySqlHelper 沿用指定的 id）；新資料另外 new，不與舊資料共用參考 */
	private void seedLocation(String serverId, String id, String path, Integer type, String descr) {
		Location l = new Location();
		l.setId(id);
		l.setServerId(serverId);
		l.setPath(path);
		l.setType(type);
		l.setDescr(descr);
		sql.insertOrUpdate(l);
	}

	private static Location sent(String id, String path, Integer type) {
		Location l = new Location();
		l.setId(id);
		l.setPath(path);
		l.setType(type);
		return l;
	}

	private static List<Location> locations(Location... ls) {
		return new ArrayList<>(List.of(ls));
	}

	private List<Location> stored(String serverId) {
		List<Location> out = new ArrayList<>();
		for (Location l : sql.findAll(Location.class)) {
			if (serverId.equals(l.getServerId())) {
				out.add(l);
			}
		}
		return out;
	}
}
