package com.cym.utils;

import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.MalformedURLException;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.Set;
import java.util.regex.Pattern;

/** Checks outbound destinations using the same URL parser as the caller. */
public final class OutboundUrlGuard {
    private OutboundUrlGuard() {}

    public enum Parser { URI, URL }
    public enum Verdict { OK, INVALID_SYNTAX, BLOCKED_ADDRESS, UNRESOLVABLE }

    private static final Pattern HOST = Pattern.compile("[A-Za-z0-9._-]+|\\[[A-Fa-f0-9:.]+\\]");
    private static final Set<InetAddress> DENIED;
    static {
        try {
            DENIED = Set.of(InetAddress.getByName("100.100.100.200"), InetAddress.getByName("168.63.129.16"),
                    InetAddress.getByName("192.0.0.192"), InetAddress.getByName("fd00:ec2::254"));
        } catch (UnknownHostException impossible) {
            throw new ExceptionInInitializerError(impossible);
        }
    }
    private static final byte[] COMPATIBLE_PREFIX = new byte[12];
    private static final byte[] NAT64_PREFIX = {0, 0x64, (byte) 0xff, (byte) 0x9b, 0, 0, 0, 0, 0, 0, 0, 0};

    public static Verdict checkSyntax(String url, Parser parser) {
        return validatedHost(url, parser) == null ? Verdict.INVALID_SYNTAX : Verdict.OK;
    }

    public static Verdict check(String url, Parser parser) {
        String host = validatedHost(url, parser);
        return host == null ? Verdict.INVALID_SYNTAX : checkAddress(host);
    }

    private static String validatedHost(String url, Parser parser) {
        if (url == null || url.isEmpty() || parser == null) {
            return null;
        }
        String scheme, authority, fragment, host;
        try {
            if (parser == Parser.URI) {
                java.net.URI uri = java.net.URI.create(url);
                scheme = uri.getScheme();
                authority = uri.getRawAuthority();
                fragment = uri.getRawFragment();
                host = uri.getHost();
            } else {
                java.net.URL parsed = new java.net.URL(url);
                scheme = parsed.getProtocol();
                authority = parsed.getAuthority();
                fragment = parsed.getRef();
                host = parsed.getHost();
            }
        } catch (IllegalArgumentException | MalformedURLException e) {
            return null;
        }
        if (!("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                || authority == null || authority.contains("@") || fragment != null
                || host == null || !HOST.matcher(host).matches()) {
            return null;
        }
        return host;
    }

    public static Verdict checkAddress(String host) {
        if (host == null || host.isEmpty()) {
            return Verdict.INVALID_SYNTAX;
        }
        try {
            return classify(InetAddress.getAllByName(host));
        } catch (UnknownHostException | SecurityException e) {
            return Verdict.UNRESOLVABLE;
        }
    }

    static Verdict classify(InetAddress[] addresses) {
        for (InetAddress address : addresses) {
            if (isBlocked(address)) {
                return Verdict.BLOCKED_ADDRESS;
            }
        }
        return Verdict.OK;
    }

    static boolean isBlocked(InetAddress address) {
        if (address.isLinkLocalAddress() || address.isAnyLocalAddress() || address.isMulticastAddress()
                || DENIED.contains(address)) {
            return true;
        }
        if (!(address instanceof Inet6Address) || address.isLoopbackAddress()) {
            return false;
        }
        byte[] bytes = address.getAddress();
        int offset;
        if (Arrays.equals(bytes, 0, 12, COMPATIBLE_PREFIX, 0, 12)
                || Arrays.equals(bytes, 0, 12, NAT64_PREFIX, 0, 12)) {
            offset = 12;
        } else if (bytes[0] == 0x20 && bytes[1] == 0x02) {
            offset = 2;
        } else {
            return false;
        }
        try {
            return isBlocked(InetAddress.getByAddress(Arrays.copyOfRange(bytes, offset, offset + 4)));
        } catch (UnknownHostException impossible) {
            throw new AssertionError(impossible);
        }
    }
}
