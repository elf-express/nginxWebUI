package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.config.HomeConfig;
import com.cym.ext.ConfExt;
import com.cym.model.Location;
import com.cym.model.Param;
import com.cym.model.Server;
import com.cym.model.Stream;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.CrowdSecCredentials;

import cn.hutool.core.util.ReflectUtil;

/** 監控區塊只跟 qpsMonitorState 走，且一律放在主設定檔 http 區塊最後（E-485） */
class QpsMonitorBuildConfTest {
	private static final String TOKEN = QpsMonitorConfTest.TOKEN;
	private static final String BLOCK = "    server {\n"
			+ "        listen 127.0.0.1:18081;\n"
			+ "        access_log off;\n"
			+ "        location = /__nginxwebui_status {\n"
			+ "            stub_status;\n"
			+ "            add_header X-NWU-Status-Token " + TOKEN + " always;\n"
			+ "        }\n"
			+ "        location / {\n"
			+ "            return 404;\n"
			+ "        }\n"
			+ "    }\n"
			+ "}";

	@TempDir
	Path tmp;

	private ConfService conf;
	private InMemorySqlHelper sql;
	private final Map<String, String> env = new HashMap<>();
	private final Map<String, String> settings = new HashMap<>();
	private final Set<String> modules = new HashSet<>(Set.of("ndk_http_module", "ngx_http_lua_module"));
	private final List<Server> httpServers = new ArrayList<>();

	@BeforeEach
	void setUp() throws Exception {
		String home = tmp.resolve("home").toString().replace('\\', '/') + "/";
		Files.createDirectories(tmp.resolve("home"));
		Path marker = tmp.resolve("nwu_crowdsec.lua");
		Files.writeString(marker, "-- marker");

		HomeConfig homeConfig = new HomeConfig();
		homeConfig.home = home;

		sql = new InMemorySqlHelper();
		SettingService settingService = new SettingService() {
			@Override
			public String get(String key) {
				return settings.get(key);
			}
		};
		NginxService nginxService = new NginxService() {
			@Override
			public boolean hasModule(String keyword) {
				return modules.contains(keyword);
			}

			@Override
			public List<String> getEnabledModulePaths() {
				return List.of();
			}
		};

		CrowdSecNginxConf crowdsec = new CrowdSecNginxConf();
		ReflectUtil.setFieldValue(crowdsec, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(crowdsec, "settingService", settingService);
		ReflectUtil.setFieldValue(crowdsec, "nginxService", nginxService);
		ReflectUtil.setFieldValue(crowdsec, "credentials", new CrowdSecCredentials(env::get, tmp.resolve("no-secrets")));
		ReflectUtil.setFieldValue(crowdsec, "markerPath", marker.toString());

		conf = new ConfService();
		ReflectUtil.setFieldValue(conf, "sqlHelper", sql);
		UpstreamService upstreams = new UpstreamService();
		ReflectUtil.setFieldValue(upstreams, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "upstreamService", upstreams);
		ReflectUtil.setFieldValue(conf, "settingService", settingService);
		ReflectUtil.setFieldValue(conf, "nginxService", nginxService);
		ReflectUtil.setFieldValue(conf, "homeConfig", homeConfig);
		ReflectUtil.setFieldValue(conf, "crowdSecNginxConf", crowdsec);
		ReflectUtil.setFieldValue(conf, "serverService", new ServerService() {
			@Override
			public List<Server> getListByProxyType(String[] types) {
				return httpServers.stream().filter(server -> List.of(types).contains(String.valueOf(server.getProxyType()))).toList();
			}

			@Override
			public List<Location> getLocationByServerId(String serverId) {
				return List.of();
			}
		});
		ReflectUtil.setFieldValue(conf, "paramService", new ParamService() {
			@Override
			public List<Param> getListByTypeId(String id, String type) {
				return List.of();
			}
		});
		TemplateService templates = new TemplateService();
		ReflectUtil.setFieldValue(templates, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "templateService", templates);
		DenyAllowService denyAllow = new DenyAllowService();
		ReflectUtil.setFieldValue(denyAllow, "sqlHelper", sql);
		ReflectUtil.setFieldValue(conf, "denyAllowService", denyAllow);

		Server server = new Server();
		server.setProxyType(0);
		server.setListen("80");
		server.setServerName("example.test");
		server.setEnable(true);
		server.setIpv6(0);
		server.setSsl(0);
		server.setDef(0);
		server.setProxyProtocol(0);
		sql.insertOrUpdate(server);
		httpServers.add(server);

		settings.put(QpsMonitorConf.TOKEN_KEY, TOKEN);
		settings.put(QpsMonitorConf.PORT_KEY, "18081");
	}

	@Test
	void pendingHasNoBlock() {
		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.PENDING);

		String main = conf.buildConf(false, false).getConf();

		assertFalse(main.contains(QpsMonitorConf.PATH), main);
	}

