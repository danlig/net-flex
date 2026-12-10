package com.netflex.app;

import android.content.res.AssetManager;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class LocalNetFlexServer {
    private static final Pattern URI_ATTR_PATTERN = Pattern.compile("URI=\"([^\"]+)\"", Pattern.CASE_INSENSITIVE);

    private final AssetManager assetManager;
    private final File staticDir;
    private final String bindHost;
    private final int preferredPort;
    private final boolean proxyMode;
    private final ExecutorService pool = Executors.newCachedThreadPool();

    private ServerSocket serverSocket;
    private volatile boolean running = false;
    private int port = 0;
    private volatile Map<String, String> streamHeaders = new HashMap<>();
    private volatile String sharedHostConfigJson = "{\"ok\":true,\"plugins\":[]}";
    private volatile String lanToken = "";
    private final ConcurrentHashMap<String, Map<String, String>> proxySessions = new ConcurrentHashMap<>();

    public LocalNetFlexServer(File dataDir, AssetManager assetManager) {
        this(dataDir, assetManager, "127.0.0.1", 0, false);
    }

    public LocalNetFlexServer(File dataDir, AssetManager assetManager, String bindHost, int preferredPort, boolean proxyMode) {
        this.assetManager = assetManager;
        this.staticDir = null;
        this.bindHost = bindHost != null ? bindHost : "127.0.0.1";
        this.preferredPort = preferredPort;
        this.proxyMode = proxyMode;
    }

    public LocalNetFlexServer(File dataDir, File staticDir) {
        this.assetManager = null;
        this.staticDir = staticDir;
        this.bindHost = "127.0.0.1";
        this.preferredPort = 0;
        this.proxyMode = false;
    }

    public void setStreamHeaders(Map<String, String> headers) {
        this.streamHeaders = headers != null ? new HashMap<>(headers) : new HashMap<>();
    }

    public void clearStreamHeaders() {
        this.streamHeaders = new HashMap<>();
    }

    public void setSharedHostConfigJson(String json) {
        if (json != null && !json.isEmpty()) {
            this.sharedHostConfigJson = json;
        }
    }

    public void setLanToken(String token) {
        this.lanToken = token != null ? token : "";
    }

    private boolean isLanAuthorized(Map<String, String> reqHeaders, String query) {
        if (lanToken == null || lanToken.isEmpty()) return true;
        String hdr = reqHeaders.get("x-lan-token");
        String q = getQueryParam(query, "lt");
        return lanToken.equals(hdr) || lanToken.equals(q);
    }

    public int start() throws IOException {
        InetAddress addr = InetAddress.getByName(bindHost);
        try {
            serverSocket = new ServerSocket(preferredPort, 64, addr);
        } catch (IOException e) {
            if (preferredPort != 0) {
                serverSocket = new ServerSocket(0, 64, addr);
            } else {
                throw e;
            }
        }
        port = serverSocket.getLocalPort();
        running = true;

        Thread acceptThread = new Thread(() -> {
            while (running && !serverSocket.isClosed()) {
                try {
                    final Socket sock = serverSocket.accept();
                    pool.execute(() -> handleClient(sock));
                } catch (IOException ignored) {
                }
            }
        }, proxyMode ? "NETFlex-LanProxy-Accept" : "NETFlex-Server-Accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
        return port;
    }

    public int getPort() {
        return port;
    }

    public boolean isRunning() {
        return running && serverSocket != null && !serverSocket.isClosed();
    }

    public List<String> getLanUrls() {
        List<String> urls = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface iface = ifaces.nextElement();
                if (!iface.isUp() || iface.isLoopback()) continue;
                Enumeration<InetAddress> addrs = iface.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        String ip = addr.getHostAddress();
                        if (ip != null && !ip.isEmpty()) {
                            urls.add("http://" + ip + ":" + port);
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        if (urls.isEmpty() && port > 0) {
            urls.add("http://127.0.0.1:" + port);
        }
        return urls;
    }

    public void stop() {
        running = false;
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (IOException ignored) {
        }
        pool.shutdownNow();
    }

    private void handleClient(Socket sock) {
        try (Socket s = sock) {
            s.setSoTimeout(30000);
            BufferedInputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase();
            String rawTarget = parts[1];

            Map<String, String> reqHeaders = new HashMap<>();
            while (true) {
                String line = readLine(in);
                if (line == null || line.isEmpty()) break;
                int colon = line.indexOf(':');
                if (colon > 0) {
                    reqHeaders.put(line.substring(0, colon).trim().toLowerCase(), line.substring(colon + 1).trim());
                }
            }

            byte[] reqBodyBytes = new byte[0];
            String clStr = reqHeaders.get("content-length");
            if (clStr != null) {
                try {
                    int cl = Integer.parseInt(clStr.trim());
                    if (cl > 0 && cl <= 2 * 1024 * 1024) {
                        reqBodyBytes = readExact(in, cl);
                    }
                } catch (Exception ignored) {
                }
            }

            String path = rawTarget;
            String query = "";
            int qIdx = rawTarget.indexOf('?');
            if (qIdx >= 0) {
                path = rawTarget.substring(0, qIdx);
                query = rawTarget.substring(qIdx + 1);
            }

            String hostHeader = reqHeaders.get("host");
            if (hostHeader == null || hostHeader.isEmpty()) {
                hostHeader = "127.0.0.1:" + port;
            }
            String originBase = "http://" + hostHeader;

            if ("OPTIONS".equals(method) && ("/local-stream".equals(path) || "/api/hls/proxy".equals(path))) {
                String hdr = "HTTP/1.1 204 No Content\r\n" +
                        "Access-Control-Allow-Origin: *\r\n" +
                        "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n" +
                        "Access-Control-Allow-Headers: *\r\n" +
                        "Connection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }

            if ("GET".equals(method) && "/local-stream".equals(path)) {
                String targetUrl = getQueryParam(query, "url");
                if (targetUrl == null || targetUrl.isEmpty()) {
                    sendText(out, 400, "text/plain; charset=utf-8", "Missing url");
                    return;
                }
                String prefix = "http://127.0.0.1:" + port + "/local-stream?url=";
                handleStreamProxy(out, targetUrl, reqHeaders.get("range"), this.streamHeaders, prefix, 6);
                return;
            }

            if ("GET".equals(method) && "/api/health".equals(path)) {
                if (proxyMode) {
                    boolean reqTok = lanToken != null && !lanToken.isEmpty();
                    sendJson(out, 200, "{\"ok\":true,\"app\":\"NET-Flex\",\"version\":\"1.3.3\",\"mode\":\"proxy\",\"lanTokenRequired\":" + reqTok + "}");
                } else {
                    sendJson(out, 200, "{\"ok\":true,\"app\":\"NET-Flex\",\"version\":\"1.3.3\",\"mode\":\"hosting\",\"minExtensionVersion\":\"1.0.0\"}");
                }
                return;
            }

            if (proxyMode && path.startsWith("/api/")) {
                if (!isLanAuthorized(reqHeaders, query)) {
                    sendJson(out, 401, "{\"ok\":false,\"error\":\"Token LAN richiesto o non valido.\"}");
                    return;
                }
                if ("GET".equals(method) && "/api/host-config".equals(path)) {
                    sendJson(out, 200, sharedHostConfigJson);
                    return;
                }
                if ("POST".equals(method) && "/api/http".equals(path)) {
                    handleProxyHttp(out, reqBodyBytes);
                    return;
                }
                if ("GET".equals(method) && "/api/img".equals(path)) {
                    handleProxyImg(out, query);
                    return;
                }
                if ("POST".equals(method) && "/api/hls/start".equals(path)) {
                    handleProxyHlsStart(out, reqBodyBytes, originBase);
                    return;
                }
                if ("POST".equals(method) && "/api/hls/token".equals(path)) {
                    sendJson(out, 200, "{\"ok\":true}");
                    return;
                }
                if ("GET".equals(method) && "/api/hls/probe".equals(path)) {
                    handleProxyHlsProbe(out, query);
                    return;
                }
                if ("GET".equals(method) && "/api/hls/proxy".equals(path)) {
                    String targetUrl = getQueryParam(query, "url");
                    String sid = getQueryParam(query, "sid");
                    if (targetUrl == null || targetUrl.isEmpty()) {
                        sendText(out, 400, "text/plain; charset=utf-8", "Missing url");
                        return;
                    }
                    Map<String, String> hdrs = (sid != null && proxySessions.containsKey(sid))
                            ? proxySessions.get(sid)
                            : new HashMap<>();
                    String ltPart = (lanToken != null && !lanToken.isEmpty())
                            ? ("&lt=" + URLEncoder.encode(lanToken, "UTF-8"))
                            : "";
                    String prefix = (sid != null && !sid.isEmpty())
                            ? (originBase + "/api/hls/proxy?sid=" + URLEncoder.encode(sid, "UTF-8") + ltPart + "&url=")
                            : (originBase + "/api/hls/proxy?" + (ltPart.isEmpty() ? "" : (ltPart.substring(1) + "&")) + "url=");
                    handleStreamProxy(out, targetUrl, reqHeaders.get("range"), hdrs, prefix, 6);
                    return;
                }
            }

            if (path.startsWith("/api/")) {
                sendJson(out, 404, "{\"ok\":false,\"error\":\"Backend API disabled (client-side DB)\"}");
                return;
            }

            if ("GET".equals(method) && serveStatic(out, path)) {
                return;
            }

            sendText(out, 404, "text/plain; charset=utf-8", "Not found");
        } catch (Exception ignored) {
        }
    }

    private void handleProxyHttp(OutputStream out, byte[] bodyBytes) throws IOException {
        try {
            JSONObject body = new JSONObject(new String(bodyBytes, StandardCharsets.UTF_8));
            String url = body.optString("url", "");
            if (url.isEmpty()) {
                sendJson(out, 400, "{\"error\":\"Missing url\"}");
                return;
            }
            if (HttpBridge.isAdOrTrackerUrl(url)) {
                JSONObject blocked = new JSONObject();
                blocked.put("status", 204);
                blocked.put("headers", new JSONObject());
                blocked.put("data", "");
                blocked.put("url", url);
                blocked.put("blocked", true);
                sendJson(out, 200, blocked.toString());
                return;
            }
            String method = body.optString("method", "GET");
            Map<String, String> headers = jsonToMap(body.optJSONObject("headers"));
            String serializer = body.optString("serializer", "urlencoded");
            String bodyStr = null;
            if (body.has("body") && !body.isNull("body")) {
                Object rawBody = body.get("body");
                if (rawBody instanceof JSONObject) {
                    JSONObject obj = (JSONObject) rawBody;
                    if ("json".equalsIgnoreCase(serializer)) {
                        bodyStr = obj.toString();
                        headers.putIfAbsent("Content-Type", "application/json");
                    } else {
                        bodyStr = HttpBridge.formEncode(jsonToMap(obj));
                        headers.putIfAbsent("Content-Type", "application/x-www-form-urlencoded");
                    }
                } else {
                    bodyStr = String.valueOf(rawBody);
                }
            }
            HttpBridge.Response resp = HttpBridge.performRequest(url, method, headers, bodyStr, 20000, 15 * 1024 * 1024);
            JSONObject resObj = new JSONObject();
            resObj.put("status", resp.status);
            resObj.put("headers", new JSONObject(resp.headers));
            resObj.put("data", resp.text());
            resObj.put("url", resp.finalUrl);
            sendJson(out, 200, resObj.toString());
        } catch (Exception e) {
            try {
                JSONObject err = new JSONObject();
                err.put("status", 0);
                err.put("data", "");
                err.put("error", e.getMessage() != null ? e.getMessage() : "Proxy HTTP error");
                sendJson(out, 502, err.toString());
            } catch (Exception ignored) {
            }
        }
    }

    private void handleProxyImg(OutputStream out, String query) throws IOException {
        String targetUrl = getQueryParam(query, "url");
        if (targetUrl == null || (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) || HttpBridge.isAdOrTrackerUrl(targetUrl)) {
            sendText(out, 404, "text/plain", "");
            return;
        }
        try {
            URL u = new URL(targetUrl);
            String ref = getQueryParam(query, "referer");
            if (ref == null || ref.isEmpty()) {
                ref = u.getProtocol() + "://" + u.getAuthority() + "/";
            }
            Map<String, String> headers = new HashMap<>();
            headers.put("Referer", ref);
            headers.put("Accept", "image/*,*/*;q=0.8");
            HttpBridge.Response resp = HttpBridge.performRequest(targetUrl, "GET", headers, null, 10000, 10 * 1024 * 1024);
            String ct = resp.headers.get("content-type");
            if (ct == null) ct = "image/jpeg";
            if (resp.status != 200 || !ct.toLowerCase().startsWith("image/")) {
                sendText(out, 404, "text/plain", "");
                return;
            }
            String hdr = "HTTP/1.1 200 OK\r\n" +
                    "Content-Type: " + ct + "\r\n" +
                    "Content-Length: " + resp.body.length + "\r\n" +
                    "Cache-Control: public, max-age=86400\r\n" +
                    "Connection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.US_ASCII));
            out.write(resp.body);
            out.flush();
        } catch (Exception e) {
            sendText(out, 404, "text/plain", "");
        }
    }

    private void handleProxyHlsStart(OutputStream out, byte[] bodyBytes, String originBase) throws IOException {
        try {
            JSONObject body = bodyBytes.length > 0 ? new JSONObject(new String(bodyBytes, StandardCharsets.UTF_8)) : new JSONObject();
            String sid = UUID.randomUUID().toString().substring(0, 12);
            if (proxySessions.size() > 64) {
                proxySessions.clear();
            }
            proxySessions.put(sid, jsonToMap(body.optJSONObject("headers")));
            JSONObject resObj = new JSONObject();
            resObj.put("sid", sid);
            resObj.put("baseUrl", originBase + "/api/hls/proxy?sid=" + URLEncoder.encode(sid, "UTF-8") + "&url=");
            sendJson(out, 200, resObj.toString());
        } catch (Exception e) {
            sendJson(out, 400, "{\"error\":\"Invalid HLS start body\"}");
        }
    }

    private void handleProxyHlsProbe(OutputStream out, String query) throws IOException {
        String targetUrl = getQueryParam(query, "url");
        String sid = getQueryParam(query, "sid");
        if (targetUrl == null || targetUrl.isEmpty()) {
            sendJson(out, 400, "{\"error\":\"Missing url\"}");
            return;
        }
        Map<String, String> headers = new HashMap<>();
        if (sid != null && proxySessions.containsKey(sid)) {
            headers.putAll(proxySessions.get(sid));
        }
        headers.put("Range", "bytes=0-255");
        try {
            HttpBridge.Response resp = HttpBridge.performRequest(targetUrl, "GET", headers, null, 10000, 65536);
            String ct = resp.headers.get("content-type");
            if (ct == null) ct = "";
            String ctLower = ct.toLowerCase();
            String finalUrl = resp.finalUrl != null ? resp.finalUrl : targetUrl;
            boolean isHls = ctLower.contains("mpegurl") || ctLower.contains("m3u8") || finalUrl.toLowerCase().contains(".m3u8");
            if (!isHls && resp.body != null && resp.body.length > 0) {
                String prefix = new String(resp.body, 0, Math.min(resp.body.length, 64), StandardCharsets.UTF_8).trim();
                if (prefix.startsWith("#EXTM3U")) isHls = true;
            }
            JSONObject resObj = new JSONObject();
            resObj.put("isHls", isHls);
            resObj.put("contentType", ctLower);
            resObj.put("finalUrl", finalUrl);
            sendJson(out, 200, resObj.toString());
        } catch (Exception e) {
            sendJson(out, 200, "{\"isHls\":false,\"contentType\":\"\",\"finalUrl\":\"\"}");
        }
    }

    private void handleStreamProxy(
            OutputStream out,
            String targetUrl,
            String rangeHeader,
            Map<String, String> customHeaders,
            String proxyPrefix,
            int redirectsLeft
    ) throws IOException {
        if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
            sendText(out, 400, "text/plain; charset=utf-8", "Unsupported protocol");
            return;
        }
        if (HttpBridge.isAdOrTrackerUrl(targetUrl)) {
            String hdr = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.US_ASCII));
            out.flush();
            return;
        }

        URL url = new URL(targetUrl);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        HttpBridge.configureHttps(conn);
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(30000);
        conn.setRequestMethod("GET");

        boolean hasUa = false;
        if (customHeaders != null) {
            for (Map.Entry<String, String> e : customHeaders.entrySet()) {
                if (e.getKey() == null || e.getValue() == null || e.getValue().isEmpty()) continue;
                String k = e.getKey();
                if ("user-agent".equalsIgnoreCase(k)) hasUa = true;
                if (!"host".equalsIgnoreCase(k) && !"content-length".equalsIgnoreCase(k)) {
                    conn.setRequestProperty(k, e.getValue());
                }
            }
        }
        if (!hasUa) conn.setRequestProperty("User-Agent", HttpBridge.DEFAULT_UA);
        if (rangeHeader != null && !rangeHeader.isEmpty()) {
            conn.setRequestProperty("Range", rangeHeader);
        }

        int status = conn.getResponseCode();
        if (status >= 300 && status < 400 && redirectsLeft > 0) {
            String location = conn.getHeaderField("Location");
            conn.disconnect();
            if (location != null && !location.isEmpty()) {
                String nextUrl = new URL(url, location).toString();
                handleStreamProxy(out, nextUrl, rangeHeader, customHeaders, proxyPrefix, redirectsLeft - 1);
                return;
            }
        }

        String ct = conn.getContentType();
        if (ct == null) ct = "application/octet-stream";
        String ctLower = ct.toLowerCase();
        String pathLower = url.getPath() != null ? url.getPath().toLowerCase() : "";
        boolean isObviousM3u8 = ctLower.contains("mpegurl") || ctLower.contains("m3u8") || pathLower.endsWith(".m3u8");

        InputStream raw = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        if (raw == null) {
            conn.disconnect();
            sendText(out, status, "text/plain; charset=utf-8", "");
            return;
        }

        try {
            if (isObviousM3u8) {
                byte[] buf = HttpBridge.readUpTo(raw, 4 * 1024 * 1024);
                String rewritten = rewriteM3u8(new String(buf, StandardCharsets.UTF_8), targetUrl, proxyPrefix);
                byte[] outBytes = rewritten.getBytes(StandardCharsets.UTF_8);
                String hdr = "HTTP/1.1 200 OK\r\n" +
                        "Content-Type: application/vnd.apple.mpegurl; charset=utf-8\r\n" +
                        "Content-Length: " + outBytes.length + "\r\n" +
                        "Access-Control-Allow-Origin: *\r\n" +
                        "Cache-Control: no-store\r\n" +
                        "Connection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.US_ASCII));
                out.write(outBytes);
                out.flush();
                return;
            }

            BufferedInputStream bis = new BufferedInputStream(raw, 32768);
            bis.mark(64);
            byte[] head = new byte[32];
            int headRead = bis.read(head);
            bis.reset();
            if (headRead > 0) {
                String prefix = new String(head, 0, headRead, StandardCharsets.UTF_8).trim();
                if (prefix.startsWith("#EXTM3U")) {
                    byte[] buf = HttpBridge.readUpTo(bis, 4 * 1024 * 1024);
                    String rewritten = rewriteM3u8(new String(buf, StandardCharsets.UTF_8), targetUrl, proxyPrefix);
                    byte[] outBytes = rewritten.getBytes(StandardCharsets.UTF_8);
                    String hdr = "HTTP/1.1 200 OK\r\n" +
                            "Content-Type: application/vnd.apple.mpegurl; charset=utf-8\r\n" +
                            "Content-Length: " + outBytes.length + "\r\n" +
                            "Access-Control-Allow-Origin: *\r\n" +
                            "Cache-Control: no-store\r\n" +
                            "Connection: close\r\n\r\n";
                    out.write(hdr.getBytes(StandardCharsets.US_ASCII));
                    out.write(outBytes);
                    out.flush();
                    return;
                }
            }

            StringBuilder hdr = new StringBuilder();
            hdr.append("HTTP/1.1 ").append(status).append(" ").append(statusText(status)).append("\r\n");
            hdr.append("Content-Type: ").append(ct).append("\r\n");
            long contentLen = conn.getContentLengthLong();
            if (contentLen >= 0) {
                hdr.append("Content-Length: ").append(contentLen).append("\r\n");
            }
            String contentRange = conn.getHeaderField("Content-Range");
            if (contentRange != null && !contentRange.isEmpty()) {
                hdr.append("Content-Range: ").append(contentRange).append("\r\n");
            }
            hdr.append("Accept-Ranges: bytes\r\n");
            hdr.append("Access-Control-Allow-Origin: *\r\n");
            hdr.append("Connection: close\r\n\r\n");
            out.write(hdr.toString().getBytes(StandardCharsets.US_ASCII));

            byte[] chunk = new byte[32768];
            int n;
            while ((n = bis.read(chunk)) != -1) {
                out.write(chunk, 0, n);
            }
            out.flush();
        } finally {
            conn.disconnect();
        }
    }

    private String rewriteM3u8(String playlistText, String baseUrlStr, String proxyPrefix) {
        String[] lines = playlistText.split("\\r?\\n", -1);
        StringBuilder sb = new StringBuilder(playlistText.length() + 512);
        URL baseUrl;
        try {
            baseUrl = new URL(baseUrlStr);
        } catch (Exception e) {
            return playlistText;
        }

        for (int i = 0; i < lines.length; i++) {
            String line = lines[i];
            String trimmed = line.trim();
            if (trimmed.isEmpty()) {
                sb.append(line);
            } else if (trimmed.startsWith("#")) {
                Matcher m = URI_ATTR_PATTERN.matcher(line);
                StringBuffer replaced = new StringBuffer();
                while (m.find()) {
                    String rawUri = m.group(1);
                    try {
                        String resolved = new URL(baseUrl, rawUri.trim()).toString();
                        String wrapped = proxyPrefix + URLEncoder.encode(resolved, "UTF-8");
                        m.appendReplacement(replaced, Matcher.quoteReplacement("URI=\"" + wrapped + "\""));
                    } catch (Exception ex) {
                        m.appendReplacement(replaced, Matcher.quoteReplacement(m.group(0)));
                    }
                }
                m.appendTail(replaced);
                sb.append(replaced);
            } else {
                try {
                    String resolved = new URL(baseUrl, trimmed).toString();
                    sb.append(proxyPrefix).append(URLEncoder.encode(resolved, "UTF-8"));
                } catch (Exception ex) {
                    sb.append(line);
                }
            }
            if (i + 1 < lines.length) sb.append('\n');
        }
        return sb.toString();
    }

    private static Map<String, String> jsonToMap(JSONObject obj) {
        Map<String, String> map = new HashMap<>();
        if (obj == null) return map;
        Iterator<String> keys = obj.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            if (!obj.isNull(k)) map.put(k, String.valueOf(obj.opt(k)));
        }
        return map;
    }

    private static byte[] readExact(InputStream in, int length) throws IOException {
        byte[] buf = new byte[length];
        int offset = 0;
        while (offset < length) {
            int n = in.read(buf, offset, length - offset);
            if (n == -1) break;
            offset += n;
        }
        if (offset == length) return buf;
        byte[] trimmed = new byte[offset];
        System.arraycopy(buf, 0, trimmed, 0, offset);
        return trimmed;
    }

    private static String getQueryParam(String query, String key) {
        if (query == null || query.isEmpty()) return null;
        String[] pairs = query.split("&");
        for (String pair : pairs) {
            int eq = pair.indexOf('=');
            if (eq <= 0) continue;
            String k = pair.substring(0, eq);
            if (key.equals(k)) {
                try {
                    return URLDecoder.decode(pair.substring(eq + 1), "UTF-8");
                } catch (Exception e) {
                    return pair.substring(eq + 1);
                }
            }
        }
        return null;
    }

    private boolean serveStatic(OutputStream out, String rawPath) throws IOException {
        String clean = rawPath;
        if (clean.isEmpty() || clean.endsWith("/")) clean += "index.html";
        clean = clean.replaceAll("^/+", "");
        if (clean.isEmpty() || clean.contains("..")) return false;

        byte[] data = readPublicAsset(clean);
        if (data == null) return false;

        String ct = mimeFor(clean);
        String cache = (clean.startsWith("vendor/") || clean.startsWith("icons/"))
                ? "public, max-age=3600"
                : "no-cache, no-store, must-revalidate";
        StringBuilder hdr = new StringBuilder();
        hdr.append("HTTP/1.1 200 OK\r\n");
        hdr.append("Content-Type: ").append(ct).append("\r\n");
        hdr.append("Content-Length: ").append(data.length).append("\r\n");
        hdr.append("Cache-Control: ").append(cache).append("\r\n");
        if ("sw.js".equals(clean)) hdr.append("Service-Worker-Allowed: /\r\n");
        hdr.append("Connection: close\r\n\r\n");
        out.write(hdr.toString().getBytes(StandardCharsets.US_ASCII));
        out.write(data);
        out.flush();
        return true;
    }

    private byte[] readPublicAsset(String relPath) {
        try {
            if (assetManager != null) {
                try (InputStream is = assetManager.open("public/" + relPath)) {
                    return HttpBridge.readUpTo(is, 20 * 1024 * 1024);
                }
            }
            if (staticDir != null) {
                File f = new File(staticDir, relPath);
                String root = staticDir.getCanonicalPath();
                String full = f.getCanonicalPath();
                if (!full.equals(root) && !full.startsWith(root + File.separator)) return null;
                if (f.isFile()) {
                    try (InputStream is = new FileInputStream(f)) {
                        return HttpBridge.readUpTo(is, 20 * 1024 * 1024);
                    }
                }
            }
        } catch (IOException ignored) {
        }
        return null;
    }

    private static String mimeFor(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html")) return "text/html; charset=utf-8";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".json")) return "application/json; charset=utf-8";
        if (p.endsWith(".webmanifest")) return "application/manifest+json; charset=utf-8";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        return "application/octet-stream";
    }

    private static void sendJson(OutputStream out, int code, String json) throws IOException {
        byte[] body = json.getBytes(StandardCharsets.UTF_8);
        String hdr = "HTTP/1.1 " + code + " " + statusText(code) + "\r\n" +
                "Content-Type: application/json; charset=utf-8\r\n" +
                "Content-Length: " + body.length + "\r\n" +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n\r\n";
        out.write(hdr.getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }

    private static void sendText(OutputStream out, int code, String ct, String text) throws IOException {
        byte[] body = text.getBytes(StandardCharsets.UTF_8);
        String hdr = "HTTP/1.1 " + code + " " + statusText(code) + "\r\n" +
                "Content-Type: " + ct + "\r\n" +
                "Content-Length: " + body.length + "\r\n" +
                "Connection: close\r\n\r\n";
        out.write(hdr.getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }

    private static String statusText(int code) {
        switch (code) {
            case 200: return "OK";
            case 204: return "No Content";
            case 206: return "Partial Content";
            case 400: return "Bad Request";
            case 404: return "Not Found";
            case 502: return "Bad Gateway";
            default: return "OK";
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\n') break;
            if (b != '\r') baos.write(b);
        }
        if (b == -1 && baos.size() == 0) return null;
        return baos.toString("ISO-8859-1");
    }
}
