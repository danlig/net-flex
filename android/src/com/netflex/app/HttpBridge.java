package com.netflex.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.CookieHandler;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

public class HttpBridge {
    public static final String DEFAULT_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

    private static final Set<String> AD_TRACKER_HOSTS = new HashSet<>(Arrays.asList(
            "googleads.g.doubleclick.net",
            "tpc.googlesyndication.com",
            "pagead2.googlesyndication.com",
            "googlesyndication.com",
            "doubleclick.net",
            "apps.admob.com",
            "linkonclick.com",
            "www.linkonclick.com",
            "adservice.google.com",
            "edns.ip-api.com",
            "test.nextdns.io",
            "www.googletagmanager.com",
            "googletagmanager.com",
            "www.google-analytics.com"
    ));

    private static final SSLSocketFactory RESILIENT_SSL_FACTORY = createResilientSslFactory();
    private static final HostnameVerifier PERMISSIVE_HOSTNAME = (hostname, session) -> true;

    private static SSLSocketFactory createResilientSslFactory() {
        try {
            TrustManager[] trustAll = new TrustManager[]{
                    new X509TrustManager() {
                        public X509Certificate[] getAcceptedIssuers() {
                            return new X509Certificate[0];
                        }
                        public void checkClientTrusted(X509Certificate[] certs, String authType) {}
                        public void checkServerTrusted(X509Certificate[] certs, String authType) {}
                    }
            };
            SSLContext sc = SSLContext.getInstance("TLS");
            sc.init(null, trustAll, new SecureRandom());
            return sc.getSocketFactory();
        } catch (Exception e) {
            return null;
        }
    }

    public static void configureHttps(HttpURLConnection conn) {
        if (conn instanceof HttpsURLConnection && RESILIENT_SSL_FACTORY != null) {
            HttpsURLConnection https = (HttpsURLConnection) conn;
            https.setSSLSocketFactory(RESILIENT_SSL_FACTORY);
            https.setHostnameVerifier(PERMISSIVE_HOSTNAME);
        }
    }

    static {
        if (CookieHandler.getDefault() == null) {
            CookieHandler.setDefault(new CookieManager(null, CookiePolicy.ACCEPT_ALL));
        }
    }

    public static class Response {
        public final int status;
        public final Map<String, String> headers;
        public final byte[] body;
        public final String finalUrl;

        public Response(int status, Map<String, String> headers, byte[] body, String finalUrl) {
            this.status = status;
            this.headers = headers;
            this.body = body;
            this.finalUrl = finalUrl;
        }

        public String text() {
            return new String(body, StandardCharsets.UTF_8);
        }
    }

    public static boolean isAdOrTrackerUrl(String urlStr) {
        try {
            String host = new URI(urlStr).getHost();
            if (host == null) return false;
            String h = host.toLowerCase();
            if (AD_TRACKER_HOSTS.contains(h)) return true;
            for (String blocked : AD_TRACKER_HOSTS) {
                if (h.endsWith("." + blocked)) return true;
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    public static Response performRequest(
            String targetUrl,
            String method,
            Map<String, String> headers,
            String bodyStr,
            int timeoutMs,
            int maxBytes
    ) throws IOException {
        String currentUrl = targetUrl;
        String currentMethod = (method == null || method.trim().isEmpty()) ? "GET" : method.trim().toUpperCase();
        String currentBody = bodyStr;
        int redirectsLeft = 8;

        while (true) {
            URL url = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            configureHttps(conn);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestMethod(currentMethod);

            boolean hasUa = false;
            boolean hasAccept = false;
            boolean hasAcceptEnc = false;

            if (headers != null) {
                for (Map.Entry<String, String> e : headers.entrySet()) {
                    if (e.getKey() == null || e.getValue() == null) continue;
                    String k = e.getKey();
                    if ("user-agent".equalsIgnoreCase(k)) hasUa = true;
                    if ("accept".equalsIgnoreCase(k)) hasAccept = true;
                    if ("accept-encoding".equalsIgnoreCase(k)) hasAcceptEnc = true;
                    if (!"host".equalsIgnoreCase(k) && !"content-length".equalsIgnoreCase(k)) {
                        conn.setRequestProperty(k, e.getValue());
                    }
                }
            }
            if (!hasUa) conn.setRequestProperty("User-Agent", DEFAULT_UA);
            if (!hasAccept) conn.setRequestProperty("Accept", "*/*");
            if (!hasAcceptEnc) conn.setRequestProperty("Accept-Encoding", "gzip, deflate");

            if (currentBody != null && !"GET".equals(currentMethod) && !"HEAD".equals(currentMethod)) {
                byte[] payload = currentBody.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(payload.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payload);
                }
            }

            int status = conn.getResponseCode();
            if (status >= 300 && status < 400 && redirectsLeft > 0) {
                String location = conn.getHeaderField("Location");
                if (location != null && !location.isEmpty()) {
                    redirectsLeft--;
                    conn.disconnect();
                    if (status == 303 || ((status == 301 || status == 302) && "POST".equals(currentMethod))) {
                        currentMethod = "GET";
                        currentBody = null;
                    }
                    currentUrl = new URL(url, location).toString();
                    continue;
                }
            }

            Map<String, String> outHeaders = new HashMap<>();
            for (Map.Entry<String, List<String>> e : conn.getHeaderFields().entrySet()) {
                if (e.getKey() != null && e.getValue() != null && !e.getValue().isEmpty()) {
                    outHeaders.put(e.getKey().toLowerCase(), e.getValue().get(0));
                }
            }

            InputStream rawStream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            byte[] data = new byte[0];
            if (rawStream != null) {
                String ce = outHeaders.get("content-encoding");
                InputStream decoded = rawStream;
                if (ce != null) {
                    if (ce.toLowerCase().contains("gzip")) decoded = new GZIPInputStream(rawStream);
                    else if (ce.toLowerCase().contains("deflate")) decoded = new InflaterInputStream(rawStream);
                }
                data = readUpTo(decoded, maxBytes);
            }
            conn.disconnect();
            return new Response(status, outHeaders, data, currentUrl);
        }
    }

    public static byte[] readUpTo(InputStream is, int maxBytes) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int total = 0;
        int n;
        while ((n = is.read(buf)) != -1) {
            total += n;
            if (total > maxBytes) {
                throw new IOException("Response exceeded maxBytes (" + maxBytes + ")");
            }
            baos.write(buf, 0, n);
        }
        return baos.toByteArray();
    }

    public static String formEncode(Map<String, String> map) {
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : map.entrySet()) {
            if (sb.length() > 0) sb.append('&');
            try {
                sb.append(URLEncoder.encode(e.getKey(), "UTF-8"));
                sb.append('=');
                sb.append(URLEncoder.encode(e.getValue() != null ? e.getValue() : "", "UTF-8"));
            } catch (Exception ignored) {
            }
        }
        return sb.toString();
    }
}
