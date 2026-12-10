package com.netflex.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.List;

public class LanProxyService extends Service {
    public static final String ACTION_START = "com.netflex.app.ACTION_LAN_PROXY_START";
    public static final String ACTION_STOP = "com.netflex.app.ACTION_LAN_PROXY_STOP";

    private static final String CHANNEL_ID = "netflex_lan_proxy";
    private static final int NOTIF_ID = 3107;

    private static final Object LOCK = new Object();
    private static LocalNetFlexServer sharedServer = null;
    private static volatile String sharedHostConfigJson = "{\"ok\":true,\"plugins\":[]}";
    private static volatile String sharedLanToken = "";

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    public static void setHostConfigJson(String json) {
        if (json != null && !json.isEmpty()) {
            sharedHostConfigJson = json;
            synchronized (LOCK) {
                if (sharedServer != null) {
                    sharedServer.setSharedHostConfigJson(json);
                }
            }
        }
    }

    public static JSONObject getStatusJson() throws Exception {
        JSONObject out = new JSONObject();
        synchronized (LOCK) {
            boolean running = sharedServer != null && sharedServer.isRunning();
            out.put("running", running);
            out.put("port", running ? sharedServer.getPort() : 0);
            out.put("lanToken", running ? sharedLanToken : "");
            JSONArray arr = new JSONArray();
            if (running) {
                for (String u : sharedServer.getLanUrls()) {
                    arr.put(u);
                }
            }
            out.put("urls", arr);
        }
        return out;
    }

    public static void startServerIfNeeded(Context ctx) throws Exception {
        synchronized (LOCK) {
            if (sharedServer == null || !sharedServer.isRunning()) {
                sharedLanToken = java.util.UUID.randomUUID().toString().replace("-", "");
                sharedServer = new LocalNetFlexServer(ctx.getFilesDir(), ctx.getAssets(), "0.0.0.0", 3107, true);
                sharedServer.setLanToken(sharedLanToken);
                sharedServer.setSharedHostConfigJson(sharedHostConfigJson);
                sharedServer.start();
            } else {
                sharedServer.setSharedHostConfigJson(sharedHostConfigJson);
            }
        }
    }

    public static void stopServerIfRunning() {
        synchronized (LOCK) {
            if (sharedServer != null) {
                sharedServer.stop();
                sharedServer = null;
            }
            sharedLanToken = "";
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            stopServerIfRunning();
            releaseLocks();
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        ensureChannel();
        try {
            startServerIfNeeded(getApplicationContext());
        } catch (Exception ignored) {
        }
        acquireLocks();

        String subtitle = "Proxy LAN attivo";
        synchronized (LOCK) {
            if (sharedServer != null && sharedServer.isRunning()) {
                List<String> urls = sharedServer.getLanUrls();
                if (!urls.isEmpty()) {
                    subtitle = urls.get(0);
                }
            }
        }

        Notification notif = buildNotification(subtitle);
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIF_ID, notif);
        }
        return START_STICKY;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(
                        CHANNEL_ID,
                        "NET-Flex Proxy LAN",
                        NotificationManager.IMPORTANCE_LOW
                );
                ch.setDescription("Mantiene attivo il proxy LAN in background anche a schermo bloccato.");
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotification(String text) {
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) piFlags |= PendingIntent.FLAG_IMMUTABLE;

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(this, 1, openIntent, piFlags);

        Intent stopIntent = new Intent(this, LanProxyService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 2, stopIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        builder.setContentTitle("NET-Flex Proxy LAN attivo")
                .setContentText(text)
                .setSmallIcon(R.drawable.ic_launcher)
                .setOngoing(true)
                .setContentIntent(openPi)
                .addAction(new Notification.Action.Builder(0, "Ferma", stopPi).build());

        return builder.build();
    }

    private void acquireLocks() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NETFlex:LanProxyWakeLock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire();
            }
        } catch (Exception ignored) {
        }

        try {
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    int mode = Build.VERSION.SDK_INT >= 29
                            ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                            : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    wifiLock = wm.createWifiLock(mode, "NETFlex:LanProxyWifiLock");
                    wifiLock.setReferenceCounted(false);
                }
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                wifiLock.acquire();
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {
        }
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onDestroy() {
        stopServerIfRunning();
        releaseLocks();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