	@Test
	void disabledAndFailedHaveNoBlock() {
		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.DISABLED);
		assertFalse(conf.buildConf(false, false).getConf().contains(QpsMonitorConf.PATH));

		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.failed("verifyFailed"));
		assertFalse(conf.buildConf(false, false).getConf().contains(QpsMonitorConf.PATH));
	}

	@Test
	void appliedPutsBlockAtEndOfHttp() {
		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);

		String main = conf.buildConf(false, false).getConf();

		int site = main.indexOf("server_name example.test");
		int block = main.indexOf(BLOCK);
		assertTrue(site >= 0, main);
		assertTrue(block > site, main);
		assertFalse(main.contains("access_by_lua_block"), main);
	}

	@Test
	void applyingAlsoEmitsBlock() {
		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLYING);

		assertTrue(conf.buildConf(false, false).getConf().contains(BLOCK));
	}

	@Test
	void decomposeKeepsBlockInMainFile() {
		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);

		ConfExt ext = conf.buildConf(true, false);

		assertTrue(ext.getConf().contains(BLOCK), ext.getConf());
		assertTrue(ext.getFileList().stream().noneMatch(f -> f.getConf().contains(QpsMonitorConf.PATH)));
	}

	@Test
	void explicitOverrideIgnoresState() {
		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.PENDING);
		assertTrue(conf.buildConf(false, false, true).getConf().contains(BLOCK));

		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		assertFalse(conf.buildConf(false, false, false).getConf().contains(QpsMonitorConf.PATH));
	}

	@Test
	void crowdSecActiveSkipsBouncerInsideMonitor() {
		env.put("CROWDSEC_BOUNCER_KEY", "s3cr3t-bouncer-key-123456");
		env.put("CROWDSEC_LAPI_URL", "http://crowdsec:8080/");
		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);

		String main = conf.buildConf(false, false).getConf();

		assertTrue(main.contains("include conf.d/crowdsec_http.conf;"), main);
		assertTrue(main.contains("            access_by_lua_block {\n                return\n            }\n"), main);
	}

	@Test
	void missingStateHasNoBlock() {
		assertNull(settings.get(QpsMonitorConf.STATE_KEY));

		assertFalse(conf.buildConf(false, false).getConf().contains("__nginxwebui_status"));
		assertFalse(conf.buildConf(true, false).getConf().contains("__nginxwebui_status"));
	}

	@Test
	void repeatedBuildsAreIdentical() {
		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);

		for (boolean decompose : new boolean[] { false, true }) {
			String first = conf.buildConf(decompose, false).getConf();
			String second = conf.buildConf(decompose, false).getConf();

			assertTrue(first.contains(BLOCK), first);
			assertEquals(first, second, "decompose " + decompose);
		}
	}

	@Test
	void streamConfigKeepsBlockAtEndOfHttpOnly() {
		Stream stream = new Stream();
		stream.setName("proxy_timeout");
		stream.setValue("30s");
		stream.setSeq(1L);
		sql.insertOrUpdate(stream);
		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);

		String main = conf.buildConf(false, false).getConf();

		int block = main.indexOf(BLOCK);
		int streamStart = main.indexOf("stream {");
		assertTrue(block >= 0, main);
		assertTrue(streamStart >= 0, main);
		assertTrue(main.contains("proxy_timeout 30s;"), main);
		assertTrue(block + BLOCK.length() <= streamStart, main);
		assertFalse(main.substring(streamStart).contains(QpsMonitorConf.PATH), main);
		assertEquals(main.indexOf(QpsMonitorConf.PATH), main.lastIndexOf(QpsMonitorConf.PATH), main);
	}

	@Test
	void invalidTokenSkipsBlockButStillBuilds() {
		settings.put(QpsMonitorConf.STATE_KEY, QpsMonitorConf.APPLIED);
		settings.put(QpsMonitorConf.TOKEN_KEY, "bad token");

		ConfExt ext = conf.buildConf(false, false);

		assertNotNull(ext);
		assertFalse(ext.getConf().contains(QpsMonitorConf.PATH), ext.getConf());
		assertTrue(ext.getConf().contains("server_name example.test"), ext.getConf());
	}
}
