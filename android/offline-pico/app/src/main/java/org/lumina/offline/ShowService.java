package org.lumina.offline;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ResultReceiver;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.util.ArrayDeque;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class ShowService extends Service {
    static final String STOP = "org.lumina.offline.STOP";
    static final String REPLY = "reply";
    private static final String CHANNEL = "on-device-show";
    private static final ArrayDeque<String> EVENTS = new ArrayDeque<>();
    private static volatile ShowService active;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile LoopbackServer server;
    private volatile DirectorRelay relay;
    private Release.Snapshot snapshot;
    private boolean closed;

    static boolean running() { return active != null; }

    static synchronized void event(String message) {
        if (EVENTS.size() == 48) EVENTS.removeFirst();
        EVENTS.add(System.currentTimeMillis() + " " + message);
        Log.i("LuminaOffline", message);
    }

    static synchronized String diagnostics() {
        ShowService service = active;
        LoopbackServer http = service == null ? null : service.server;
        try {
            JSONObject result = new JSONObject().put("events", new JSONArray(EVENTS));
            if (http != null) result.put("requests", http.requests.get())
                    .put("directBytes", http.fastBytes.get()).put("bufferedBytes", http.bufferedBytes.get())
                    .put("ranges", http.rangeCount.get()).put("fallbacks", http.fallbackCount.get())
                    .put("maxRequestMs", http.maxRequestMs.get());
            return result.toString(2);
        } catch (org.json.JSONException e) {
            return "{}";
        }
    }

    @Override public void onCreate() {
        super.onCreate();
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "离线演出", NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, ShowService.class).setAction(STOP),
                PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open = PendingIntent.getActivity(this, 2, new Intent(this, LauncherActivity.class),
                PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, CHANNEL)
                .setContentTitle("星穹剧场 · 离线演出").setContentText("仅本机可访问，返回应用可继续或停止")
                .setContentIntent(open).setSmallIcon(R.drawable.star).setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "停止演出", stop).build()).build();
        startForeground(20, notification);
        active = this;
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || STOP.equals(intent.getAction())) {
            stopSelf();
        } else {
            ResultReceiver receiver = intent.getParcelableExtra(REPLY);
            worker.execute(() -> open(receiver));
        }
        return START_NOT_STICKY;
    }

    private void open(ResultReceiver receiver) {
        Bundle result = new Bundle();
        try {
            if (server == null) {
                Release release = new Release(this);
                if (!release.ready()) throw new IOException("演出尚未校验");
                Release.Snapshot files = release.mount();
                LoopbackServer http = null;
                DirectorRelay dirRelay = null;
                try {
                    android.content.SharedPreferences prefs = getSharedPreferences("host", 0);
                    int port = prefs.getInt("port", 0);
                    String savedUrl = prefs.getString("directorUrl", release.directorUrl);
                    boolean manualOnly = prefs.getBoolean("directorManualOnly", false);
                    dirRelay = new DirectorRelay(savedUrl, manualOnly, DirectorRelay.DEFAULT_DISCOVERY_PORT,
                            (nextUrl, nextManual) -> prefs.edit()
                                    .putString("directorUrl", nextUrl)
                                    .putBoolean("directorManualOnly", nextManual)
                                    .apply());
                    http = new LoopbackServer(files.files, port, dirRelay);
                    http.start();
                    selfTest(http, files.files);
                    synchronized (this) {
                        if (closed) return;
                        snapshot = files;
                        server = http;
                        relay = dirRelay;
                        prefs.edit().putInt("port", server.port()).apply();
                        main.postDelayed(this::checkIdle, 15000);
                        event("ready release=" + release.version + " HEAD=200 JS=200 media=206");
                        http = null;
                        dirRelay = null;
                    }
                    relay.probeAsync();
                } finally {
                    if (http != null) http.close();
                    if (dirRelay != null) dirRelay.close();
                    if (snapshot != files) files.close();
                }
            }
            LoopbackServer current = server;
            if (current != null && receiver != null) {
                result.putString("base", current.baseUrl());
                receiver.send(200, result);
            }
        } catch (Exception e) {
            event("startup failed " + e.getClass().getSimpleName());
            if (receiver != null) receiver.send(500, result);
            stopSelf();
        }
    }

    private void checkIdle() {
        if (server == null) return;
        if (server.idle()) {
            event("idle timeout");
            stopSelf();
        } else main.postDelayed(this::checkIdle, 15000);
    }

    static void selfTest(LoopbackServer server, Map<String, LogicalFile> files) throws IOException {
        String media = "/ar/content/id01/model.ftc";
        for (String path : files.keySet()) {
            if (path.endsWith("/actor.gsseq")) { media = path; break; }
        }
        for (String path : new String[]{"/ar/content/catalog.json", "/ar/xr/premiere/app.js", media}) {
            LogicalFile file = files.get(path);
            if (file == null) throw new IOException("Missing self-test resource");
            boolean head = path.endsWith(".json"), range = path.equals(media);
            HttpURLConnection test = (HttpURLConnection) new URL(server.baseUrl() + path).openConnection(Proxy.NO_PROXY);
            test.setInstanceFollowRedirects(false);
            test.setUseCaches(false);
            test.setConnectTimeout(4000);
            test.setReadTimeout(4000);
            test.setRequestMethod(head ? "HEAD" : "GET");
            if (range) test.setRequestProperty("Range", "bytes=0-31");
            try {
                if (test.getResponseCode() != (range ? 206 : 200)
                        || !file.etag.equals(test.getHeaderField("ETag"))
                        || test.getContentLengthLong() != (range ? 32 : file.size)
                        || (head && !"1".equals(test.getHeaderField("X-Show-Store")))
                        || (range && !("bytes 0-31/" + file.size).equals(test.getHeaderField("Content-Range"))))
                    throw new IOException("Loopback headers");
                if (!head) {
                    byte[] bytes = Integrity.bounded(test.getInputStream(), 1024 * 1024);
                    if (bytes.length != (range ? 32 : file.size)) throw new IOException("Loopback body");
                    if (range) {
                        String magic = new String(bytes, 0, 4, java.nio.charset.StandardCharsets.US_ASCII);
                        if (!magic.equals(path.endsWith(".gsseq") ? "GSEQ" : "FTC1")) throw new IOException("Media header");
                    }
                }
            } finally {
                test.disconnect();
            }
        }
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        event("task removed");
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override public synchronized void onDestroy() {
        closed = true;
        main.removeCallbacksAndMessages(null);
        worker.shutdown();
        if (relay != null) {
            relay.close();
            relay = null;
        }
        if (server != null) {
            server.close();
            event("stopped requests=" + server.requests + " direct=" + server.fastBytes
                    + " buffered=" + server.bufferedBytes + " ranges=" + server.rangeCount
                    + " fallbacks=" + server.fallbackCount + " maxMs=" + server.maxRequestMs);
            server = null;
        }
        if (snapshot != null) snapshot.close();
        active = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
