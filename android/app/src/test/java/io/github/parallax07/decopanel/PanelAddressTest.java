package io.github.parallax07.decopanel;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;

public class PanelAddressTest {
    private static void parses(String input, String url) {
        try {
            assertEquals(input, url, PanelAddress.parse(input).url());
            // The saved form must load as the same address.
            assertEquals(url, PanelAddress.parse(url).url());
        } catch (PanelAddress.Invalid e) {
            fail("refused: " + input);
        }
    }

    private static void refuses(boolean publicHttp, String... inputs) {
        for (String input : inputs) {
            try {
                String url = PanelAddress.parse(input).url();
                fail("accepted " + input + " as " + url);
            } catch (PanelAddress.Invalid e) {
                assertEquals(input, publicHttp, e.publicHttp);
            }
        }
    }

    @Test
    public void fillsSchemeAndPort() {
        parses("  192.168.68.10  ", "http://192.168.68.10:47780");
        parses("http://192.168.68.10", "http://192.168.68.10:47780");
        parses("192.168.68.10:8080", "http://192.168.68.10:8080");
        parses("http://192.168.68.10:80", "http://192.168.68.10:80");
        parses("HTTP://Panel.LOCAL", "http://panel.local:47780");
        parses("https://panel.example.com", "https://panel.example.com");
        parses("https://panel.example.com:443", "https://panel.example.com");
        parses("https://panel.example.com:8443", "https://panel.example.com:8443");
    }

    @Test
    public void dropsPathQueryAndFragment() {
        parses("http://192.168.68.10:47780/", "http://192.168.68.10:47780");
        parses("192.168.68.10/clients?x=1#y", "http://192.168.68.10:47780");
        parses("192.168.68.10?next=http://evil.com", "http://192.168.68.10:47780");
        parses("http://192.168.68.10#@evil.com", "http://192.168.68.10:47780");
    }

    @Test
    public void allowsPlainHttpOnTheLan() {
        for (String host : new String[] {
            "10.0.0.1", "10.0.2.2", "172.16.0.1", "172.31.255.254", "192.168.0.1", "127.0.0.1",
            "localhost", "nas", "panel.local", "panel.lan", "panel.home.arpa"
        }) {
            parses(host, "http://" + host + ":47780");
        }
    }

    @Test
    public void refusesPlainHttpElsewhere() {
        refuses(true, "example.com", "http://8.8.8.8", "172.15.0.1", "172.32.0.1", "192.169.0.1",
                "169.254.1.1", "192.168.1.5.evil.com", "panel.local.evil.com", "evil.notlan",
                "home.arpa.example");
    }

    @Test
    public void refusesMalformedAndTrickyInput() {
        refuses(false, "", "   ", "http://", ":47780",
                "http://192.168.1.5@evil.com", "http://user:pw@192.168.1.5", "evil.com@192.168.1.5",
                "http://192.168.1.5:47780.evil.com", "http://evil.com\\@192.168.1.5",
                "192.168.1.999", "192.168.1", "192.168.1.1.1", "192.168.01.1", "3232235777",
                "0x7f.0.0.1", "0x7f000001", "192.168.1.5.", "panel..local", "-panel.local",
                "192.168.1 .5", "pan%65l.local", "раnel.local",
                "192.168.1.5:", "192.168.1.5:0", "192.168.1.5:65536", "192.168.1.5:-1",
                "[::1]", "http://[fe80::1]:47780",
                "ftp://192.168.1.5", "file:///etc/hosts", "javascript:alert(1)",
                "javascript://192.168.1.5");
    }

    @Test
    public void comparesOrigins() throws PanelAddress.Invalid {
        PanelAddress panel = PanelAddress.parse("192.168.1.5");
        assertTrue(panel.sameOrigin("http://192.168.1.5:47780"));
        assertTrue(panel.sameOrigin("HTTP://192.168.1.5:47780/clients?q=a|b#{x}"));
        for (String url : new String[] {
            null, "", "about:blank", "http://192.168.1.5/", "https://192.168.1.5:47780/",
            "http://192.168.1.6:47780/", "http://192.168.1.5:47781/",
            "http://192.168.1.5:47780@evil.com/", "http://192.168.1.5@evil.com:47780/",
            "http://192.168.1.5.evil.com:47780/", "http://192.168.1.5:47780.evil.com/",
            "http://evil.com/http://192.168.1.5:47780", "javascript:alert(1)",
            "data:text/html,x", "intent://192.168.1.5:47780"
        }) {
            assertFalse(url, panel.sameOrigin(url));
        }
    }

    @Test
    public void normalisesDefaultPorts() throws PanelAddress.Invalid {
        assertTrue(PanelAddress.parse("http://nas:80").sameOrigin("http://nas/a"));
        PanelAddress secure = PanelAddress.parse("https://panel.example.com");
        assertTrue(secure.sameOrigin("https://panel.example.com:443/a"));
        assertTrue(secure.sameOrigin("https://PANEL.example.com/a"));
        assertFalse(secure.sameOrigin("http://panel.example.com/a"));
    }
}
