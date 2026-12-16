package com.cym.utils;

import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.regex.Pattern;

/** Parses the host and port fields of remote nodes without resolving DNS names. */
public final class RemoteAddress {
    private static final Pattern LABEL = Pattern.compile("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?");
    private static final Pattern HEX_COLON = Pattern.compile("[0-9A-Fa-f:]+");
    private static final Pattern NUMERIC_HOST = Pattern.compile("[0-9.]+");
    private static final Pattern OCTET = Pattern.compile("0|[1-9][0-9]{0,2}");
    private static final Pattern DIGITS = Pattern.compile("[0-9]+");

    private RemoteAddress() {}

    public static String normalizeHost(String raw) {
        if (raw == null) return null;
        String host = raw.trim();
        if (host.contains(":")) {
            String literal = host.startsWith("[") && host.endsWith("]") ? host.substring(1, host.length() - 1) : host;
            if (!HEX_COLON.matcher(literal).matches()) return null;
            try {
                return InetAddress.getByName(literal) instanceof Inet6Address ? "[" + literal + "]" : null;
            } catch (UnknownHostException invalid) {
                return null;
            }
        }
        if (host.isEmpty() || host.length() > 253) return null;
        String[] labels = host.split("\\.", -1);
        if (NUMERIC_HOST.matcher(host).matches()) {
            if (labels.length != 4) return null;
            for (String octet : labels) {
                if (!OCTET.matcher(octet).matches() || Integer.parseInt(octet) > 255) return null;
            }
        } else {
            for (String label : labels) {
                if (!LABEL.matcher(label).matches()) return null;
            }
        }
        return host;
    }

    public static boolean isValidPort(String raw) {
        if (raw == null) return false;
        String port = raw.trim();
        if (!DIGITS.matcher(port).matches()) return false;
        try {
            int value = Integer.parseInt(port);
            return value > 0 && value <= 65535;
        } catch (NumberFormatException outOfRange) {
            return false;
        }
    }

    public static String bracketIpv6Authority(String url) {
        if (url == null) return null;
        int scheme = url.indexOf("://");
        if (scheme < 1) return url;
        int start = scheme + 3;
        int end = start;
        while (end < url.length() && "/?#".indexOf(url.charAt(end)) < 0) end++;
        String authority = url.substring(start, end);
        int separator = authority.lastIndexOf(':');
        if (authority.startsWith("[") || separator <= authority.indexOf(':')) return url;
        String literal = authority.substring(0, separator);
        String port = authority.substring(separator + 1);
        if (!HEX_COLON.matcher(literal).matches() || !DIGITS.matcher(port).matches() || !isValidPort(port)) return url;
        String host = normalizeHost(literal);
        return host == null ? url : url.substring(0, start) + host + ":" + port + url.substring(end);
    }
}
