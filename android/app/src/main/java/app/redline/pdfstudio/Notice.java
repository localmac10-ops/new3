package app.redline.pdfstudio;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

/** Tells the user something directly, for the moments when no page is there to do it. */
final class Notice {

    private Notice() {}

    /** Safe to call from any thread. */
    static void show(Context context, String message) {
        Context app = context.getApplicationContext();
        new Handler(Looper.getMainLooper()).post(() -> Toast.makeText(app, message, Toast.LENGTH_LONG).show());
    }
}
