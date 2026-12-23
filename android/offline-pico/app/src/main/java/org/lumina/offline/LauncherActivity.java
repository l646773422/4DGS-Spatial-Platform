package org.lumina.offline;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.PermissionInfo;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class LauncherActivity extends Activity {
    private static final int TREE = 10, FILES = 11, SAVE = 12, XR_PERMS = 14;
    private static final String BROWSER = "com.picoxr.browser";
    private static final String HOST_UA_TOKEN = "LuminaPicoHost/1";
    private static final String EXTRA_SESSION = "android.support.customtabs.extra.SESSION";
    private static final String EXTRA_TOOLBAR_COLOR = "android.support.customtabs.extra.TOOLBAR_COLOR";
    private static final String EXTRA_URLBAR_HIDING = "android.support.customtabs.extra.ENABLE_URLBAR_HIDING";
    private static final String EXTRA_TITLE_VISIBILITY = "android.support.customtabs.extra.TITLE_VISIBILITY";
    private static final String[] RUNTIME_XR_PERMS = {
            "com.picovr.permission.HAND_TRACKING",
            "android.permission.HAND_TRACKING",
            "android.permission.SCENE_UNDERSTANDING",
    };
    private static final ExecutorService DISK = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private FrameLayout root, webHost, customHost;
    private View customView;
    private WebChromeClient.CustomViewCallback customCallback;
    private LinearLayout splash, panel, advancedGroup;
    private ScrollView setupScreen;
    private TextView splashStatus, title, details, status;
    private Button openTheatre, stopSvc, toggleAdvanced, select, files, staged, cancel, check, saveDiag, tryWebView;
    private ProgressBar progress;
    private Release release;
    private WebView web;
    private boolean ready, busy, visible, externalBrowserMode, setupOpen, advancedOpen, permsRequested;
    private volatile boolean cancelled;
    private int lastPercent;

    static Intent browserIntent(String url) {
        return new Intent(Intent.ACTION_VIEW, Uri.parse(url))
                .addCategory(Intent.CATEGORY_BROWSABLE).setPackage(BROWSER);
    }

    static Intent customTabIntent(String url) {
        Intent intent = browserIntent(url);
        Bundle session = new Bundle();
        session.putBinder(EXTRA_SESSION, null);
        intent.putExtras(session);
        intent.putExtra(EXTRA_TOOLBAR_COLOR, 0xff080e19);
        intent.putExtra(EXTRA_URLBAR_HIDING, true);
        intent.putExtra(EXTRA_TITLE_VISIBILITY, 1);
        return intent;
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        root = new FrameLayout(this);
        root.setBackgroundColor(0xff080e19);
        webHost = new FrameLayout(this);
        webHost.setBackgroundColor(0xff080e19);
        webHost.setVisibility(View.GONE);
        root.addView(webHost, match());

        customHost = new FrameLayout(this);
        customHost.setBackgroundColor(Color.BLACK);
        customHost.setVisibility(View.GONE);
        root.addView(customHost, match());

        buildSetupView();
        setupScreen.setVisibility(View.GONE);
        root.addView(setupScreen, match());

        buildSplashView();
        root.addView(splash, match());

        setContentView(root);
        inspect(false, true);
    }

    private static FrameLayout.LayoutParams match() {
        return new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
    }

    private void buildSplashView() {
        splash = new LinearLayout(this);
        splash.setOrientation(LinearLayout.VERTICAL);
        splash.setGravity(Gravity.CENTER);
        splash.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{0xff0d162a, 0xff080e19, 0xff0a1824}));
        splash.setPadding(dp(32), dp(32), dp(32), dp(32));
        splash.addView(makeLabel("✦   L U M I N A   ·   星 穹 剧 场", 14, 0xfff4d6a1), row());
        ProgressBar spinner = new ProgressBar(this);
        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(dp(36), dp(36));
        sp.topMargin = dp(20);
        splash.addView(spinner, sp);
        splashStatus = makeLabel("正在打开星穹剧场…", 15, 0xffcbd7ec);
        splash.addView(splashStatus, row());
    }

    private void buildSetupView() {
        setupScreen = new ScrollView(this);
        setupScreen.setFillViewport(true);
        setupScreen.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{0xff131e36, 0xff080e19, 0xff0d1d29}));
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.setPadding(dp(28), dp(26), dp(28), dp(26));
        setupScreen.addView(panel);
        panel.addView(makeLabel("✦   L U M I N A   ·   星 穹 剧 场", 13, 0xfff4d6a1), row());
        title = makeLabel("星穹剧场", 28, Color.WHITE);
        panel.addView(title, row());
        details = makeLabel("", 14, 0xffb5c9ef);
        panel.addView(details, row());
        status = makeLabel("正在准备片源…", 15, 0xffffdc9e);
        panel.addView(status, row());
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        panel.addView(progress, row());

        openTheatre = button(panel, "打开选片大厅", true, v -> startTheatre(false));
        stopSvc = button(panel, "停止后台演出服务", false, v -> {
            externalBrowserMode = false;
            stopService(new Intent(this, ShowService.class));
            status.setText("已停止后台离线服务");
            main.postDelayed(this::refreshSetup, 300);
        });
        select = button(panel, "导入 U 盘片源目录", true, v -> choose(TREE));
        files = button(panel, "改选清单、签名和全部分片", false, v -> choose(FILES));
        staged = button(panel, "导入电脑已传送的片源", false, v -> install(null, false));
        cancel = button(panel, "取消导入", false, v -> cancelled = true);
        toggleAdvanced = button(panel, "片源校验与诊断", false, v -> {
            advancedOpen = !advancedOpen;
            refreshSetup();
        });

        advancedGroup = new LinearLayout(this);
        advancedGroup.setOrientation(LinearLayout.VERTICAL);
        advancedGroup.setGravity(Gravity.CENTER_HORIZONTAL);
        panel.addView(advancedGroup, row());
        check = button(advancedGroup, "完整校验片源", false, v -> inspect(release != null, false));
        saveDiag = button(advancedGroup, "导出宿主诊断", false, v -> choose(SAVE));
        tryWebView = button(advancedGroup, "实验：内嵌 WebView 试测", false, v -> {
            requestXrPermissionsOnce();
            startTheatre(true);
        });
    }

    private void requestXrPermissionsOnce() {
        List<String> needed = new ArrayList<>();
        PackageManager pm = getPackageManager();
        for (String perm : RUNTIME_XR_PERMS) {
            try {
                PermissionInfo info = pm.getPermissionInfo(perm, 0);
                if ((info.protectionLevel & PermissionInfo.PROTECTION_MASK_BASE) == PermissionInfo.PROTECTION_DANGEROUS
                        && checkSelfPermission(perm) != PackageManager.PERMISSION_GRANTED) {
                    needed.add(perm);
                }
            } catch (PackageManager.NameNotFoundException ignored) {}
        }
        if (!needed.isEmpty() && !permsRequested && !getSharedPreferences("host", 0).getBoolean("xrPermsAsked", false)) {
            permsRequested = true;
            requestPermissions(needed.toArray(new String[0]), XR_PERMS);
        }
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == XR_PERMS && grantResults.length > 0) {
            getSharedPreferences("host", 0).edit().putBoolean("xrPermsAsked", true).apply();
        }
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private LinearLayout.LayoutParams row() {
        int width = Math.min(dp(400), getResources().getDisplayMetrics().widthPixels - dp(56));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(width, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(10);
        return params;
    }

    private TextView makeLabel(String value, int size, int color) {
        TextView label = new TextView(this);
        label.setText(value);
        label.setTextSize(size);
        label.setTextColor(color);
        label.setGravity(Gravity.CENTER);
        return label;
    }

    private Button button(LinearLayout container, String label, boolean primary, View.OnClickListener action) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setMinHeight(dp(48));
        button.setTextColor(primary ? 0xff16130f : 0xffeef2fa);
        button.setBackgroundTintList(android.content.res.ColorStateList.valueOf(primary ? 0xfff4d6a1 : 0xff22304a));
        button.setOnClickListener(action);
        container.addView(button, row());
        return button;
    }

    private static void show(View view, boolean enabled) { view.setVisibility(enabled ? View.VISIBLE : View.GONE); }

    private void showOnlyWeb() {
        setupOpen = false;
        show(splash, false);
        show(setupScreen, false);
        show(webHost, true);
    }

    private void showSetup() {
        setupOpen = true;
        show(splash, false);
        show(webHost, false);
        show(setupScreen, true);
        refreshSetup();
    }

    private void refreshSetup() {
        boolean live = ShowService.running();
        boolean external = release != null && !release.media.isEmpty();
        boolean needsImport = external && !ready;
        show(openTheatre, ready && !busy);
        openTheatre.setText(live ? "继续星穹剧场" : "打开选片大厅");
        show(stopSvc, live && !busy);
        show(select, needsImport && !busy || (external && advancedOpen && !busy));
        show(files, needsImport && !busy || (external && advancedOpen && !busy));
        File folder = external ? release.importFolder() : null;
        boolean hasStaged = folder != null && new File(folder, Release.MANIFEST).isFile();
        show(staged, hasStaged && (needsImport || advancedOpen) && !busy);
        show(toggleAdvanced, !busy && !needsImport);
        toggleAdvanced.setText(advancedOpen ? "收起片源校验与诊断" : "片源校验与诊断");
        show(advancedGroup, advancedOpen && !busy);
        show(check, !busy);
        check.setText(release == null ? "重新检查" : "完整校验片源");
        show(saveDiag, !busy);
        show(tryWebView, ready && !busy);
        show(progress, busy);
    }

    private void inspect(boolean full, boolean autoLaunch) {
        busy = true;
        cancelled = false;
        String text = full ? "正在核对全部片源摘要…" : "正在打开星穹剧场…";
        splashStatus.setText(text);
        status.setText(text);
        show(cancel, false);
        progress.setIndeterminate(true);
        if (!autoLaunch) showSetup();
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
                String size = total == 0 ? "内置片源" : item.media.size() + " 片 · " + mib(total) + " MiB";
                main.post(() -> {
                    release = item;
                    title.setText(item.title);
                    details.setText("版本 " + item.version + "  ·  " + size);
                    finishWork(ok, ok ? "离线片源已就绪"
                            : "请先导入片源目录 · 可用空间 " + mib(getFilesDir().getUsableSpace()) + " MiB");
                    if (ok && autoLaunch && !setupOpen) {
                        startTheatre(false);
                    } else if (!ok) {
                        showSetup();
                    }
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
        splashStatus.setText(message);
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        refreshSetup();
    }

    private void failure(Exception error, boolean importing) {
        ShowService.event("verification/import " + error.getClass().getSimpleName());
        boolean active = false;
        try { active = importing && ready && release != null && release.ready(); } catch (Exception ignored) {}
        boolean available = active;
        main.post(() -> {
            finishWork(available, cancelled ? "已取消，已验证的分片可继续使用"
                    : (available ? "已保留当前片源 · " : "片源未就绪 · ")
                    + (error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage()));
            showSetup();
        });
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
                status.setText("已保存宿主诊断");
            } catch (Exception e) { status.setText("无法保存诊断"); }
        } else if (request == TREE || request == FILES) install(data, request == TREE);
    }

    private void install(Intent selection, boolean tree) {
        if (busy || release == null) return;
        if (ShowService.running()) {
            stopService(new Intent(this, ShowService.class));
            destroyWebView();
        }
        busy = true;
        cancelled = false;
        lastPercent = -1;
        status.setText("正在验证签名…");
        show(cancel, true);
        progress.setIndeterminate(false);
        progress.setProgress(0);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        refreshSetup();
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
                                " MiB · 剩余 " + remaining + " 片" : "正在核对片源…");
                        show(cancel, remaining > 0);
                    });
                });
                ShowService.event("import verified release=" + release.version);
                main.post(() -> {
                    finishWork(true, "片源已导入，可以拔出 U 盘");
                    startTheatre(false);
                });
            } catch (Exception e) { failure(e, true); }
        });
    }

    private void startTheatre(boolean useEmbeddedWebView) {
        if (!useEmbeddedWebView && browserIntent("http://127.0.0.1/").resolveActivity(getPackageManager()) == null) {
            status.setText("找不到可用的 PICO Browser，可改试内嵌 WebView");
            advancedOpen = true;
            showSetup();
            return;
        }
        busy = true;
        splashStatus.setText("正在进入星穹剧场…");
        status.setText("正在启动离线服务…");
        refreshSetup();
        ResultReceiver receiver = new ResultReceiver(main) {
            @Override protected void onReceiveResult(int code, Bundle data) {
                if (isDestroyed()) return;
                finishWork(code == 200, code == 200 ? "离线服务运行中 · 可随时继续或停止" : "服务启动失败，请校验片源后重试");
                if (code != 200) {
                    showSetup();
                    return;
                }
                String url = data.getString("base") + "/ar/xr/premiere.html?profile=v2&all=1&show=" + release.id;
                if (useEmbeddedWebView) {
                    externalBrowserMode = false;
                    mountTheatreWebView(url);
                    return;
                }
                externalBrowserMode = true;
                showSetup();
                try {
                    startActivity(browserIntent(url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (ActivityNotFoundException | SecurityException e) {
                    try {
                        startActivity(customTabIntent(url));
                    } catch (ActivityNotFoundException | SecurityException fallbackError) {
                        externalBrowserMode = false;
                        status.setText("无法打开 PICO Browser");
                        showSetup();
                    }
                }
            }
        };
        try { startForegroundService(new Intent(this, ShowService.class).putExtra(ShowService.REPLY, receiver)); }
        catch (RuntimeException error) {
            finishWork(true, "系统未允许启动离线服务，请重试");
            showSetup();
        }
    }

    private void mountTheatreWebView(String url) {
        destroyWebView();
        WebView view = createWebView(this, url, main, new HostCallbacks() {
            @Override public void onPageReady() { showOnlyWeb(); }
            @Override public void onShowCustom(View view, WebChromeClient.CustomViewCallback cb) {
                if (customView != null) { cb.onCustomViewHidden(); return; }
                customView = view;
                customCallback = cb;
                customHost.addView(view, match());
                show(customHost, true);
            }
            @Override public void onHideCustom() {
                if (customView == null) return;
                customHost.removeView(customView);
                customView = null;
                show(customHost, false);
                if (customCallback != null) customCallback.onCustomViewHidden();
                customCallback = null;
            }
        });
        view.addJavascriptInterface(new HostBridge(), "LuminaHost");
        web = view;
        webHost.addView(view, match());
    }

    private void destroyWebView() {
        if (web == null) return;
        webHost.removeView(web);
        web.removeJavascriptInterface("LuminaHost");
        web.destroy();
        web = null;
    }

    private void shutdownAndExit() {
        externalBrowserMode = false;
        destroyWebView();
        stopService(new Intent(this, ShowService.class));
        finish();
    }

    private interface HostCallbacks {
        void onPageReady();
        void onShowCustom(View view, WebChromeClient.CustomViewCallback cb);
        void onHideCustom();
    }

    final class HostBridge {
        @JavascriptInterface public boolean hasExternalMedia() {
            return release != null && !release.media.isEmpty();
        }
        @JavascriptInterface public String releaseVersion() {
            return release == null ? "" : String.valueOf(release.version);
        }
        @JavascriptInterface public boolean canOpenBrowser() {
            return browserIntent("http://127.0.0.1/").resolveActivity(getPackageManager()) != null;
        }
        @JavascriptInterface public void openSetup() { main.post(LauncherActivity.this::showSetup); }
        @JavascriptInterface public void saveHostDiagnostics() { main.post(() -> choose(SAVE)); }
        @JavascriptInterface public void openInBrowser() { main.post(() -> startTheatre(false)); }
        @JavascriptInterface public void exitApp() { main.post(LauncherActivity.this::shutdownAndExit); }
    }

    static WebView openProbe(Context context, String url) {
        return createWebView(context, url, new Handler(Looper.getMainLooper()), null);
    }

    private static WebView createWebView(Context context, String url, Handler main, HostCallbacks callbacks) {
        Uri entry = Uri.parse(url);
        String origin = entry.getScheme() + "://" + entry.getAuthority();
        String sessionPrefix = entry.getPath().split("/ar/")[0] + "/ar/";
        WebView web = new WebView(context);
        WebView.setWebContentsDebuggingEnabled(false);
        web.setBackgroundColor(0xff080e19);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setMediaPlaybackRequiresUserGesture(false);
        String ua = settings.getUserAgentString();
        if (ua != null && !ua.contains(HOST_UA_TOKEN)) {
            settings.setUserAgentString(ua + " " + HOST_UA_TOKEN);
        }
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                Uri reqOrigin = request.getOrigin();
                String matched = reqOrigin == null ? "" : reqOrigin.getScheme() + "://" + reqOrigin.getAuthority();
                if (!origin.equals(matched)) {
                    request.deny();
                    return;
                }
                String[] resources = request.getResources();
                ShowService.event("WebView grant " + Arrays.toString(resources));
                main.post(() -> request.grant(resources));
            }
            @Override public void onShowCustomView(View view, CustomViewCallback callback) {
                if (callbacks != null) callbacks.onShowCustom(view, callback);
                else super.onShowCustomView(view, callback);
            }
            @Override public void onHideCustomView() {
                if (callbacks != null) callbacks.onHideCustom();
                else super.onHideCustomView();
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                return !entry.getScheme().equals(uri.getScheme()) || !entry.getAuthority().equals(uri.getAuthority())
                        || uri.getPath() == null || !uri.getPath().startsWith(sessionPrefix);
            }
            @Override public void onPageFinished(WebView view, String page) {
                if (callbacks != null) callbacks.onPageReady();
                view.evaluateJavascript("[isSecureContext,!!navigator.xr].join(',')",
                        result -> ShowService.event("WebView secure,xr=" + result));
            }
        });
        web.loadUrl(url);
        return web;
    }

    @Override public void onBackPressed() {
        if (customView != null) {
            if (customCallback != null) customCallback.onCustomViewHidden();
            return;
        }
        if (web != null && webHost.getVisibility() == View.VISIBLE) {
            web.evaluateJavascript(
                    "window.__luminaOfflineBack ? window.__luminaOfflineBack() : 'exit'",
                    result -> {
                        if ("\"handled\"".equals(result)) return;
                        destroyWebView();
                        showSetup();
                    });
            return;
        }
        super.onBackPressed();
    }

    @Override protected void onResume() {
        super.onResume();
        visible = true;
        if (setupOpen) refreshSetup();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (ready && !busy && !ShowService.running()) {
            startTheatre(false);
        } else if (setupOpen) {
            refreshSetup();
        }
    }

    @Override protected void onPause() { visible = false; super.onPause(); }

    @Override protected void onDestroy() {
        cancelled = true;
        destroyWebView();
        if (isFinishing() && !externalBrowserMode) {
            stopService(new Intent(this, ShowService.class));
        }
        super.onDestroy();
    }
}
