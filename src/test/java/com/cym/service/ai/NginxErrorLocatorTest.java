package com.cym.service.ai;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.cym.service.ai.NginxErrorLocator.ErrorLocation;

class NginxErrorLocatorTest {
	private static final List<String> SUBS = List.of("a.conf", "my site.conf");

	@Test
	void mainFile() {
		ErrorLocation loc = NginxErrorLocator.locate("nginx: [emerg] unknown directive \"gzp\" in /home/nginxWebUI/temp/nginx.conf:23\n"
				+ "nginx: configuration file /home/nginxWebUI/temp/nginx.conf test failed\n", SUBS);
		assertTrue(loc.main());
		assertEquals("nginx.conf", loc.file());
		assertEquals(23, loc.line());
	}

	@Test
	void subFileWhoseNameHadASpace() {
		ErrorLocation loc = NginxErrorLocator.locate("nginx: [emerg] \"server\" directive is not allowed here in /home/nginxWebUI/temp/conf.d/my_site.conf:1", SUBS);
		assertFalse(loc.main());
		assertEquals("my site.conf", loc.file());
		assertEquals(1, loc.line());
	}

	@Test
	void windowsPathAndCrLf() {
		ErrorLocation loc = NginxErrorLocator.locate("nginx: [emerg] unexpected end of file, expecting \";\" or \"}\" in E:\\data\\temp\\nginx.conf:40\r\n", SUBS);
		assertTrue(loc.main());
		assertEquals(40, loc.line());
	}

	@Test
	void windowsPathWithASpace() {
		ErrorLocation main = NginxErrorLocator.locate("nginx: [emerg] unknown directive \"x\" in C:\\Program Files\\nginxWebUI\\temp\\nginx.conf:12\r\n", SUBS);
		assertTrue(main.main());
		assertEquals("nginx.conf", main.file());
		assertEquals(12, main.line());
		ErrorLocation sub = NginxErrorLocator.locate("nginx: [emerg] unknown directive \"x\" in C:/Program Files/nginxWebUI/temp/conf.d/my_site.conf:3", SUBS);
		assertFalse(sub.main());
		assertEquals("my site.conf", sub.file());
		assertEquals(3, sub.line());
		assertNull(NginxErrorLocator.locate("nginx: [emerg] invalid number of arguments in C:/Program Files/nginx/conf/mime.types:5", SUBS));
	}

	@Test
	void messageThatItselfContainsIn() {
		ErrorLocation loc = NginxErrorLocator.locate("nginx: [emerg] invalid value \"x\" in \"gzip\" directive, it must be \"on\" or \"off\" in /h/temp/nginx.conf:3", SUBS);
		assertTrue(loc.main());
		assertEquals(3, loc.line());
	}

	@Test
	void onlyTheFirstErrorLineCountsWhenPathsHaveSpaces() {
		assertNull(NginxErrorLocator.locate("nginx: [emerg] invalid number of arguments in C:/Program Files/nginx/mime.types:5\n"
				+ "nginx: [emerg] unknown directive \"x\" in C:/Program Files/nginxWebUI/temp/nginx.conf:9\n", SUBS));
		ErrorLocation loc = NginxErrorLocator.locate("nginx: [warn] x in C:/Program Files/nginxWebUI/temp/conf.d/a.conf:1\n"
				+ "nginx: [emerg] unknown directive \"x\" in C:/Program Files/nginxWebUI/temp/conf.d/a.conf:7\n", SUBS);
		assertEquals("a.conf", loc.file());
		assertEquals(7, loc.line());
	}

	@Test
	void skipsWarningsBeforeTheError() {
		ErrorLocation loc = NginxErrorLocator.locate("nginx: [warn] the \"ssl\" directive is deprecated in /h/temp/conf.d/a.conf:3\n"
				+ "nginx: [emerg] unknown directive \"x\" in /h/temp/nginx.conf:9\n", SUBS);
		assertTrue(loc.main());
		assertEquals(9, loc.line());
	}

	@Test
	void stopsAtTheFirstErrorEvenIfItIsNotLocatable() {
		assertNull(NginxErrorLocator.locate("nginx: [emerg] invalid number of arguments in /etc/nginx/mime.types:5\n"
				+ "nginx: [emerg] unknown directive \"x\" in /h/temp/nginx.conf:9\n", SUBS));
	}

	@Test
	void unknownFilesAreNotLocated() {
		assertNull(NginxErrorLocator.locate("nginx: [emerg] invalid number of arguments in /etc/nginx/mime.types:5", SUBS));
		assertNull(NginxErrorLocator.locate("nginx: [emerg] unknown directive \"x\" in /h/temp/conf.d/other.conf:2", SUBS));
		assertNull(NginxErrorLocator.locate("nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)", SUBS));
		assertNull(NginxErrorLocator.locate(null, SUBS));
	}
}
