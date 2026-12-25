package app.redline.pdfstudio;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import androidx.core.content.IntentCompat;
import com.getcapacitor.Logger;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Files that other apps hand to Redline with "Open with" or "Share", and the ones the user picks from the
 * list of PDFs on the phone, which reach the page the same way.
 *
 * The permission to read such a file ends with the activity that received it, and the page can only read
 * files, not content URIs of other apps. So each file is copied into the cache at once and queued until
 * the page asks for it. The queue belongs to the process, not to one activity, so nothing is lost when
 * Android rebuilds the activity while a copy is still running.
 */
final class IncomingFiles {

    /** One copied file, waiting for the page. */
    static final class Entry {

        final String name;
        final String mime;
        final File file;

        Entry(String name, String mime, File file) {
            this.name = name;
            this.mime = mime;
            this.file = file;
        }
    }

    private static final String EXTRA_CONSUMED = "app.redline.pdfstudio.CONSUMED";

    private static final List<Entry> QUEUE = new ArrayList<>();
    private static Runnable listener;

    private IncomingFiles() {}

    /** Sets what runs after new files were queued. One listener at a time: the plugin of the live activity. */
    static synchronized void setListener(Runnable onQueued) {
        listener = onQueued;
    }

    /** Removes the listener, unless a newer activity has already set its own. */
    static synchronized void removeListener(Runnable onQueued) {
        if (listener == onQueued) {
            listener = null;
        }
    }

    /**
     * Marks an intent as dealt with. Android delivers the launch intent again each time it rebuilds the
     * activity, and after it killed the process the copy it delivers has lost the mark set by {@link #accept}.
     */
    static void markConsumed(Intent intent) {
        if (intent == null) {
            return;
        }
        try {
            intent.putExtra(EXTRA_CONSUMED, true);
        } catch (RuntimeException e) {
            // Extras that cannot be unpacked make the intent unreadable for accept() as well, so there is nothing to protect.
            Logger.error(TempFiles.LOG_TAG, "Could not mark the launch intent as handled", e);
        }
    }

