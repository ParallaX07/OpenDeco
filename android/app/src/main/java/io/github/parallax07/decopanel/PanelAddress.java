package io.github.parallax07.decopanel;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The panel's origin (scheme, host, port), parsed strictly. Plain http is only accepted for hosts
 * that can only be on the local network. No Android classes, so it runs in plain unit tests.
 */
final class PanelAddress {
    static final int DEFAULT_HTTP_PORT = 47780;

    /** Why an address was refused. */
    static final class Invalid extends Exception {
        /** True when the address is well formed but would send plain http beyond the LAN. */
        final boolean publicHttp;

        Invalid(boolean publicHttp) {
            this.publicHttp = publicHttp;
        }
    }

    private static final Pattern SCHEME = Pattern.compile("^([A-Za-z][A-Za-z0-9+.-]*)://(.*)$");
    private static final Pattern LABEL = Pattern.compile("[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?");

    private final String scheme;
    private final String host;
    private final int port;

    private PanelAddress(String scheme, String host, int port) {
        this.scheme = scheme;
        this.host = host;
        this.port = port;
    }

    /** Parses what the user typed. Path, query and fragment are dropped. */
    static PanelAddress parse(String input) throws Invalid {
        String text = input == null ? "" : input.trim();
        Matcher m = SCHEME.matcher(text);
        String scheme = "http";
        if (m.matches()) {
            scheme = m.group(1).toLowerCase(Locale.ROOT);
            text = m.group(2);
        }
        PanelAddress a = split(scheme, text, DEFAULT_HTTP_PORT);
        if (a == null || !isValidHost(a.host)) {
            throw new Invalid(false);
        }
        if (a.scheme.equals("http") && !isLanHost(a.host)) {
            throw new Invalid(true);
        }
        return a;
    }

    /** Whether a full URL, as the WebView reports it, belongs to this origin. */
    boolean sameOrigin(String url) {
        if (url == null) {
            return false;
        }
        Matcher m = SCHEME.matcher(url);
        if (!m.matches()) {
            return false;
        }
        // Here a missing port means the web default, not the panel's.
        PanelAddress other = split(m.group(1).toLowerCase(Locale.ROOT), m.group(2), 80);
        return other != null
                && other.scheme.equals(scheme)
                && other.host.equals(host)
                && other.port == port;
    }

    /** Canonical form; parsing it again gives the same origin. */
    String url() {
        boolean implied = scheme.equals("https") && port == 443;
        return scheme + "://" + host + (implied ? "" : ":" + port);
    }

    private static PanelAddress split(String scheme, String rest, int httpDefault) {
        if (!scheme.equals("http") && !scheme.equals("https")) {
            return null;
        }
        int end = 0;
        while (end < rest.length() && "/?#".indexOf(rest.charAt(end)) < 0) {
            end++;
        }
        String authority = rest.substring(0, end);
        // No user-info ("lan-host@elsewhere") and no backslash, which browsers read as "/".
        if (authority.indexOf('@') >= 0 || authority.indexOf('\\') >= 0) {
            return null;
        }
        int colon = authority.indexOf(':');
        String host = colon < 0 ? authority : authority.substring(0, colon);
        int port = scheme.equals("https") ? 443 : httpDefault;
        if (colon >= 0) {
            String digits = authority.substring(colon + 1);
            if (!digits.matches("[0-9]{1,5}")) {
                return null;
            }
            port = Integer.parseInt(digits);
            if (port < 1 || port > 65535) {
                return null;
            }
        }
        if (host.isEmpty()) {
            return null;
        }
        return new PanelAddress(scheme, host.toLowerCase(Locale.ROOT), port);
    }

    private static boolean isValidHost(String host) {
        if (host.length() > 253) {
            return false;
        }
        String[] labels = host.split("\\.", -1);
        for (String label : labels) {
            if (!LABEL.matcher(label).matches()) {
                return false;
            }
        }
        // Browsers read a host ending in a number as IPv4 ("0x7f.1", "3232235777"),
        // so such a host must be a plain dotted quad.
        return !looksNumeric(labels[labels.length - 1]) || ipv4(host) != null;
    }

    private static boolean looksNumeric(String label) {
        return label.matches("[0-9]+|0x[0-9a-f]*");
    }

    private static int[] ipv4(String host) {
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) {
            return null;
        }
        int[] octets = new int[4];
        for (int i = 0; i < 4; i++) {
            // No leading zeros: some parsers read them as octal.
            if (!parts[i].matches("0|[1-9][0-9]{0,2}")) {
                return null;
            }
            octets[i] = Integer.parseInt(parts[i]);
            if (octets[i] > 255) {
                return null;
            }
        }
        return octets;
    }

    private static boolean isLanHost(String host) {
        int[] ip = ipv4(host);
        if (ip != null) {
            return ip[0] == 10
                    || ip[0] == 127
                    || (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31)
                    || (ip[0] == 192 && ip[1] == 168);
        }
        // A name without a dot (including localhost) only resolves locally.
        return host.indexOf('.') < 0
                || host.endsWith(".local")
                || host.endsWith(".lan")
                || host.endsWith(".home.arpa");
    }
}
