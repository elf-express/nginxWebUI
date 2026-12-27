package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import com.cym.ext.LogEntry;

class LogDiscoveryServiceTest {
    @TempDir Path tmp;
    final LogDiscoveryService service = new LogDiscoveryService();
    final Map<String, String> values = new HashMap<>();

    @BeforeEach void setUp() {
        service.settingService = new SettingService() {
            @Override public String get(String key) { return values.get(key); }
        };
    }

    private Path write(String name, String content) throws IOException {
        Path file = tmp.resolve(name);
        Files.createDirectories(file.getParent());
        return Files.writeString(file, content);
    }

    private void mainConf(String content) throws IOException {
        values.put("nginxPath", write("nginx.conf", content).toString());
    }

    /** 每筆寫成「role path」，一次比對內容、筆數與順序 */
    private List<String> found() {
        return service.discover().stream().map(e -> e.getRole() + " " + e.getPath()).toList();
    }

    @Test void takesOnlyFilePathsOfAccessAndErrorLog() throws Exception {
        mainConf("""
                error_log /a/error.log warn;
                error_log stderr;
                error_log memory:32m debug;
                http {
                  access_log /a/access.log main;
                  access_log off;
                  access_log syslog:server=1.2.3.4;
                  access_log /a/$host.log;
                  access_log logs/rel.log;
                }
                stream { access_log /a/stream.log basic; }
                """);

        assertEquals(List.of("access /a/access.log", "access /a/stream.log", "error /a/error.log"), found());
        assertTrue(service.discover().stream().allMatch(e -> "auto".equals(e.getSource())));
    }

    @Test void relativePathIsJoinedToNginxDir() throws Exception {
        Path dir = Files.createDirectory(tmp.resolve("nginx"));
        values.put("nginxDir", dir + "/");
        // 有 nginxDir 時，不是檔案的值也不可被當成相對路徑接上去
        mainConf("""
                error_log stderr;
                error_log memory:32m debug;
                http {
                  access_log off;
                  access_log syslog:server=1.2.3.4;
                  access_log logs/$host.log;
                  access_log logs/rel.log;
                }
                """);

        assertEquals(List.of("access " + dir + "/logs/rel.log"), found());
    }

    @Test void quotedPathIsUnquoted() throws Exception {
        mainConf("http { access_log \"/a/b c.log\"; }");

        assertEquals(List.of("access /a/b c.log"), found());
    }

    @Test void samePathInHttpAndTwoServersIsListedOnce() throws Exception {
        mainConf("""
                http {
                  access_log /a/b/../access.log;
                  server { access_log /a/access.log; }
                  server { access_log /a/access.log; }
                }
                """);

        assertEquals(List.of("access /a/access.log"), found());
    }

    @Test void accessComesBeforeErrorInFileOrder() throws Exception {
        mainConf("""
                http {
                  error_log /e1;
                  access_log /a1;
                  error_log /e2;
                  access_log /a2;
                }
                """);

        assertEquals(List.of("access /a1", "access /a2", "error /e1", "error /e2"), found());
    }

    @Test void followsIncludes() throws Exception {
        write("conf.d/b.conf", "access_log /a/b.log;");
        write("conf.d/a.conf", "access_log /a/a.log;");
        write("conf.d/skipped.txt", "access_log /a/skipped.log;");
        // 巢狀的相對 include 也以主檔所在目錄為基準
        Path absolute = write("other/absolute.conf", "access_log /a/absolute.log;\ninclude nested/n.conf;");
        write("nested/n.conf", "access_log /a/nested.log;");
        mainConf("""
                http {
                  access_log /a/first.log;
                  include conf.d/*.conf;
                  include %s;
                  include missing.conf;
                  include missing/*.conf;
                  access_log /a/last.log;
                }
                """.formatted(absolute));

        assertEquals(List.of("access /a/first.log", "access /a/a.log", "access /a/b.log", "access /a/absolute.log",
                "access /a/nested.log", "access /a/last.log"), found());
    }

