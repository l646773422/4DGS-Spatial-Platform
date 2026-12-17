package org.lumina.offline;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.security.NetworkSecurityPolicy;
import android.webkit.WebView;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.TreeMap;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;

/** Runs only in a separately signed android:testOnly instrumentation package. */
public final class DeviceProbe extends Instrumentation {
    private final Bundle facts = new Bundle();
    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean activate, idle, clear;
    private WebView web;

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        activate = args != null && "1".equals(args.getString("activate"));
        idle = args != null && "1".equals(args.getString("idle"));
        clear = args != null && "1".equals(args.getString("clear"));
        start();
    }

    @Override public void onStart() {
        Context app = getTargetContext();
        Intent service = new Intent(app, ShowService.class);
        int code = Activity.RESULT_CANCELED;
        try {
            Release release = new Release(app);
            facts.putLong("release", release.version);
            if (!release.ready()) {
                if (release.media.isEmpty()) release.verifyAndActivate();
                else if (activate) {
                    File folder = release.importFolder();
                    if (folder != null) {
                        File manifest = new File(folder, Release.MANIFEST);
                        facts.putString("stagingDirectory", "exists=" + folder.isDirectory() + ",read=" + folder.canRead()
                                + ",write=" + folder.canWrite() + ",traverse=" + folder.canExecute()
                                + ",manifest=" + manifest.isFile() + ",fileRead=" + manifest.canRead());
                    }
                    release.install(release.staged(), (done, total, remaining) -> {});
                    if (clear && release.ready()) clearStaging(app, release);
                }
                else throw new IOException("Import required");
            }
            facts.putBoolean("active", release.ready());
            facts.putInt("pieces", release.media.size());
            NetworkSecurityPolicy policy = NetworkSecurityPolicy.getInstance();
            if (policy.isCleartextTrafficPermitted("outside.invalid") ||
                    !policy.isCleartextTrafficPermitted("127.0.0.1")) throw new IOException("Cleartext policy");

            String base = startHost(app, service);
            String page = base + "/ar/xr/premiere.html?profile=v2&all=1&show=" + release.id;
            facts.putBoolean("picoBrowser", LauncherActivity.browserIntent(page)
                    .resolveActivity(app.getPackageManager()) != null);
            facts.putString("selfTest", "HEAD 200, JS 200, media 206");
            if (!release.media.isEmpty()) checkBoundaries(release, base);
            runOnMainSync(() -> web = LauncherActivity.openProbe(app, page));
            String check = "(()=>{if(!window.premiere?.preflight?.result)return 'waiting';" +
                    "if(!window.deviceCaps){window.deviceCaps='checking';" +
                    "const gl=document.createElement('canvas').getContext('webgl2');" +
                    "const xr=async k=>{try{return !!(await navigator.xr?.isSessionSupported(k))}catch{return 'error'}};" +
                    "Promise.all([xr('immersive-ar'),xr('immersive-vr')]).then(modes=>window.deviceCaps=" +
                    "[isSecureContext,!!navigator.xr,...modes,!!gl,gl?.getParameter(gl.MAX_TEXTURE_SIZE)||0," +
                    "typeof Float16Array!=='undefined',premiere.preflight.result.status].join(','));}" +
                    "return window.deviceCaps})()";
            evaluate("secure_xr_ar_vr_webgl2_maxTexture_float16_preflight", check,
                    "(true|false),(true|false),(true|false|error),(true|false|error)," +
                            "(true|false),[0-9]+,(true|false),(ok|warn|unknown|error)");
            byte[] tests = Integrity.bounded(getContext().getAssets().open("webview-probe.js"), 16384);
            evaluate("webViewChecks", new String(tests, StandardCharsets.UTF_8),
                    "[a-zA-Z0-9]+=(true|false|error)(,[a-zA-Z0-9]+=(true|false|error))*");
            stopHost(app, service);
            String second = startHost(app, service);
            if (base.equals(second)) throw new IOException("Reused session");
            HttpURLConnection stale = (HttpURLConnection) new URL(second.substring(0, second.indexOf("/s/"))
                    + base.substring(base.indexOf("/s/")) + "/api/shows").openConnection(Proxy.NO_PROXY);
            stale.setReadTimeout(4000);
            stale.setConnectTimeout(4000);
            try {
                if (stale.getResponseCode() != 404) throw new IOException("Previous session is still valid");
            } finally { stale.disconnect(); }
            facts.putBoolean("newSession", true);
            if (idle) {
                long start = System.nanoTime();
                while (ShowService.running() && System.nanoTime() - start < TimeUnit.SECONDS.toNanos(660))
                    Thread.sleep(500);
                long seconds = TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - start);
                facts.putLong("idleSeconds", seconds);
                if (seconds < 599 || ShowService.running() || !ShowService.diagnostics().contains("idle timeout"))
                    throw new IOException("Idle timeout");
            }
            code = Activity.RESULT_OK;
        } catch (Exception error) {
            facts.putString("failure", error.getClass().getSimpleName() + " in " + error.getStackTrace()[0].getFileName()
                    + " line " + error.getStackTrace()[0].getLineNumber());
        } finally {
            try { stopHost(app, service); }
            catch (Exception e) { code = Activity.RESULT_CANCELED; }
            facts.putBoolean("stopped", !ShowService.running());
            finish(code, facts);
        }
    }

    private void evaluate(String key, String script, String pattern) throws InterruptedException {
        for (int i = 0; i < 100; i++) {
            Thread.sleep(250);
            ArrayBlockingQueue<String> reply = new ArrayBlockingQueue<>(1);
            runOnMainSync(() -> web.evaluateJavascript(script, reply::offer));
            String result = reply.poll(3, TimeUnit.SECONDS);
            if (result == null) break;
            if (result.matches("\"" + pattern + "\"")) {
                facts.putString(key, result);
                return;
            }
        }
        facts.putString(key, "inconclusive");
    }

    private void checkBoundaries(Release release, String base) throws Exception {
        MessageDigest hash = Integrity.sha();
        int crossings = 0;
        try (Release.Snapshot snapshot = release.mount()) {
            for (var entry : new TreeMap<>(snapshot.files).entrySet()) {
                if (!entry.getKey().endsWith("/actor.gsseq")) continue;
                LogicalFile file = entry.getValue();
                for (long at = 1L << 30; at < file.size; at += 1L << 30) {
                    long from = at - 32, to = Math.min(at + 32, file.size);
                    String interval = from + "-" + (to - 1);
                    HttpURLConnection http = (HttpURLConnection) new URL(base + entry.getKey()).openConnection(Proxy.NO_PROXY);
                    http.setConnectTimeout(4000);
                    http.setReadTimeout(4000);
                    http.setRequestProperty("Range", "bytes=" + interval);
                    http.setRequestProperty("If-Range", file.etag);
                    try {
                        if (http.getResponseCode() != 206 || !file.etag.equals(http.getHeaderField("ETag"))
                                || !("bytes " + interval + "/" + file.size).equals(http.getHeaderField("Content-Range")))
                            throw new IOException("Crossing headers");
                        byte[] body = Integrity.bounded(http.getInputStream(), 64);
                        if (body.length != to - from) throw new IOException("Crossing length");
                        hash.update(body);
                        crossings++;
                    } finally { http.disconnect(); }
                }
            }
        }
        facts.putInt("crossings", crossings);
        if (crossings > 0) facts.putString("boundarySha256", Integrity.hex(hash.digest()));
    }

    private void clearStaging(Context app, Release release) throws IOException {
        MediaImport.Source source = release.staged();
        File folder = release.importFolder();
        byte[] buffer = new byte[256 * 1024];
        for (MediaImport.Piece piece : release.media.values()) {
            MessageDigest hash = Integrity.sha();
            try (InputStream input = source.open(piece.name)) {
                for (int n; (n = input.read(buffer)) > 0;) hash.update(buffer, 0, n);
            }
            if (!Integrity.hex(hash.digest()).equals(piece.sha)) throw new IOException("Staged file changed");
        }
        String[] metadata = {Release.MANIFEST, Release.SIGNATURE};
        for (String name : metadata) {
            byte[] embedded = Integrity.bounded(app.getAssets().open("offline/" + name), Release.LIMIT);
            if (!Arrays.equals(embedded, Integrity.bounded(source.open(name), Release.LIMIT)))
                throw new IOException("Staged metadata differs");
        }
        for (String name : metadata)
            if (!new File(folder, name).delete()) throw new IOException("Staged metadata retained");
        for (MediaImport.Piece piece : release.media.values())
            if (!new File(folder, piece.name).delete()) throw new IOException("Staged media retained");
        facts.putBoolean("removedMatchingStaging", true);
    }

    private String startHost(Context app, Intent service) throws Exception {
        ArrayBlockingQueue<String> reply = new ArrayBlockingQueue<>(1);
        app.startForegroundService(service.putExtra(ShowService.REPLY, new ResultReceiver(main) {
            @Override protected void onReceiveResult(int code, Bundle data) {
                reply.offer(code == 200 ? data.getString("base") : "");
            }
        }));
        String base = reply.poll(15, TimeUnit.SECONDS);
        if (base == null || base.isEmpty()) throw new IOException("Service self-test");
        return base;
    }

    private void stopHost(Context app, Intent service) throws InterruptedException {
        if (web != null) runOnMainSync(() -> { web.destroy(); web = null; });
        app.stopService(service);
        for (int i = 0; i < 50 && ShowService.running(); i++) Thread.sleep(100);
        if (ShowService.running()) throw new IllegalStateException("Could not stop");
    }
}
