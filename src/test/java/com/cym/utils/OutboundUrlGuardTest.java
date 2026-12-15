package com.cym.utils;

import static com.cym.utils.OutboundUrlGuard.Parser.URI;
import static com.cym.utils.OutboundUrlGuard.Parser.URL;
import static com.cym.utils.OutboundUrlGuard.Verdict.*;
import static org.junit.jupiter.api.Assertions.*;

import java.net.InetAddress;
import java.net.UnknownHostException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.*;

class OutboundUrlGuardTest {
    @ParameterizedTest
    @ValueSource(strings = {"http://127.0.0.1:11434/v1", "http://10.0.0.5/v1", "https://[::1]:8443/",
            "http://100.64.0.1/", "http://[64:ff9b::a00:5]/"})
    void syntaxAndAddressOk(String url) {
        assertEquals(OK, OutboundUrlGuard.check(url, URI));
    }

    @Test
    void syntaxOnlyOk() {
        assertEquals(OK, OutboundUrlGuard.checkSyntax("http://ollama:11434/v1", URI));
        assertEquals(OK, OutboundUrlGuard.checkSyntax("http://idp_svc/token", URL));
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"ftp://x", "javascript:alert(1)", "http://u:p@host/", "http://host/#x",
            "http:///x", "http://ho st/"})
    void invalidSyntax(String url) {
        for (OutboundUrlGuard.Parser parser : OutboundUrlGuard.Parser.values()) {
            assertEquals(INVALID_SYNTAX, OutboundUrlGuard.check(url, parser));
        }
    }

    @Test
    void underscoreHostDependsOnParser() {
        String url = "http://ollama_svc:11434/v1";
        assertEquals(INVALID_SYNTAX, OutboundUrlGuard.checkSyntax(url, URI));
        assertEquals(OK, OutboundUrlGuard.checkSyntax(url, URL));
    }

    @ParameterizedTest
    @ValueSource(strings = {"169.254.169.254", "[fe80::1]", "0.0.0.0", "[::]", "224.0.0.1",
            "[::ffff:169.254.169.254]", "100.100.100.200", "168.63.129.16", "192.0.0.192",
            "[fd00:ec2::254]", "[::169.254.169.254]", "[64:ff9b::a9fe:a9fe]", "[2002:a9fe:a9fe::]"})
    void blockedAddress(String host) {
        assertEquals(BLOCKED_ADDRESS, OutboundUrlGuard.check("http://" + host + "/", URI));
    }

    @Test
    void unresolvable() {
        assertEquals(UNRESOLVABLE, OutboundUrlGuard.check("http://e573-no-such-host.invalid/", URI));
    }

    @ParameterizedTest
    @CsvSource({"2852039166,BLOCKED_ADDRESS", "0251.0376.0251.0376,INVALID_SYNTAX", "0x7f.1,INVALID_SYNTAX",
            "169.254.169.254.,INVALID_SYNTAX", "0,BLOCKED_ADDRESS", "[::ffff:a9fe:a9fe],BLOCKED_ADDRESS"})
    void numericForms(String authority, OutboundUrlGuard.Verdict expected) {
        String url = "http://" + authority + "/";
        String host = java.net.URI.create(url).getHost();
        OutboundUrlGuard.Verdict resolved = INVALID_SYNTAX;
        // A null URI host fails syntax before resolution. JDK resolution of null means loopback.
        if (host != null) {
            try {
                resolved = OutboundUrlGuard.classify(InetAddress.getAllByName(host));
            } catch (UnknownHostException e) {
                resolved = UNRESOLVABLE;
            }
        }
        assertEquals(resolved, OutboundUrlGuard.check(url, URI));
        assertEquals(expected, resolved);
    }

    @ParameterizedTest
    @ValueSource(strings = {"HTTP://127.0.0.1:11434/v1", "http://Ollama:11434/v1"})
    void acceptsUppercase(String url) {
        assertEquals(OK, OutboundUrlGuard.checkSyntax(url, URI));
    }

    @Test
    void ipv6Literals() {
        assertEquals(INVALID_SYNTAX, OutboundUrlGuard.checkSyntax("http://[fe80::1%25eth0]/", URI));
        assertEquals(OK, OutboundUrlGuard.checkSyntax("http://[::1]:8443/", URI));
    }

    @Test
    void anyBlockedAddressBlocksAll() throws Exception {
        InetAddress loopback = InetAddress.getByAddress(new byte[]{127, 0, 0, 1});
        InetAddress linkLocal = InetAddress.getByAddress(new byte[]{(byte)169, (byte)254, (byte)169, (byte)254});
        InetAddress privateIp = InetAddress.getByAddress(new byte[]{10, 0, 0, 5});
        assertEquals(BLOCKED_ADDRESS, OutboundUrlGuard.classify(new InetAddress[]{loopback, linkLocal}));
        assertEquals(OK, OutboundUrlGuard.classify(new InetAddress[]{loopback, privateIp}));
    }

    @ParameterizedTest
    @CsvSource({"::1,false", "::,true", "::127.0.0.1,false", "64:ff9b::0.0.0.0,true"})
    void embeddedSpecialCasesKept(String literal, boolean blocked) throws Exception {
        assertEquals(blocked, OutboundUrlGuard.isBlocked(InetAddress.getByName(literal)));
    }
}
