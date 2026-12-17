package org.lumina.offline;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class LauncherActivity extends Activity {
    private static final int TREE = 10, FILES = 11, SAVE = 12;
    private static final String BROWSER = "com.picoxr.browser";
    private static final ExecutorService DISK = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private LinearLayout panel;
    private ScrollView screen;
    private TextView title, details, status;
    private Button play, probe, stop, select, files, staged, cancel, check, notifications;
    private ProgressBar progress;
    private Release release;
    private WebView web;
    private boolean ready, busy, visible;
    private volatile boolean cancelled;
    private int lastPercent;

    static Intent browserIntent(String url) {
        return new Intent(Intent.ACTION_VIEW, Uri.parse(url))
                .addCategory(Intent.CATEGORY_BROWSABLE).setPackage(BROWSER);
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        screen = new ScrollView(this);
        screen.setFillViewport(true);
        screen.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{0xff172448, 0xff101831, 0xff112d39}));
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.setPadding(dp(28), dp(26), dp(28), dp(26));
        screen.addView(panel);
        setContentView(screen);
        text("✦     L U M I N A    /    星 穹 剧 场", 14, 0xff88f5e1);
        title = text("离线演出", 30, Color.WHITE);
        details = text("", 14, 0xffb5c9ef);
        status = text("正在检查演出…", 16, 0xffffdc9e);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        panel.addView(progress, row());
        play = button("启动剧场", true, v -> start(false));
        probe = button("OS 6 内嵌 WebView 探针", false, v -> start(true));
        stop = button("停止演出", false, v -> {
            stopService(new Intent(this, ShowService.class));
            status.setText("已请求停止，请关闭浏览器中的演出标签页");
            main.postDelayed(this::refresh, 350);
        });
        select = button("导入演出目录", true, v -> choose(TREE));
        files = button("改选清单、签名和全部分片", false, v -> choose(FILES));
        staged = button("导入电脑已传送的演出", false, v -> install(null, false));
        cancel = button("取消导入", false, v -> cancelled = true);
        check = button("完整校验", false, v -> inspect(release != null));
        notifications = button("允许从通知栏停止演出", false, v ->
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 13));
        button("导出本机诊断", false, v -> choose(SAVE));
        inspect(false);
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private LinearLayout.LayoutParams row() {
        int width = Math.min(dp(380), getResources().getDisplayMetrics().widthPixels - dp(56));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(width, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(8);
        return params;
    }

    private TextView text(String value, int size, int color) {
        TextView label = new TextView(this);
        label.setText(value);
        label.setTextSize(size);
        label.setTextColor(color);
        label.setGravity(Gravity.CENTER);
        panel.addView(label, row());
        return label;
    }

    private Button button(String label, boolean primary, View.OnClickListener action) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setMinHeight(dp(48));
        button.setTextColor(primary ? 0xff101831 : 0xffe8f1ff);
        button.setBackgroundTintList(android.content.res.ColorStateList.valueOf(primary ? 0xff88f5e1 : 0xff283958));
        button.setOnClickListener(action);
        panel.addView(button, row());
        return button;
    }

    private void refresh() {
        boolean live = ShowService.running();
        boolean external = release != null && !release.media.isEmpty();
        show(play, ready && !busy);
        play.setText(live ? "继续演出" : "启动剧场");
        show(probe, ready && !busy);
        show(stop, live);
        show(select, external && !live && !busy);
        show(files, external && !live && !busy);
        File folder = external ? release.importFolder() : null;
        show(staged, external && !live && !busy && folder != null && new File(folder, Release.MANIFEST).isFile());
        show(check, !live && !busy);
        check.setText(release == null ? "重新检查" : "完整校验");
        show(progress, busy);
        show(notifications, Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED);
    }

    private static void show(View view, boolean enabled) { view.setVisibility(enabled ? View.VISIBLE : View.GONE); }

    private void inspect(boolean full) {
        busy = true;
        cancelled = false;
        status.setText(full ? "正在核对全部文件摘要…" : "正在检查演出…");
        show(cancel, false);
        progress.setIndeterminate(true);
        refresh();
        DISK.execute(() -> {
            try {
                Release item = new Release(this);
                boolean verified = item.ready();
                if (full || (!verified && item.media.isEmpty())) {
                    item.verifyAndActivate();
                    verified = true;
                }
                boolean ok = verified;
                if (ok && !ShowService.running()) {
                    try (Release.Snapshot snapshot = item.mount();
                         LoopbackServer probe = new LoopbackServer(snapshot.files, 0)) {
                        probe.start();
                        ShowService.selfTest(probe, snapshot.files);
                        ShowService.event("launcher verified release=" + item.version
                                + " HEAD=200 JS=200 media=206 direct=" + probe.fastBytes
                                + " buffered=" + probe.bufferedBytes);
                    }
                }
                long total = 0;
                for (MediaImport.Piece piece : item.media.values()) total += piece.size;
                String size = total == 0 ? "内置演出" : item.media.size() + " 片 · " + mib(total) + " MiB";
                main.post(() -> {
                    release = item;
                    title.setText(item.title);
                    details.setText("版本 " + item.version + "  ·  " + size);
                    finishWork(ok, ok ? "已离线就绪 · 进入剧场时请允许手势追踪"
                            : "请选择含清单的子目录 · 可用 " + mib(getFilesDir().getUsableSpace()) + " MiB");
                });
            } catch (Exception e) {
                failure(e, false);
            }
        });
    }

    private static long mib(long bytes) { return (bytes + 1048575) / 1048576; }

    private void finishWork(boolean ok, String message) {
        if (isDestroyed()) return;
        busy = false;
        ready = ok;
        show(cancel, false);
        status.setText(message);
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        refresh();
    }

    private void failure(Exception error, boolean importing) {
        ShowService.event("verification/import " + error.getClass().getSimpleName());
        boolean active = false;
        try { active = importing && ready && release != null && release.ready(); } catch (Exception ignored) {}
        boolean available = active;
        main.post(() -> finishWork(available, cancelled ? "已取消，已验证的分片可继续使用"
                : (available ? "已保留当前演出 · " : "未就绪 · ")
                + (error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage())));
    }

    private void choose(int request) {
        Intent intent = request == TREE ? new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                : request == FILES ? new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
                    .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                : new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("application/json")
                    .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE, "lumina-diagnostics.json");
        try { startActivityForResult(intent, request); }
        catch (ActivityNotFoundException e) { status.setText("系统不支持此选择器，请改用其他导入方式或电脑部署"); }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (result != RESULT_OK || data == null) return;
        if (request == SAVE && data.getData() != null) {
            try (OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                if (out == null) throw new IOException();
                out.write(ShowService.diagnostics().getBytes(StandardCharsets.UTF_8));
                status.setText("已保存本机诊断");
            } catch (Exception e) { status.setText("无法保存诊断"); }
        } else if (request == TREE || request == FILES) install(data, request == TREE);
    }

    private void install(Intent selection, boolean tree) {
        if (busy || ShowService.running() || release == null) return;
        busy = true;
        cancelled = false;
        lastPercent = -1;
        status.setText("正在验证签名…");
        show(cancel, true);
        progress.setIndeterminate(false);
        progress.setProgress(0);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        refresh();
        DISK.execute(() -> {
            try {
                MediaImport.Source source = selection != null ? new DocumentSource(getContentResolver(), selection, tree)
                        : release.staged();
                release.install(source, (done, total, remaining) -> {
                    if (cancelled) throw new IOException("已取消");
                    int percent = (int) (100 * done / total);
                    if (percent == lastPercent && remaining > 0) return;
                    lastPercent = percent;
                    main.post(() -> {
                        progress.setProgress(percent);
                        status.setText(remaining > 0 ? "正在导入 " + mib(done) + " / " + mib(total) +
                                " MiB · 剩余 " + remaining + " 片" : "正在核对演出文件…");
                        show(cancel, remaining > 0);
                    });
                });
                ShowService.event("import verified release=" + release.version);
                main.post(() -> finishWork(true, "已离线就绪，可以拔出 U 盘"));
            } catch (Exception e) { failure(e, true); }
        });
    }

    private void start(boolean embedded) {
        if (!embedded && browserIntent("http://127.0.0.1/").resolveActivity(getPackageManager()) == null) {
            status.setText("找不到可用的 PICO Browser，请检查系统组件或试用探针");
            return;
        }
        busy = true;
        status.setText("正在检查本机连接…");
        refresh();
        ResultReceiver receiver = new ResultReceiver(main) {
            @Override protected void onReceiveResult(int code, Bundle data) {
                if (isDestroyed()) return;
                finishWork(true, code == 200 ? "本机连接正常 · 可在此继续或停止" : "自检失败，请完整校验后重试");
                if (code != 200 || !visible) return;
                String url = data.getString("base") + "/ar/xr/premiere.html?profile=v2&all=1&show=" + release.id;
                if (embedded) {
                    web = openProbe(LauncherActivity.this, url);
                    setContentView(web);
                }
                else {
                    try { startActivity(browserIntent(url)); }
                    catch (ActivityNotFoundException | SecurityException e) {
                        status.setText("找不到可用的 PICO Browser，请检查系统组件或试用探针");
                    }
                }
            }
        };
        try { startForegroundService(new Intent(this, ShowService.class).putExtra(ShowService.REPLY, receiver)); }
        catch (RuntimeException error) { finishWork(true, "系统未允许启动演出服务，请在前台重试"); }
    }

    static WebView openProbe(Context context, String url) {
        Uri entry = Uri.parse(url);
        WebView web = new WebView(context);
        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                return !entry.getScheme().equals(uri.getScheme()) || !entry.getAuthority().equals(uri.getAuthority())
                        || !uri.getPath().startsWith(entry.getPath().split("/ar/")[0] + "/ar/");
            }
            @Override public void onPageFinished(WebView view, String page) {
                view.evaluateJavascript("[isSecureContext,!!navigator.xr].join(',')",
                        result -> ShowService.event("WebView secure,xr=" + result));
            }
        });
        web.loadUrl(url);
        return web;
    }

    @Override public void onBackPressed() {
        if (web == null) { super.onBackPressed(); return; }
        setContentView(screen);
        web.destroy();
        web = null;
        refresh();
    }

    @Override protected void onResume() {
        super.onResume();
        visible = true;
        refresh();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        refresh();
    }

    @Override protected void onPause() { visible = false; super.onPause(); }

    @Override protected void onDestroy() {
        cancelled = true;
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
