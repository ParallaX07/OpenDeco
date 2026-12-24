package io.github.parallax07.decopanel;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.TextView;

/** The only screen: the panel in a WebView, with native connect and unreachable views over it. */
public final class MainActivity extends Activity {
    private static final String ACTION_CHANGE_ADDRESS =
            "io.github.parallax07.decopanel.CHANGE_ADDRESS";
    private static final String PREF_ADDRESS = "address";
    private static final String STATE_EDITING = "editing";

    // Tells the app which theme the page is showing, now and whenever it changes.
    private static final String WATCH_THEME =
            "(function(){var r=document.documentElement,"
                    + "s=function(){DecoShell.setDark(r.classList.contains('dark'))};"
                    + "if(!window.decoThemeWatch){window.decoThemeWatch=new MutationObserver(s);"
                    + "window.decoThemeWatch.observe(r,{attributes:true,attributeFilter:['class']})}"
                    + "s()})()";

    private enum Page { LOADING, READY, FAILED, RETRYING }

    private SharedPreferences prefs;
    private PanelAddress address;
    private WebView web;
    private Page page = Page.LOADING;
    private boolean editing;
    /** The page's theme, or null until it has reported one. */
    private Boolean pageDark;

    private View root;
    private ViewGroup webHolder;
    private View connectScreen;
    private View errorScreen;
    private View spinner;
    private EditText addressField;
    private TextView addressError;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_main);
        root = findViewById(R.id.root);
        webHolder = findViewById(R.id.web_holder);
        connectScreen = findViewById(R.id.connect_screen);
        errorScreen = findViewById(R.id.error_screen);
        spinner = findViewById(R.id.spinner);
        addressField = findViewById(R.id.address);
        addressError = findViewById(R.id.address_error);

        findViewById(R.id.connect).setOnClickListener(v -> connect());
        addressField.setOnEditorActionListener((v, action, event) -> {
            if (action != EditorInfo.IME_ACTION_GO) {
                return false;
            }
            connect();
            return true;
        });
        findViewById(R.id.retry).setOnClickListener(v -> retry());
        findViewById(R.id.change_address).setOnClickListener(v -> openConnect());

        // From Android 15 the window is always edge to edge. Earlier versions keep the bars
        // outside the window and only need them coloured (see paint()).
        if (Build.VERSION.SDK_INT >= 35) {
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                // Consumed, so the page does not pad for them a second time.
                return WindowInsets.CONSUMED;
            });
        }

        WebView.setWebContentsDebuggingEnabled(
                (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);

        prefs = getPreferences(MODE_PRIVATE);
        address = savedAddress();
        if (address != null) {
            openPanel(state);
        }
        boolean wantsChange = state == null
                ? ACTION_CHANGE_ADDRESS.equals(getIntent().getAction())
                : state.getBoolean(STATE_EDITING);
        if (address == null || wantsChange) {
            openConnect();
        }
        render();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (ACTION_CHANGE_ADDRESS.equals(intent.getAction())) {
            openConnect();
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean(STATE_EDITING, editing);
        if (web != null) {
            web.saveState(state);
        }
    }

    @Override
    protected void onPause() {
        // Writes the login cookie to disk, so it survives the app being killed.
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        dropWebView();
        super.onDestroy();
    }

    // The manifest turns the predictive back callback off, because from targetSdk 36 it would
    // stop this method being called.
    @SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (editing && address != null) {
            editing = false;
            hideKeyboard();
            render();
        } else if (!editing && page == Page.READY && web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    private PanelAddress savedAddress() {
        String saved = prefs.getString(PREF_ADDRESS, null);
        if (saved == null) {
            return null;
        }
        try {
            return PanelAddress.parse(saved);
        } catch (PanelAddress.Invalid e) {
            return null;
        }
    }

    private void openConnect() {
        editing = true;
        addressField.setText(address == null ? "" : address.url());
        addressField.setSelection(addressField.length());
        addressError.setVisibility(View.GONE);
        render();
    }

    private void connect() {
        PanelAddress entered;
        try {
            entered = PanelAddress.parse(addressField.getText().toString());
        } catch (PanelAddress.Invalid e) {
            addressError.setText(e.publicHttp ? R.string.error_public_http : R.string.error_invalid);
            addressError.setVisibility(View.VISIBLE);
            return;
        }
        hideKeyboard();
        prefs.edit().putString(PREF_ADDRESS, entered.url()).apply();
        boolean unchanged = address != null && address.url().equals(entered.url());
        address = entered;
        editing = false;
        if (unchanged && page == Page.READY) {
            render();
        } else {
            openPanel(null);
        }
    }

    /** Starts a fresh WebView, so nothing from an earlier address lingers in its history. */
    @SuppressLint("SetJavaScriptEnabled")
    private void openPanel(Bundle state) {
        dropWebView();
        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        web.setWebViewClient(new PanelClient());
        // Without one, confirm() and beforeunload dialogs are silently dropped.
        web.setWebChromeClient(new WebChromeClient());
        web.addJavascriptInterface(new ThemeBridge(web), "DecoShell");
        webHolder.addView(web, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        page = Page.LOADING;
        pageDark = null;
        render();
        // Saved state is only reused if it still belongs to the saved address.
        boolean restored = state != null
                && web.restoreState(state) != null
                && address.sameOrigin(web.getUrl());
        if (!restored) {
            web.loadUrl(address.url());
        }
    }

    private void retry() {
        page = Page.RETRYING;
        render();
        if (address.sameOrigin(web.getUrl())) {
            web.reload();
        } else {
            web.loadUrl(address.url());
        }
    }

    private void fail() {
        page = Page.FAILED;
        render();
    }

    private void dropWebView() {
        if (web != null) {
            webHolder.removeView(web);
            web.destroy();
            web = null;
        }
    }

    private void hideKeyboard() {
        getSystemService(InputMethodManager.class)
                .hideSoftInputFromWindow(addressField.getWindowToken(), 0);
    }

    private void render() {
        boolean failed = page == Page.FAILED || page == Page.RETRYING;
        show(connectScreen, editing);
        show(errorScreen, !editing && failed);
        show(spinner, !editing && page == Page.LOADING);
        if (web != null) {
            // Invisible until a load has succeeded, so the WebView's error page is never seen.
            web.setVisibility(!editing && page == Page.READY ? View.VISIBLE : View.INVISIBLE);
        }
        findViewById(R.id.retry).setEnabled(page == Page.FAILED);
        if (address != null) {
            ((TextView) findViewById(R.id.error_address)).setText(address.url());
        }
        paint();
    }

    private static void show(View view, boolean visible) {
        view.setVisibility(visible ? View.VISIBLE : View.GONE);
    }

    /** Colours the area behind the system bars to match what is on screen. */
    @SuppressWarnings("deprecation")
    private void paint() {
        boolean systemDark = (getResources().getConfiguration().uiMode
                & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        boolean showingPage = !editing && page == Page.READY && pageDark != null;
        boolean dark = showingPage ? pageDark : systemDark;
        int colour = getColor(dark ? R.color.page_dark : R.color.page_light);
        root.setBackgroundColor(colour);
        if (web != null) {
            web.setBackgroundColor(colour);
        }
        if (Build.VERSION.SDK_INT < 35) {
            getWindow().setStatusBarColor(colour);
            getWindow().setNavigationBarColor(colour);
        }
        // "Light" bars means dark icons.
        if (Build.VERSION.SDK_INT >= 30) {
            int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            WindowInsetsController bars = getWindow().getInsetsController();
            if (bars != null) {
                bars.setSystemBarsAppearance(dark ? 0 : mask, mask);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(dark
                    ? 0
                    : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                            | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
    }

    private final class ThemeBridge {
        private final WebView owner;

        ThemeBridge(WebView owner) {
            this.owner = owner;
        }

        @JavascriptInterface
        public void setDark(boolean dark) {
            // Called on a WebView thread.
            runOnUiThread(() -> {
                if (owner == web) {
                    pageDark = dark;
                    paint();
                }
            });
        }
    }

    private final class PanelClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (!request.isForMainFrame() || address.sameOrigin(url.toString())) {
                return false;
            }
            // Never leave the panel in this view. A tapped web link goes to the browser.
            boolean webLink = "http".equals(url.getScheme()) || "https".equals(url.getScheme());
            if (webLink && request.hasGesture() && !request.isRedirect()) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException ignored) {
                    // No browser installed: the link stays blocked.
                }
            }
            return true;
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            loaded(view, url);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            loaded(view, url);
        }

        private void loaded(WebView view, String url) {
            // Both callbacks also fire for the error page; FAILED filters that out.
            if (view != web || page == Page.FAILED || !address.sameOrigin(url)) {
                return;
            }
            page = Page.READY;
            render();
            view.evaluateJavascript(WATCH_THEME, null);
        }

        @Override
        public void onReceivedError(
                WebView view, WebResourceRequest request, WebResourceError error) {
            if (view == web && request.isForMainFrame()) {
                fail();
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            // The default cancels the load. A bad certificate on the panel itself would
            // otherwise leave an empty screen.
            super.onReceivedSslError(view, handler, error);
            if (view == web && page != Page.READY && address.sameOrigin(error.getUrl())) {
                fail();
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // The dead view may only be removed and destroyed.
            if (view == web) {
                dropWebView();
                recreate();
            }
            return true;
        }
    }
}
