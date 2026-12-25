package app.redline.pdfstudio;

import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.util.HashMap;
import java.util.Map;

/**
 * Keeps the page to the files that were copied for it.
 *
 * Capacitor serves files to the page by URL: any file in the app's own folders, anything on the phone's
 * shared storage that the app can read, and any content another app offers. Once the user has allowed
 * Redline to see the files on the phone, that would be every file there, for whatever script runs in the
 * page, with no list and no id in between. The page needs one thing by URL: the copies in the incoming
 * folder of the cache. Every other request of that kind is refused here, before Capacitor sees it.
 */
final class PageFiles extends BridgeWebViewClient {

    private final File incoming;

    PageFiles(Bridge bridge, File incoming) {
        super(bridge);
        this.incoming = incoming;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        // The decoded path, which is also what Capacitor goes by when it picks the file to read.
        String path = request.getUrl().getPath();
        if (FileRules.isFileRequest(path) && !FileRules.isForIncomingCopy(incoming, path)) {
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", headers, new ByteArrayInputStream(new byte[0]));
        }
        return super.shouldInterceptRequest(view, request);
    }
}
