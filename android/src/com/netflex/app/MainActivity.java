package com.netflex.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQ = 4101;
    private static final String EXT_VERSION = "1.0.0";
    private static final String DEFAULT_HOSTING_URL = "https://net-flex.daniele-liguori.workers.dev/";
    private boolean usingLocalFallback = false;

    private static final String BRIDGE_SHIM_JS =
            "(function(){" +
            "if(window.__netflexAndroidBridgeInstalled)return;" +
            "window.__netflexAndroidBridgeInstalled=true;" +
            "window.__netflexAndroidReply=function(raw){" +
            "try{var r=JSON.parse(raw);" +
            "if(r&&r.ok&&r.data&&r.data.isBase64&&typeof r.data.data==='string'){" +
            "var bin=atob(r.data.data);var len=bin.length;var u8=new Uint8Array(len);" +
            "for(var i=0;i<len;i++)u8[i]=bin.charCodeAt(i);" +
            "r.data.data=u8.buffer;delete r.data.isBase64;" +
            "}" +
            "window.postMessage(r,'*');" +
            "}catch(e){}" +
            "};" +
            "window.addEventListener('message',function(ev){" +
            "if(ev.source!==window)return;" +
            "var m=ev.data;" +
            "if(!m||typeof m!=='object'||m.source!=='netflex-page'||!m.id||!m.action)return;" +
            "if(window.NETFlexNativeBridge){window.NETFlexNativeBridge.postMessage(JSON.stringify(m));}" +
            "});" +
            "window.postMessage({source:'netflex-ext',type:'ready',version:'" + EXT_VERSION + "',provider:'android-native'},'*');" +
            "})();";

    private LocalNetFlexServer localServer;
    private WebView webView;
    private FrameLayout rootLayout;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ValueCallback<Uri[]> filePathCallback;
    private boolean playerFullscreen = false;

    private final ExecutorService bridgePool = Executors.newCachedThreadPool();
    private volatile Map<String, String> activeHlsHeaders = new HashMap<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(Color.parseColor("#141414"));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#141414"));
        rootLayout.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        rootLayout.setOnApplyWindowInsetsListener((v, insets) -> {
            if (playerFullscreen) {
                webView.setPadding(0, 0, 0, 0);
                return insets;
            }
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                webView.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            } else {
                webView.setPadding(
                        insets.getSystemWindowInsetLeft(),
                        insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(),
                        insets.getSystemWindowInsetBottom()
                );
            }
            return insets;
        });
        rootLayout.requestApplyInsets();

        setContentView(rootLayout);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setUserAgentString(settings.getUserAgentString() + " NETFlexAndroid/1.3.3");

        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void enterPlayerFullscreen() {
                runOnUiThread(() -> {
                    playerFullscreen = true;
                    webView.setPadding(0, 0, 0, 0);
                    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    getWindow().getDecorView().setSystemUiVisibility(
                            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    );
                });
            }

            @JavascriptInterface
            public void exitPlayerFullscreen() {
                runOnUiThread(() -> {
                    playerFullscreen = false;
                    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                    rootLayout.requestApplyInsets();
                });
            }
        }, "AndroidBridge");

        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void postMessage(final String reqJson) {
                bridgePool.execute(() -> handleBridgeMessage(reqJson));
            }
        }, "NETFlexNativeBridge");

        String intentUrl = getIntent() != null ? getIntent().getStringExtra("hosting_url") : null;
        String appHost = "127.0.0.1";
        String startUrl;

        if (intentUrl != null && "local".equalsIgnoreCase(intentUrl.trim())) {
            usingLocalFallback = true;
            startUrl = startLocalFallback();
        } else {
            String remoteHostingUrl = (intentUrl != null && !intentUrl.trim().isEmpty())
                    ? intentUrl.trim()
                    : DEFAULT_HOSTING_URL;
            startUrl = remoteHostingUrl;
            try {
                String h = new URI(startUrl).getHost();
                if (h != null) appHost = h;
            } catch (Exception ignored) {
            }
        }

        final String allowedHost = appHost;
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                view.evaluateJavascript(BRIDGE_SHIM_JS, null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                view.evaluateJavascript(BRIDGE_SHIM_JS, null);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri != null ? uri.getHost() : null;
                if (allowedHost.equals(host) || "127.0.0.1".equals(host) || "localhost".equals(host)) {
                    return false;
                }
                if (uri != null && ("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme()))) {
                    try {
                        Intent browserIntent = new Intent(Intent.ACTION_VIEW, uri);
                        startActivity(browserIntent);
                    } catch (Exception ignored) {
                    }
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (!usingLocalFallback && request != null && request.isForMainFrame()) {
                    usingLocalFallback = true;
                    view.loadUrl(startLocalFallback());
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                super.onReceivedHttpError(view, request, errorResponse);
                if (!usingLocalFallback && request != null && request.isForMainFrame()
                        && errorResponse != null && errorResponse.getStatusCode() >= 500) {
                    usingLocalFallback = true;
                    view.loadUrl(startLocalFallback());
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(intent, "Seleziona file"), FILE_CHOOSER_REQ);
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    onHideCustomView();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                webView.setVisibility(View.GONE);
                rootLayout.addView(customView, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                ));
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                getWindow().getDecorView().setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                                | View.SYSTEM_UI_FLAG_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                );
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                rootLayout.removeView(customView);
                customView = null;
                if (customViewCallback != null) {
                    customViewCallback.onCustomViewHidden();
                    customViewCallback = null;
                }
                webView.setVisibility(View.VISIBLE);
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                rootLayout.requestApplyInsets();
            }
        });

        webView.clearCache(true);
        webView.loadUrl(startUrl);
    }

    private String startLocalFallback() {
        try {
            if (localServer == null) {
                localServer = new LocalNetFlexServer(getFilesDir(), getAssets());
                localServer.start();
            }
            return "http://127.0.0.1:" + localServer.getPort() + "/";
        } catch (Exception e) {
            throw new RuntimeException("Unable to start NET-Flex server", e);
        }
    }

    private void handleBridgeMessage(String reqJson) {
        String id = "";
        try {
            JSONObject msg = new JSONObject(reqJson);
            id = msg.optString("id", "");
            String action = msg.optString("action", "");
            JSONObject payload = msg.optJSONObject("payload");
            if (payload == null) payload = new JSONObject();

            JSONObject data;
            switch (action) {
                case "PING": {
                    data = new JSONObject();
                    data.put("version", EXT_VERSION);
                    data.put("provider", "android-native");
                    JSONArray caps = new JSONArray();
                    caps.put("http");
                    caps.put("hls-proxy");
                    caps.put("img-fetch");
                    caps.put("open-vlc");
                    caps.put("lan-proxy");
                    data.put("capabilities", caps);
                    break;
                }
                case "HTTP_REQUEST": {
                    data = handleNativeHttp(payload);
                    break;
                }
                case "HLS_START": {
                    activeHlsHeaders = jsonToStringMap(payload.optJSONObject("headers"));
                    if (localServer != null) {
                        localServer.setStreamHeaders(activeHlsHeaders);
                    }
                    data = new JSONObject();
                    data.put("sid", "android");
                    data.put("ok", true);
                    if (localServer != null && localServer.getPort() > 0) {
                        data.put("proxyPrefix", "http://127.0.0.1:" + localServer.getPort() + "/local-stream?url=");
                    }
                    break;
                }
                case "HLS_CLEAR": {
                    activeHlsHeaders = new HashMap<>();
                    if (localServer != null) {
                        localServer.clearStreamHeaders();
                    }
                    data = new JSONObject();
                    data.put("ok", true);
                    break;
                }
                case "HLS_PROBE": {
                    data = handleNativeHlsProbe(payload);
                    break;
                }
                case "HLS_FETCH": {
                    data = handleNativeHlsFetch(payload);
                    break;
                }
                case "IMG_INIT_RULES": {
                    data = new JSONObject();
                    data.put("ok", true);
                    break;
                }
                case "OPEN_VLC": {
                    String streamUrl = payload.optString("url", "");
                    if (streamUrl.isEmpty()) {
                        sendBridgeError(id, "Missing stream url");
                        return;
                    }
                    String streamTitle = payload.optString("title", "NET-Flex");
                    runOnUiThread(() -> {
                        Intent vlcIntent = new Intent(Intent.ACTION_VIEW);
                        vlcIntent.setDataAndType(Uri.parse(streamUrl), "video/*");
                        vlcIntent.setPackage("org.videolan.vlc");
                        vlcIntent.putExtra("title", streamTitle);
                        try {
                            startActivity(vlcIntent);
                        } catch (ActivityNotFoundException e) {
                            Intent fallback = new Intent(Intent.ACTION_VIEW);
                            fallback.setDataAndType(Uri.parse(streamUrl), "video/*");
                            fallback.putExtra("title", streamTitle);
                            try {
                                startActivity(Intent.createChooser(fallback, "Apri stream con..."));
                            } catch (Exception ignored) {
                            }
                        }
                    });
                    data = new JSONObject();
                    data.put("ok", true);
                    break;
                }
                case "LAN_PROXY_STATUS": {
                    data = LanProxyService.getStatusJson();
                    break;
                }
                case "LAN_PROXY_START": {
                    JSONArray pluginsArr = payload.optJSONArray("plugins");
                    JSONObject stateObj = payload.optJSONObject("state");
                    JSONObject cfgObj = new JSONObject();
                    cfgObj.put("ok", true);
                    cfgObj.put("plugins", pluginsArr != null ? pluginsArr : new JSONArray());
                    if (stateObj != null) cfgObj.put("state", stateObj);
                    LanProxyService.setHostConfigJson(cfgObj.toString());
                    LanProxyService.startServerIfNeeded(getApplicationContext());
                    Intent svcIntent = new Intent(MainActivity.this, LanProxyService.class);
                    svcIntent.setAction(LanProxyService.ACTION_START);
                    if (Build.VERSION.SDK_INT >= 26) {
                        startForegroundService(svcIntent);
                    } else {
                        startService(svcIntent);
                    }
                    data = LanProxyService.getStatusJson();
                    break;
                }
                case "LAN_PROXY_SYNC_CONFIG": {
                    JSONArray pluginsArr = payload.optJSONArray("plugins");
                    JSONObject stateObj = payload.optJSONObject("state");
                    JSONObject cfgObj = new JSONObject();
                    cfgObj.put("ok", true);
                    cfgObj.put("plugins", pluginsArr != null ? pluginsArr : new JSONArray());
                    if (stateObj != null) cfgObj.put("state", stateObj);
                    LanProxyService.setHostConfigJson(cfgObj.toString());
                    data = new JSONObject();
                    data.put("ok", true);
                    break;
                }
                case "LAN_PROXY_STOP": {
                    LanProxyService.stopServerIfRunning();
                    Intent stopIntent = new Intent(MainActivity.this, LanProxyService.class);
                    stopIntent.setAction(LanProxyService.ACTION_STOP);
                    stopService(stopIntent);
                    data = LanProxyService.getStatusJson();
                    break;
                }
                default:
                    sendBridgeError(id, "Unknown action: " + action);
                    return;
            }

            JSONObject reply = new JSONObject();
            reply.put("source", "netflex-ext");
            reply.put("id", id);
            reply.put("ok", true);
            reply.put("data", data);
            deliverBridgeReply(reply.toString());
        } catch (Exception e) {
            sendBridgeError(id, e.getMessage() != null ? e.getMessage() : "Android bridge error");
        }
    }

    private JSONObject handleNativeHttp(JSONObject payload) throws Exception {
        String url = payload.optString("url", "");
        if (url.isEmpty()) throw new IllegalArgumentException("Missing url");
        if (HttpBridge.isAdOrTrackerUrl(url)) {
            JSONObject blocked = new JSONObject();
            blocked.put("status", 204);
            blocked.put("headers", new JSONObject());
            blocked.put("data", "");
            blocked.put("url", url);
            blocked.put("blocked", true);
            return blocked;
        }

        String method = payload.optString("method", "GET");
        Map<String, String> headers = jsonToStringMap(payload.optJSONObject("headers"));
        String serializer = payload.optString("serializer", "urlencoded");

        String bodyStr = null;
        if (payload.has("body") && !payload.isNull("body")) {
            Object rawBody = payload.get("body");
            if (rawBody instanceof JSONObject) {
                JSONObject obj = (JSONObject) rawBody;
                if ("json".equalsIgnoreCase(serializer)) {
                    bodyStr = obj.toString();
                    if (!hasHeaderIgnoreCase(headers, "Content-Type")) {
                        headers.put("Content-Type", "application/json");
                    }
                } else {
                    bodyStr = HttpBridge.formEncode(jsonToStringMap(obj));
                    if (!hasHeaderIgnoreCase(headers, "Content-Type")) {
                        headers.put("Content-Type", "application/x-www-form-urlencoded");
                    }
                }
            } else {
                bodyStr = String.valueOf(rawBody);
            }
        }

        HttpBridge.Response resp = HttpBridge.performRequest(url, method, headers, bodyStr, 20000, 15 * 1024 * 1024);
        JSONObject out = new JSONObject();
        out.put("status", resp.status);
        out.put("headers", new JSONObject(resp.headers));
        out.put("data", resp.text());
        out.put("url", resp.finalUrl);
        return out;
    }

    private JSONObject handleNativeHlsProbe(JSONObject payload) throws Exception {
        String targetUrl = payload.optString("url", "");
        JSONObject out = new JSONObject();
        if (targetUrl.isEmpty()) {
            out.put("isHls", false);
            out.put("contentType", "");
            out.put("finalUrl", targetUrl);
            return out;
        }
        Map<String, String> headers = new HashMap<>(activeHlsHeaders);
        headers.putAll(jsonToStringMap(payload.optJSONObject("headers")));
        headers.put("Range", "bytes=0-255");

        try {
            HttpBridge.Response resp = HttpBridge.performRequest(targetUrl, "GET", headers, null, 10000, 65536);
            String ct = resp.headers.get("content-type");
            if (ct == null) ct = "";
            String ctLower = ct.toLowerCase();
            String finalUrl = resp.finalUrl != null ? resp.finalUrl : targetUrl;
            boolean isHls = ctLower.contains("mpegurl") || ctLower.contains("m3u8") || finalUrl.toLowerCase().contains(".m3u8");
            if (!isHls && resp.body != null && resp.body.length > 0) {
                int len = Math.min(resp.body.length, 64);
                String prefix = new String(resp.body, 0, len, StandardCharsets.UTF_8).trim();
                if (prefix.startsWith("#EXTM3U")) isHls = true;
            }
            out.put("isHls", isHls);
            out.put("contentType", ctLower);
            out.put("finalUrl", finalUrl);
            return out;
        } catch (Exception e) {
            out.put("isHls", false);
            out.put("contentType", "");
            out.put("finalUrl", targetUrl);
            return out;
        }
    }

    private JSONObject handleNativeHlsFetch(JSONObject payload) throws Exception {
        String targetUrl = payload.optString("url", "");
        if (targetUrl.isEmpty()) throw new IllegalArgumentException("Missing stream url");
        if (HttpBridge.isAdOrTrackerUrl(targetUrl)) {
            JSONObject blocked = new JSONObject();
            blocked.put("status", 204);
            blocked.put("url", targetUrl);
            blocked.put("headers", new JSONObject());
            blocked.put("data", "");
            return blocked;
        }

        String responseType = payload.optString("responseType", "text");
        Map<String, String> headers = new HashMap<>(activeHlsHeaders);
        headers.putAll(jsonToStringMap(payload.optJSONObject("headers")));

        HttpBridge.Response resp = HttpBridge.performRequest(targetUrl, "GET", headers, null, 30000, 25 * 1024 * 1024);
        JSONObject out = new JSONObject();
        out.put("status", resp.status);
        out.put("url", resp.finalUrl != null ? resp.finalUrl : targetUrl);
        out.put("headers", new JSONObject(resp.headers));

        if ("arraybuffer".equalsIgnoreCase(responseType)) {
            out.put("data", Base64.encodeToString(resp.body, Base64.NO_WRAP));
            out.put("isBase64", true);
        } else {
            out.put("data", resp.text());
        }
        return out;
    }

    private void sendBridgeError(String id, String errorMsg) {
        try {
            JSONObject reply = new JSONObject();
            reply.put("source", "netflex-ext");
            reply.put("id", id);
            reply.put("ok", false);
            reply.put("error", errorMsg);
            deliverBridgeReply(reply.toString());
        } catch (Exception ignored) {
        }
    }

    private void deliverBridgeReply(final String replyJson) {
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript("window.__netflexAndroidReply(" + JSONObject.quote(replyJson) + ")", null);
            }
        });
    }

    private static Map<String, String> jsonToStringMap(JSONObject obj) {
        Map<String, String> map = new HashMap<>();
        if (obj == null) return map;
        Iterator<String> keys = obj.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            if (!obj.isNull(k)) {
                map.put(k, String.valueOf(obj.opt(k)));
            }
        }
        return map;
    }

    private static boolean hasHeaderIgnoreCase(Map<String, String> headers, String name) {
        for (String k : headers.keySet()) {
            if (name.equalsIgnoreCase(k)) return true;
        }
        return false;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQ) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (customView != null) {
            webView.evaluateJavascript("if(document.fullscreenElement){document.exitFullscreen();}", null);
            return;
        }
        if (webView != null) {
            webView.evaluateJavascript(
                    "(function(){var d=document.querySelector('dialog[open]');if(d){d.close();return 'closed';}return 'none';})()",
                    value -> {
                        if (!"\"closed\"".equals(value)) {
                            if (webView.canGoBack()) {
                                webView.goBack();
                            } else {
                                finish();
                            }
                        }
                    }
            );
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        bridgePool.shutdownNow();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        if (localServer != null) {
            localServer.stop();
            localServer = null;
        }
        super.onDestroy();
    }
}
