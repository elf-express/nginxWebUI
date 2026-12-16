package com.cym.utils;

import static org.junit.jupiter.api.Assertions.*;
import org.junit.jupiter.api.Test;

class RemoteAddressTest {
    void rejects(String... hosts) {
        for (String host : hosts) assertNull(RemoteAddress.normalizeHost(host), host);
    }

    void accepts(String... hosts) {
        for (String host : hosts) assertEquals(host, RemoteAddress.normalizeHost(host));
    }

    @Test void acceptsIpv4() { accepts("127.0.0.1", "10.0.0.9", "0.0.0.0", "255.255.255.255"); }
    @Test void rejectsBadIpv4() { rejects("01.2.3.4", "1.2.3.010", "256.1.1.1", "999.1.1.1"); }
    @Test void bracketsIpv6() {
        assertEquals("[::1]", RemoteAddress.normalizeHost("::1"));
        accepts("[::1]");
        assertEquals("[2001:db8::1]", RemoteAddress.normalizeHost("2001:db8::1"));
    }
    @Test void rejectsBadIpv6() {
        rejects("[::1", "::1]", "[[::1]]", "fe80::1%eth0", "[fe80::1%25eth0]", "::ffff:1.2.3.4", "::ffff:0102:0304");
    }
    @Test void acceptsHostnames() { accepts("localhost", "node-2.example.com", "a1", "a".repeat(63)); }
    @Test void rejectsBadHostnames() {
        rejects("a".repeat(64), "-a.example.com", "a-.example.com", "a..b", ("a".repeat(63) + ".").repeat(3) + "b".repeat(62), "example.com.");
    }
    @Test void rejectsUnsafeCharacters() {
        rejects("<img src=x onerror=alert(1)>", "1.2.3.4 5", "a b", "a\tb", "a\nb", "a/b", "a\\b",
                "user@host", "a?b", "a#b", "a%b", "a\"b", "a'b");
    }
    @Test void trimsAsciiSpaceOnly() {
        assertEquals("127.0.0.1", RemoteAddress.normalizeHost(" 127.0.0.1 "));
        rejects("127.0.0.1　");
    }
    @Test void portRange() {
        for (String port : new String[]{"1", "65535"}) assertTrue(RemoteAddress.isValidPort(port), port);
        for (String port : new String[]{"0", "-1", "65536", "abc", "1.5", ""}) assertFalse(RemoteAddress.isValidPort(port), port);
    }
}
