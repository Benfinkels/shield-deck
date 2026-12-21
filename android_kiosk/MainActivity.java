package com.ben.shielddeck;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private static final String URL_USB = "http://127.0.0.1:8765/";
    private static final String PREFS = "shield_deck_prefs";
    private static final String KEY_HOST = "lan_host";

    private WebView webView;
    private final Handler handler = new Handler();
    private String lanUrl = "";
    private boolean tryLan = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hideSystemUI();

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String extraHost = getIntent() != null ? getIntent().getStringExtra("host") : null;
        if (extraHost != null && extraHost.startsWith("http")) {
            lanUrl = extraHost.endsWith("/") ? extraHost : (extraHost + "/");
            prefs.edit().putString(KEY_HOST, lanUrl).apply();
        } else {
            lanUrl = prefs.getString(KEY_HOST, "");
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#090a0e"));
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setCacheMode(WebSettings.LOAD_NO_CACHE);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setBuiltInZoomControls(false);
        ws.setDisplayZoomControls(false);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) {
                    scheduleRetry();
                }
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int code, String desc, String failingUrl) {
                scheduleRetry();
            }
        });

        setContentView(webView);
        // Prefer saved LAN URL when running on wall charger; falls back cleanly to USB adb reverse
        if (!lanUrl.isEmpty()) {
            tryLan = true;
            webView.loadUrl(lanUrl);
        } else {
            tryLan = false;
            webView.loadUrl(URL_USB);
        }
    }

    private void scheduleRetry() {
        handler.removeCallbacksAndMessages(null);
        handler.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (!lanUrl.isEmpty()) {
                    tryLan = !tryLan;
                    webView.loadUrl(tryLan ? lanUrl : URL_USB);
                } else {
                    webView.loadUrl(URL_USB);
                }
            }
        }, 2200);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemUI();
        }
    }

    private void hideSystemUI() {
        View decor = getWindow().getDecorView();
        decor.setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_FULLSCREEN
        );
    }
}
