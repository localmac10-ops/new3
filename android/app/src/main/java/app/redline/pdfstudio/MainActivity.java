package app.redline.pdfstudio;

import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    private static final String EVENT_BACK = "redlineBack";

    // A page that is lost again this soon after it was started afresh would only be lost a third time.
    private static final long RESTART_ONCE_WITHIN_MS = 60_000;

    // Both outlive the activity that a lost page takes with it. Only the main thread touches them.
    private static Long pageLostAt;
    private static boolean restartToExplain;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);

        // A saved state means Android is building the activity a second time: in a fresh process after it
        // killed the app, or in this one after the page was lost.
        boolean restoring = savedInstanceState != null;
        TempFiles.sweepOnce(this, restoring);
        if (restoring) {
            // The launch intent comes round again with the rebuilt activity. Its files were opened the first time.
            IncomingFiles.markConsumed(getIntent());
        }

        // Capacitor builds the bridge in super.onCreate and only knows what was handed to it before that.
        registerPlugin(RedlineFilesPlugin.class);
        bridgeBuilder.addWebViewListener(pageWatch);
        super.onCreate(savedInstanceState);
        // From here on the page gets no file by URL but the copies made for it: see PageFiles.
        bridge.setWebViewClient(new PageFiles(bridge, TempFiles.incoming(this)));
        EdgeToEdge.enable(this);

        getOnBackPressedDispatcher().addCallback(this, backToThePage);
    }

    @Override
    public void onResume() {
        super.onResume();
        if (restartToExplain) {
            // Said here and not when it happened, because the page can be lost while the user is in another app.
            restartToExplain = false;
            Notice.show(this, getString(R.string.page_restarted));
        }
    }

    /**
     * Hands the Back button to the page while it has a sheet, a dialog or a document to close, and back to
     * Android when it has none, so that Back at the start screen leaves the app with the system's own animation.
     * Main thread only.
     */
    void sendBackToThePage(boolean hasLayers) {
        backToThePage.setEnabled(hasLayers);
    }

    private final OnBackPressedCallback backToThePage = new OnBackPressedCallback(false) {
        @Override
        public void handleOnBackPressed() {
            bridge.triggerWindowJSEvent(EVENT_BACK);
        }
    };

    private final WebViewListener pageWatch = new WebViewListener() {
        @Override
        public void onPageStarted(WebView webView) {
            // A page that is only starting has nothing open, whatever the page before it said last.
            backToThePage.setEnabled(false);
            // That last word may still be waiting on the plugin thread. Going round by the same thread puts
            // this second reset behind it, so a page that went away cannot keep the Back button.
            bridge.execute(() -> runOnUiThread(() -> backToThePage.setEnabled(false)));
        }

        /**
         * Android took the page's process away, to free memory or because it crashed. Left unanswered that ends
         * the whole app. The WebView is of no use any more, so the activity is built again around a new one;
         * the page saves its document as it goes and offers it on its start screen.
         */
        @Override
        public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
            if (isFinishing() || isDestroyed()) {
                return true;
            }
            long now = SystemClock.elapsedRealtime();
            boolean again = pageLostAt != null && now - pageLostAt < RESTART_ONCE_WITHIN_MS;
            pageLostAt = now;
            if (again) {
                Notice.show(MainActivity.this, getString(R.string.page_lost_again));
                finish();
            } else {
                restartToExplain = true;
                recreate();
            }
            return true;
        }
    };
}
