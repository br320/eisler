package dev.eisler.android;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/** The Eisler web app in a WebView: cookies kept, back navigation, downloads, pull to refresh, an offline page. */
public final class MainActivity extends Activity {
    /** Added to the WebView's user agent; the web app hides its "Get the Android app" link when it sees this. */
    private static final String USER_AGENT_MARK = " EislerAndroid/" + BuildConfig.VERSION_NAME;

    /**
     * Tells the app whether the touched element and everything around it is scrolled to the top, so a pull down
     * means "refresh" and not "scroll". Elements with `touch-action: none` (board and 3D viewers) never refresh.
     */
    private static final String PULL_SCRIPT = "(function(){if(window.__eislerPull)return;window.__eislerPull=true;"
            + "function atTop(el){for(;el&&el.nodeType===1;el=el.parentElement){"
            + "if(el.scrollTop>0)return false;"
            + "var t=getComputedStyle(el).touchAction;if(t==='none'||t==='pan-x'||t==='pinch-zoom')return false;}"
            + "var root=document.scrollingElement||document.documentElement;return root.scrollTop<=0;}"
            + "document.addEventListener('touchstart',function(e){EislerPull.setAtTop(atTop(e.target));},{passive:true,capture:true});"
            + "})();";

    private WebView web;
    private PullToRefreshLayout pull;
    private View offline;
    private TextView offlineDetail;
    private String loadedServer;
    private boolean mainFrameFailed;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        configureWebView();
        pull = new PullToRefreshLayout(this, web, this::reload);
        offline = buildOfflineView();
        offline.setVisibility(View.GONE);

        FrameLayout root = new FrameLayout(this);
        root.addView(pull, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(offline, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) loadServer();
        else loadedServer = Settings.serverUrl(this);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        // The address may have been changed in the settings screen.
        if (loadedServer != null && !loadedServer.equals(Settings.serverUrl(this))) loadServer();
    }

    @Override
    protected void onPause() {
        web.onPause();
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation") // without enableOnBackInvokedCallback this is still how back arrives
    public void onBackPressed() {
        if (offline.getVisibility() != View.VISIBLE && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    private void configureWebView() {
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(false); // target=_blank and window.open load in place; back returns
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setUserAgentString(settings.getUserAgentString() + USER_AGENT_MARK);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);

        web.addJavascriptInterface(new PullBridge(), "EislerPull");
        web.setWebViewClient(new Client());
        web.setDownloadListener(this::download);
    }

    private void loadServer() {
        loadedServer = Settings.serverUrl(this);
        showOffline(false, null);
        web.loadUrl(loadedServer);
    }

    private void reload() {
        String current = web.getUrl();
        if (current == null || current.startsWith("data:") || current.equals("about:blank")) loadServer();
        else {
            showOffline(false, null);
            web.reload();
        }
    }

    private boolean isServerUrl(Uri uri) {
        Uri server = Uri.parse(loadedServer == null ? Settings.serverUrl(this) : loadedServer);
        return equalsIgnoreCase(uri.getScheme(), server.getScheme()) && equalsIgnoreCase(uri.getHost(), server.getHost()) && uri.getPort() == server.getPort();
    }

    private static boolean equalsIgnoreCase(String a, String b) {
        return a != null && a.equalsIgnoreCase(b);
    }

    /** Links that leave the server (sign-in pages, datasheets) open in the phone's browser. */
    private void openOutside(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, uri.toString(), Toast.LENGTH_LONG).show();
        }
    }

    private void download(String url, String userAgent, String contentDisposition, String mimeType, long contentLength) {
        String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
        Uri uri = Uri.parse(url);
        if (!"http".equals(uri.getScheme()) && !"https".equals(uri.getScheme())) {
            Toast.makeText(this, getString(R.string.download_failed, name), Toast.LENGTH_LONG).show();
            return;
        }
        try {
            DownloadManager.Request request = new DownloadManager.Request(uri)
                    .setTitle(name)
                    .setMimeType(mimeType)
                    .addRequestHeader("User-Agent", userAgent)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            String cookies = CookieManager.getInstance().getCookie(url);
            if (cookies != null) request.addRequestHeader("Cookie", cookies);
            getSystemService(DownloadManager.class).enqueue(request);
            Toast.makeText(this, getString(R.string.download_started, name), Toast.LENGTH_SHORT).show();
        } catch (RuntimeException e) {
            Toast.makeText(this, getString(R.string.download_failed, e.getMessage()), Toast.LENGTH_LONG).show();
        }
    }

    // ── offline page ──────────────────────────────────────────────────────────────────────────────────────────

    private View buildOfflineView() {
        int pad = dp(28);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(pad, pad, pad, pad);
        box.setBackgroundColor(getColor(R.color.surface_sunken));
        box.setClickable(true); // nothing behind it reacts to touches

        TextView title = new TextView(this);
        title.setText(R.string.offline_title);
        title.setTextSize(22);
        title.setTextColor(getColor(R.color.text));
        title.setGravity(Gravity.CENTER);

        TextView body = new TextView(this);
        body.setText(R.string.offline_body);
        body.setTextSize(16);
        body.setTextColor(getColor(R.color.text));
        body.setGravity(Gravity.CENTER);
        body.setPadding(0, dp(16), 0, dp(8));

        offlineDetail = new TextView(this);
        offlineDetail.setTextSize(13);
        offlineDetail.setTextColor(getColor(R.color.text_muted));
        offlineDetail.setGravity(Gravity.CENTER);
        offlineDetail.setPadding(0, 0, 0, dp(20));

        Button retry = new Button(this);
        retry.setText(R.string.offline_retry);
        retry.setOnClickListener(v -> loadServer());

        Button settings = new Button(this);
        settings.setText(R.string.offline_settings);
        settings.setOnClickListener(v -> startActivity(new Intent(this, SettingsActivity.class)));

        box.addView(title);
        box.addView(body);
        box.addView(offlineDetail);
        box.addView(retry);
        box.addView(settings);
        return box;
    }

    private void showOffline(boolean show, String detail) {
        mainFrameFailed = show;
        offline.setVisibility(show ? View.VISIBLE : View.GONE);
        if (detail != null) offlineDetail.setText(getString(R.string.app_name) + ": " + loadedServer + "\n" + detail);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    // ── WebView callbacks ─────────────────────────────────────────────────────────────────────────────────────

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (isServerUrl(uri)) return false;
            openOutside(uri);
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            mainFrameFailed = false;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            pull.setRefreshing(false);
            if (!mainFrameFailed) {
                offline.setVisibility(View.GONE);
                view.evaluateJavascript(PULL_SCRIPT, null);
            }
            CookieManager.getInstance().flush();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            pull.setRefreshing(false);
            showOffline(true, String.valueOf(error.getDescription()));
        }
    }

    /** Called from the page on every touch start (see {@link #PULL_SCRIPT}); any thread. */
    private final class PullBridge {
        @JavascriptInterface
        public void setAtTop(boolean atTop) {
            pull.setContentAtTop(atTop);
        }
    }
}
