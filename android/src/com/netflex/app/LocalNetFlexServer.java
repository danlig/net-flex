package com.netflex.app;

import android.content.res.AssetManager;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class LocalNetFlexServer {
    private final AssetManager assetManager;
    private final File staticDir;
    private final ExecutorService pool = Executors.newCachedThreadPool();

    private ServerSocket serverSocket;
    private volatile boolean running = false;
    private int port = 0;

    public LocalNetFlexServer(File dataDir, AssetManager assetManager) {
        this.assetManager = assetManager;
        this.staticDir = null;
    }

    public LocalNetFlexServer(File dataDir, File staticDir) {
        this.assetManager = null;
        this.staticDir = staticDir;
    }

    public int start() throws IOException {
        serverSocket = new ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"));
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
        }, "NETFlex-Server-Accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
        return port;
    }

    public int getPort() {
        return port;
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

            while (true) {
                String line = readLine(in);
                if (line == null || line.isEmpty()) break;
            }

            String path = rawTarget;
            int qIdx = rawTarget.indexOf('?');
            if (qIdx >= 0) {
                path = rawTarget.substring(0, qIdx);
            }

            if ("GET".equals(method) && "/api/health".equals(path)) {
                sendJson(out, 200, "{\"ok\":true,\"app\":\"NET-Flex\",\"version\":\"1.3.3\",\"mode\":\"hosting\",\"minExtensionVersion\":\"1.0.0\"}");
                return;
            }

            if (path.startsWith("/api/")) {
                sendJson(out, 404, "{\"ok\":false,\"error\":\"Backend API disabled (hosting-only)\"}");
                return;
            }

            if ("GET".equals(method) && serveStatic(out, path)) {
                return;
            }

            sendText(out, 404, "text/plain; charset=utf-8", "Not found");
        } catch (Exception ignored) {
        }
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
            case 404: return "Not Found";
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