    /** Copies the files an intent carries, if it carries any and was not handled before. Returns at once. */
    static void accept(Context context, Intent intent) {
        if (intent == null || !carriesFiles(intent.getAction())) {
            return;
        }
        // Reopening the app from Recents replays the intent of the first launch. The file was opened then.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
            return;
        }
        Context app = context.getApplicationContext();
        List<Uri> uris;
        String declaredType;
        try {
            if (intent.getBooleanExtra(EXTRA_CONSUMED, false)) {
                return;
            }
            uris = urisOf(intent);
            declaredType = intent.getType();
            intent.putExtra(EXTRA_CONSUMED, true);
        } catch (RuntimeException e) {
            // Another app can put anything into the extras, including objects this app cannot unpack.
            Logger.error(TempFiles.LOG_TAG, "Could not read an incoming intent", e);
            Notice.show(app, app.getResources().getQuantityString(R.plurals.incoming_unreadable, 1, 1));
            return;
        }
        if (uris.isEmpty()) {
            Notice.show(app, app.getResources().getQuantityString(R.plurals.incoming_unreadable, 1, 1));
            return;
        }
        TempFiles.WORKER.execute(() -> copyAll(app, uris, declaredType));
    }

    /**
     * Copies a PDF from the phone's storage and queues it like a file another app sent. The file itself is
     * only read. Runs on the calling thread, which must not be the main thread, so that the caller learns
     * whether the page has a file to open.
     *
     * @param deadline the moment on {@link System#nanoTime} after which the caller no longer waits. A copy
     *     that is not done by then is given up and removed, so that no file turns up on a page that was
     *     already told there would be none.
     * @throws FileRules.TooLarge when the file is larger than the page can take
     * @throws FileRules.TookTooLong when the deadline passed first
     */
    static void takeIn(Context context, File pdf, long deadline) throws IOException {
        Context app = context.getApplicationContext();
        queue(Collections.singletonList(store(app, () -> PhonePdfs.read(pdf), pdf.getName(), FileRules.PDF, deadline)));
    }

    /** Hands over everything queued so far. Each file is returned once. */
    static List<Entry> take() {
        synchronized (QUEUE) {
            List<Entry> taken = new ArrayList<>(QUEUE);
            QUEUE.clear();
            return taken;
        }
    }

    private static boolean carriesFiles(String action) {
        return Intent.ACTION_VIEW.equals(action) || Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    private static List<Uri> urisOf(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_VIEW.equals(intent.getAction())) {
            addIfPresent(uris, intent.getData());
        } else if (Intent.ACTION_SEND.equals(intent.getAction())) {
            addIfPresent(uris, IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class));
        } else {
            List<Uri> streams = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (streams != null) {
                for (Uri stream : streams) {
                    addIfPresent(uris, stream);
                }
            }
        }
        return uris;
    }

    private static void addIfPresent(List<Uri> uris, Uri uri) {
        if (uri != null) {
            uris.add(uri);
        }
    }

    private static void copyAll(Context app, List<Uri> uris, String declaredType) {
        int unreadable = 0;
        int unsupported = 0;
        List<Entry> copied = new ArrayList<>();
        for (Uri uri : uris) {
            try {
                Entry entry = copyOne(app, uri, declaredType);
                if (entry == null) {
                    unsupported++;
                } else {
                    copied.add(entry);
                }
            } catch (IOException | RuntimeException e) {
                // Providers answer with security and argument exceptions as often as with I/O errors.
                Logger.error(TempFiles.LOG_TAG, "Could not copy an incoming file", e);
                unreadable++;
            }
        }

        if (!copied.isEmpty()) {
            queue(copied);
        }
        if (unreadable > 0) {
            Notice.show(app, app.getResources().getQuantityString(R.plurals.incoming_unreadable, unreadable, unreadable));
        }
        if (unsupported > 0) {
            Notice.show(app, app.getResources().getQuantityString(R.plurals.incoming_unsupported, unsupported, unsupported));
        }
    }

    /** Puts copies in line for the page and tells it, if it is there to be told. */
    private static void queue(List<Entry> copied) {
        synchronized (QUEUE) {
            QUEUE.addAll(copied);
        }
        Runnable onQueued;
        synchronized (IncomingFiles.class) {
            onQueued = listener;
        }
        if (onQueued != null) {
            onQueued.run();
        }
    }

    /** Returns null when the file is neither a PDF nor an image. */
    private static Entry copyOne(Context app, Uri uri, String declaredType) throws IOException {
        String scheme = uri.getScheme();
        if (ContentResolver.SCHEME_FILE.equals(scheme)) {
            // No other app has a reason to point Redline at Redline's own private files.
            String path = uri.getPath();
            if (path == null || FileRules.isInside(app.getDataDir(), new File(path))) {
                throw new FileNotFoundException("Refused a file URI that is not a shared file");
            }
        } else if (!ContentResolver.SCHEME_CONTENT.equals(scheme)) {
            return null;
        }
        ContentResolver resolver = app.getContentResolver();
        String displayName = displayName(resolver, uri);
        String mime = FileRules.acceptedMime(displayName, resolver.getType(uri), declaredType);
        if (mime == null) {
            return null;
        }
        // No page waits for a file that another app sends, so the copy may take the time it needs.
        return store(app, () -> resolver.openInputStream(uri), displayName, mime, System.nanoTime() + Long.MAX_VALUE / 2);
    }

    /** Where the bytes of a file come from. May give null, as a provider does when it has nothing to give. */
    private interface Source {
        InputStream open() throws IOException;
    }

    /**
     * Copies a file into a folder of its own in the cache, a piece at a time, so that it is never held in
     * memory as a whole. The copy ends at {@link FileRules#MAX_INCOMING_BYTES}: what another app points at
     * need not be a file with an end. Nothing is left in the cache when the copy fails.
     */
    private static Entry store(Context app, Source source, String displayName, String mime, long deadline) throws IOException {
        // The page fetches the copy by URL, where characters such as # and % in a path change its meaning.
        // So the copy gets a plain name on disk, and the real name travels beside it.
        File folder = TempFiles.newFolder(TempFiles.incoming(app));
        try {
            File copy = new File(folder, FileRules.defaultName(mime));
            try (InputStream in = source.open(); OutputStream out = new FileOutputStream(copy)) {
                if (in == null) {
                    throw new FileNotFoundException("The provider returned no data");
                }
                FileRules.copyBounded(in, out, FileRules.MAX_INCOMING_BYTES, deadline);
            }
            if (mime.equals(FileRules.ANY_IMAGE)) {
                // The sender only said "an image" and the name gave nothing away, so the first bytes decide.
                String exact = FileRules.imageTypeOf(TempFiles.head(copy, FileRules.SIGNATURE_BYTES));
                mime = exact == null ? mime : exact;
            }
            return new Entry(FileRules.safeName(displayName, FileRules.defaultName(mime)), mime, copy);
        } catch (IOException | RuntimeException e) {
            TempFiles.delete(folder);
            throw e;
        }
    }

    /** The name a provider shows for a document, or null when it does not say. */
    static String queryName(ContentResolver resolver, Uri uri) {
        String[] columns = { OpenableColumns.DISPLAY_NAME };
        try (Cursor cursor = resolver.query(uri, columns, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                return cursor.getString(0);
            }
        } catch (RuntimeException e) {
            // A provider may refuse the question and still serve the file.
            Logger.error(TempFiles.LOG_TAG, "Could not ask a provider for the name of a file", e);
        }
        return null;
    }

    private static String displayName(ContentResolver resolver, Uri uri) {
        String name = ContentResolver.SCHEME_CONTENT.equals(uri.getScheme()) ? queryName(resolver, uri) : null;
        // The end of the path is the next best name, and all there is for a file URI.
        return name == null ? uri.getLastPathSegment() : name;
    }
}