    @Test void includeCycleStops() throws Exception {
        mainConf("access_log /a/main.log;\ninclude a.conf;");
        write("a.conf", "access_log /a/a.log;\ninclude b.conf;");
        write("b.conf", "access_log /a/b.log;\ninclude a.conf;");

        assertTimeoutPreemptively(Duration.ofSeconds(5),
                () -> assertEquals(List.of("access /a/main.log", "access /a/a.log", "access /a/b.log"), found()));
    }

    @Test void readsAtMost200Files() throws Exception {
        for (int i = 0; i < 205; i++) {
            write("many/%03d.conf".formatted(i), "access_log /a/%03d.log;".formatted(i));
        }
        mainConf("http { include many/*.conf; }");

        List<String> found = found();

        // 主檔也算一個
        assertEquals(199, found.size());
        assertEquals("access /a/198.log", found.get(198));
    }

    @Test void unsetOrUnreadableConfGivesEmptyList() throws Exception {
        assertEquals(List.of(), found());

        values.put("nginxPath", tmp.resolve("missing.conf").toString());
        assertEquals(List.of(), found());

        // 寫到一半的檔：解析器取不出任何指令
        mainConf("http { access_log /a/access.log");
        assertEquals(List.of(), found());
    }

    @Test void unparsableIncludeIsSkipped() throws Exception {
        write("bad.conf", "server { access_log /a/bad.log");
        mainConf("http { include bad.conf; access_log /a/access.log; }");

        assertEquals(List.of("access /a/access.log"), found());
    }

    @Test void invalidSettingIsTreatedAsUnset() throws Exception {
        values.put("nginxPath", "/tmp/a.conf;rm");
        assertEquals(List.of(), found());

        // 檔案真的存在，只有路徑含禁止字元
        values.put("nginxPath", write("a;rm.conf", "access_log /a/access.log;").toString());
        assertEquals(List.of(), found());

        values.put("nginxDir", Files.createDirectory(tmp.resolve("x;y")).toString());
        mainConf("http { access_log logs/rel.log; access_log /a/access.log; }");
        assertEquals(List.of("access /a/access.log"), found());
    }

    @Test void autoIdIsStable() throws Exception {
        mainConf("http { access_log /a/access.log; error_log /a/error.log; }");

        List<String> first = service.discover().stream().map(LogEntry::getId).toList();
        List<String> second = service.discover().stream().map(LogEntry::getId).toList();

        assertEquals(first, second);
        assertEquals(2, first.size());
        assertNotEquals(first.get(0), first.get(1));
        assertTrue(first.stream().allMatch(id -> id.matches("^auto-[0-9a-f]{16}$")), first.toString());
        // printf '/a/access.log' | shasum -a 256
        assertEquals("auto-ae6188821dbddcf0", first.get(0));
    }

    @Test void luaBlocksDoNotHideLogs() throws Exception {
        mainConf("""
                http {
                  init_by_lua_block {
                    require("x").init({ a = { b = 1 } })
                  }
                  server {
                    location / {
                      access_by_lua_block {
                        return
                      }
                    }
                    access_log /a/lua.log;
                  }
                }
                """);

        assertEquals(List.of("access /a/lua.log"), found());
    }

    @Test void bracesInLuaTextAndNginxCommentsAreNotCounted() throws Exception {
        mainConf("""
                http {
                  # access_log off; init_by_lua_block {
                  server {
                    set_by_lua_block $x {
                      -- it's }
                      --[[ } access_log /a/comment.log; ]]
                      local a, b, c = "}\\"}", '}', [=[ }]] ]=]
                      return #a
                    }
                    access_log /a/lua.log; # content_by_lua_block { don't
                    error_log "/a/x#y.log";
                  }
                }
                """);

        assertEquals(List.of("access /a/lua.log", "error /a/x#y.log"), found());
    }
}
