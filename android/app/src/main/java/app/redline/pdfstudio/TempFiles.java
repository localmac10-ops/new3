package app.redline.pdfstudio;

import android.content.Context;
import android.os.Environment;
import com.getcapacitor.Logger;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The cache folders that hold copies of the user's documents for a short time, and the sweep that empties them.
 * Every copy lives in a folder of its own, {@code cache/incoming/<id>/} or {@code cache/outgoing/<id>/}.
 */
final class TempFiles {

    static final String LOG_TAG = Logger.tags("RedlineFiles");

    /** One thread for all slow file work that does not belong to a plugin call, so that it runs in order. */
    static final ExecutorService WORKER = Executors.newSingleThreadExecutor();

    // BridgeWebChromeClient names its camera files "JPEG_<time>_<random>.jpg".
    private static final String CAPTURE_PREFIX = "JPEG_";

    private static final AtomicBoolean SWEPT = new AtomicBoolean();

    private TempFiles() {}

    static File incoming(Context context) {
        return new File(context.getCacheDir(), "incoming");
    }

    static File outgoing(Context context) {
        return new File(context.getCacheDir(), "outgoing");
    }

    /** Creates {@code <parent>/<new id>/} and returns it. The id is 32 hex digits, which is what {@link FileRules#isId} accepts. */
    static File newFolder(File parent) throws IOException {
        File folder = new File(parent, UUID.randomUUID().toString().replace("-", ""));
        if (!folder.mkdirs()) {
            throw new IOException("Could not create a folder in " + parent.getName());
        }
        return folder;
    }

    /**
     * The exports that have been in the cache long enough for any app they were shared with to have read them.
     * Younger ones stay: the share sheet hands over a link to the file, and the app the user picked may read it late.
     */
    static List<File> staleExports(Context context) {
        long now = System.currentTimeMillis();
        List<File> stale = new ArrayList<>();
        for (File folder : children(outgoing(context), "")) {
            if (FileRules.isStaleExport(folder.lastModified(), now)) {
                stale.add(folder);
            }
        }
        return stale;
    }

    /** The photos Capacitor's file chooser stores for {@code <input capture>} and never removes. */
    static List<File> captures(Context context) {
        return children(context.getExternalFilesDir(Environment.DIRECTORY_PICTURES), CAPTURE_PREFIX);
    }

    /**
     * Deletes what an earlier run left behind: copies the page never released, exports nobody can still be
     * reading, and the photos of the file chooser's camera.
     * Runs once per process. The list of what to delete is taken now, on the calling thread, so nothing
     * created after this call can be caught by the sweep.
     *
     * @param restoring true when Android is rebuilding the activity after it killed the process. A "save as"
     *     picker or the camera may then still be open and about to use an export or a photo file, so only
     *     the incoming copies, which belonged to the page that died, are removed.
     */
    static void sweepOnce(Context context, boolean restoring) {
        if (!SWEPT.compareAndSet(false, true)) {
            return;
        }
        List<File> stale = children(incoming(context), "");
        if (!restoring) {
            stale.addAll(staleExports(context));
            stale.addAll(captures(context));
        }
        if (stale.isEmpty()) {
            return;
        }
        WORKER.execute(() -> {
            for (File file : stale) {
                if (!delete(file)) {
                    Logger.error(LOG_TAG, "Could not delete a leftover temporary file", null);
                }
            }
        });
    }

    /** Deletes a file or a whole folder. True when nothing is left of it. */
    static boolean delete(File file) {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) {
                delete(child);
            }
        }
        return file.delete() || !file.exists();
    }

    static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        int read;
        while ((read = in.read(buffer)) != -1) {
            out.write(buffer, 0, read);
        }
    }

    /** The first bytes of a file, fewer when the file is shorter. */
    static byte[] head(File file, int length) throws IOException {
        byte[] buffer = new byte[length];
        int filled = 0;
        try (InputStream in = new FileInputStream(file)) {
            int read;
            while (filled < length && (read = in.read(buffer, filled, length - filled)) != -1) {
                filled += read;
            }
        }
        return Arrays.copyOf(buffer, filled);
    }

    /** What a folder holds under names with the given start. Nothing for a folder that is not there. */
    private static List<File> children(File folder, String prefix) {
        List<File> found = new ArrayList<>();
        File[] children = folder == null ? null : folder.listFiles();
        if (children != null) {
            for (File child : children) {
                if (child.getName().startsWith(prefix)) {
                    found.add(child);
                }
            }
        }
        return found;
    }
}
