package app.redline.pdfstudio;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.channels.FileChannel;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Moves files between the page and the rest of the device, which a WebView cannot do on its own:
 * out through the system "save as" picker or the share sheet, and in from "Open with" and "Share".
 * It also answers the few questions about the device that the page has no way to ask.
 * Nothing here sends a byte anywhere but to the place the user picks.
 */
@CapacitorPlugin(name = "RedlineFiles")
public class RedlineFilesPlugin extends Plugin {

    private static final String EVENT_INCOMING = "redlineIncoming";
    private static final String UNKNOWN_TYPE = "application/octet-stream";
    private static final String NO_SUCH_FILE = "There is no file in progress with this id.";

    // Only the pickers need the type, and only while the page that began the file is alive, so memory is enough.
    private final Map<String, String> types = new ConcurrentHashMap<>();

    private final Runnable announceIncoming = () -> bridge.triggerWindowJSEvent(EVENT_INCOMING);

    @Override
    public void load() {
        IncomingFiles.setListener(announceIncoming);
    }

    /** Capacitor passes the launch intent through here as well, each time the activity is created. */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        IncomingFiles.accept(getContext(), intent);
    }

    @Override
    protected void handleOnDestroy() {
        IncomingFiles.removeListener(announceIncoming);
    }

    @PluginMethod
    public void begin(PluginCall call) {
        String normalized = FileRules.normalizeMime(call.getString("mime"));
        String type = normalized == null ? UNKNOWN_TYPE : normalized;
        String name = FileRules.safeName(call.getString("name"), FileRules.defaultName(type));
        File root = TempFiles.outgoing(getContext());
        try {
            // An export that was shared has to outlive the share sheet, so only old ones are cleared away here.
            for (File folder : TempFiles.staleExports(getContext())) {
                if (!TempFiles.delete(folder)) {
                    throw new IOException("An older export could not be deleted");
                }
            }
            types.keySet().removeIf(id -> !new File(root, id).isDirectory());

            // The file exists from here on, so that an export of no bytes at all can still be saved.
            File folder = TempFiles.newFolder(root);
            if (!new File(folder, name).createNewFile()) {
                throw new IOException("The file already exists");
            }
            types.put(folder.getName(), type);
            call.resolve(new JSObject().put("id", folder.getName()));
        } catch (IOException e) {
            call.reject(sentence("The file could not be started in the app's cache", e), e);
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        File file = outgoingOrReject(call);
        if (file == null) {
            return;
        }
        String data = call.getString("data");
        if (data == null) {
            call.reject("There is no data to write.");
            return;
        }
        try {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            try (OutputStream out = new FileOutputStream(file, true)) {
                out.write(bytes);
            }
            call.resolve(new JSObject());
        } catch (IllegalArgumentException e) {
            call.reject("The data to write is not valid base64.", e);
        } catch (IOException e) {
            call.reject(sentence("The file could not be written to the app's cache", e), e);
        }
    }

    @PluginMethod
    public void save(PluginCall call) {
        File file = outgoingOrReject(call);
        if (file == null) {
            return;
        }
        Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType(typeOf(file));
        picker.putExtra(Intent.EXTRA_TITLE, file.getName());
        try {
            startActivityForResult(call, picker, "onSaveResult");
        } catch (ActivityNotFoundException e) {
            call.reject("This device has no file picker to save with.", e);
        }
    }

    /**
     * Runs on the main thread when the picker closes. Capacitor drops anything thrown here without a trace,
     * so the work moves to the plugin thread, where every failure is caught and reported.
     */
    @ActivityCallback
    private void onSaveResult(PluginCall call, ActivityResult result) {
        Intent data = result.getData();
        Uri target = result.getResultCode() == Activity.RESULT_OK && data != null ? data.getData() : null;
        execute(() -> finishSave(call, target));
    }

    @PluginMethod
    public void share(PluginCall call) {
        File file = outgoingOrReject(call);
        if (file == null) {
            return;
        }
        Context context = getContext();
        Intent chooser;
        try {
            Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(typeOf(file));
            send.putExtra(Intent.EXTRA_STREAM, uri);
            // The clip is what carries the permission to read the file on to the app the user picks.
            send.setClipData(ClipData.newUri(context.getContentResolver(), file.getName(), uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (!hasReceiver(send)) {
                call.resolve(new JSObject().put("shared", false));
                return;
            }
            chooser = Intent.createChooser(send, null);
            // Redline takes shared PDFs and images itself, and would only offer to open its own export.
            ComponentName[] self = { new ComponentName(context, MainActivity.class) };
            chooser.putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, self);
        } catch (RuntimeException e) {
            call.reject(sentence("The file could not be prepared for sharing", e), e);
            return;
        }
        // The export stays in the cache: the app the user picks reads it whenever it gets round to it.
        bridge.executeOnMainThread(() -> {
            try {
                getActivity().startActivity(chooser);
                call.resolve(new JSObject().put("shared", true));
            } catch (ActivityNotFoundException e) {
                call.resolve(new JSObject().put("shared", false));
            } catch (RuntimeException e) {
                call.reject(sentence("The share sheet could not be opened", e), e);
            }
        });
    }

    @PluginMethod
    public void discard(PluginCall call) {
        String id = call.getString("id");
        if (!FileRules.isId(id)) {
            call.reject(NO_SUCH_FILE);
            return;
        }
        types.remove(id);
        // A file that is already gone counts as discarded.
        if (TempFiles.delete(new File(TempFiles.outgoing(getContext()), id))) {
            call.resolve(new JSObject());
        } else {
            call.reject("The unfinished file could not be deleted from the app's cache.");
        }
    }

    @PluginMethod
    public void takeIncoming(PluginCall call) {
        JSArray files = new JSArray();
        for (IncomingFiles.Entry entry : IncomingFiles.take()) {
            JSObject file = new JSObject();
            file.put("name", entry.name);
            file.put("mime", entry.mime);
            file.put("path", entry.file.getAbsolutePath());
            file.put("size", entry.file.length());
            files.put(file);
        }
        call.resolve(new JSObject().put("files", files));
    }

    @PluginMethod
    public void release(PluginCall call) {
        String path = call.getString("path");
        if (path == null) {
            call.reject("There is no path to release.");
            return;
        }
        try {
            File root = TempFiles.incoming(getContext()).getCanonicalFile();
            File file = new File(path).getCanonicalFile();
            if (!FileRules.isInside(root, file)) {
                call.reject("Only files in the incoming folder can be released.");
                return;
            }
            // Each copy sits alone in a folder of its own, and the folder goes with it.
            File folder = file;
            while (!root.equals(folder.getParentFile())) {
                folder = folder.getParentFile();
            }
            if (TempFiles.delete(folder)) {
                call.resolve(new JSObject());
            } else {
                call.reject("The incoming file could not be deleted from the app's cache.");
            }
        } catch (IOException e) {
            call.reject(sentence("The incoming file could not be released", e), e);
        }
    }

    @PluginMethod
    public void backLayers(PluginCall call) {
        Integer count = call.getInt("count");
        if (count == null) {
            call.reject("There is no count of open layers.");
            return;
        }
        // The Back button belongs to the activity, and Android lets only the main thread change who gets it.
        bridge.executeOnMainThread(() -> {
            ((MainActivity) getActivity()).sendBackToThePage(count > 0);
            call.resolve(new JSObject());
        });
    }

    @PluginMethod
    public void clearCaptures(PluginCall call) {
        boolean allGone = true;
        for (File photo : TempFiles.captures(getContext())) {
            allGone &= TempFiles.delete(photo);
        }
        if (allGone) {
            call.resolve(new JSObject());
        } else {
            call.reject("A photo taken with the camera could not be deleted from the app's storage.");
        }
    }

    /** Only looks. Asking the user is the WebView's job, at the moment the page first wants the camera. */
    @PluginMethod
    public void cameraAllowed(PluginCall call) {
        int state = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.CAMERA);
        call.resolve(new JSObject().put("allowed", state == PackageManager.PERMISSION_GRANTED));
    }

    /**
     * Copies the export to the document the user picked or created in the picker.
     *
     * @param call null, or a call no page is waiting for, when Android killed the app behind the picker.
     *     The export is still in the cache then, and the user is told the outcome directly.
     * @param target null when the user backed out
     */
    private void finishSave(PluginCall call, Uri target) {
        boolean pageWaits = call != null && !PluginCall.CALLBACK_ID_DANGLING.equals(call.getCallbackId());
        File file = call == null ? null : outgoing(call.getString("id"));
        ContentResolver resolver = getContext().getContentResolver();

        if (target == null) {
            if (file != null && !TempFiles.delete(file.getParentFile())) {
                Logger.error(TempFiles.LOG_TAG, "Could not delete an export that was not saved", null);
            }
            if (call != null) {
                call.resolve(new JSObject().put("saved", false));
            }
            return;
        }

        String failure = null;
        Exception cause = null;
        if (file == null) {
            // Nothing was written, so a document that was there before is as it was and stays.
            failure = "The file to save is no longer in the app's cache. Nothing was written to the place you picked.";
            // One the picker made for this save is empty, and would be left behind as a file of no use.
            if (FileRules.wasNewDocument(querySize(resolver, target), () -> readsAsEmpty(resolver, target))) {
                removeDocument(resolver, target);
            }
        } else {
            // The picker also lets the user choose a document that is already there, to replace it.
            boolean wasNew = FileRules.wasNewDocument(querySize(resolver, target), () -> readsAsEmpty(resolver, target));
            boolean opened = false;
            try (InputStream in = new FileInputStream(file); OutputStream out = openEmptied(resolver, target)) {
                opened = true;
                TempFiles.copy(in, out);
                cutAtEnd(out);
            } catch (IOException | RuntimeException e) {
                // Providers answer with security and state exceptions as often as with I/O errors.
                failure = sentence("The file could not be saved to the place you picked", e);
                cause = e;
            }
            if (failure != null && wasNew) {
                if (!removeDocument(resolver, target)) {
                    failure += " An incomplete file may be left there.";
                }
            } else if (failure != null && opened) {
                // An older document is the user's, damaged or not, and is never deleted for them.
                failure += " The file you chose to replace may be damaged now. Save again to put it right.";
            }
        }

        if (failure != null) {
            if (!pageWaits) {
                Notice.show(getContext(), failure);
            }
            if (call != null) {
                call.reject(failure, cause);
            }
            return;
        }

        String name = IncomingFiles.queryName(resolver, target);
        if (!TempFiles.delete(file.getParentFile())) {
            Logger.error(TempFiles.LOG_TAG, "Could not delete an export after saving it", null);
        }
        if (!pageWaits) {
            Notice.show(getContext(), getContext().getString(R.string.saved, name == null ? file.getName() : name));
        }
        JSObject saved = new JSObject().put("saved", true);
        if (name != null) {
            saved.put("name", name);
        }
        call.resolve(saved);
    }

    /**
     * Opens a document to be written from its start, with nothing of what it held before left in it.
     * Plain "w" has kept everything beyond the new end since Android 10: a shorter file saved over a longer one
     * would end in the old one's tail, which breaks a PDF and brings back what a redaction took out.
     */
    private static OutputStream openEmptied(ContentResolver resolver, Uri document) throws FileNotFoundException {
        OutputStream out;
        try {
            out = resolver.openOutputStream(document, "wt");
        } catch (FileNotFoundException | IllegalArgumentException | UnsupportedOperationException e) {
            // A provider that does not know "wt" gets the one mode every provider that can write knows.
            out = resolver.openOutputStream(document, "w");
        }
        if (out == null) {
            throw new FileNotFoundException("The provider gave no place to write to");
        }
        return out;
    }

    /**
     * Ends the document where the writing ended. This is what empties the tail of an older, longer document
     * when its provider knew only "w". Where the place written to is not a file that can be cut, such as a
     * pipe to a provider that takes the stream as the whole document, there is no tail to cut.
     */
    private static void cutAtEnd(OutputStream out) throws IOException {
        out.flush();
        if (!(out instanceof FileOutputStream)) {
            return;
        }
        FileChannel channel = ((FileOutputStream) out).getChannel();
        try {
            channel.truncate(channel.position());
        } catch (IOException | RuntimeException notAFile) {
            // Nothing to cut: see above.
        }
    }

    /** The size a provider reports for a document, or null when it does not say. */
    private static Long querySize(ContentResolver resolver, Uri document) {
        String[] columns = { OpenableColumns.SIZE };
        try (Cursor cursor = resolver.query(document, columns, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                return cursor.getLong(0);
            }
        } catch (RuntimeException e) {
            // A provider may refuse the question and still take the file.
            Logger.error(TempFiles.LOG_TAG, "Could not ask a provider for the size of a document", e);
        }
        return null;
    }

    /** True when the document can be read and holds no bytes. One that cannot be read counts as holding something. */
    private static boolean readsAsEmpty(ContentResolver resolver, Uri document) {
        try (InputStream in = resolver.openInputStream(document)) {
            return in != null && in.read() == -1;
        } catch (IOException | RuntimeException e) {
            Logger.error(TempFiles.LOG_TAG, "Could not look into the document to save to", e);
            return false;
        }
    }

    /** True when nothing is left of a document that was created but could not be filled. */
    private static boolean removeDocument(ContentResolver resolver, Uri document) {
        try {
            return DocumentsContract.deleteDocument(resolver, document);
        } catch (FileNotFoundException | RuntimeException e) {
            Logger.error(TempFiles.LOG_TAG, "Could not remove a half-written document", e);
            return false;
        }
    }

    /** True when an app other than Redline can take the file. */
    private boolean hasReceiver(Intent send) {
        String self = getContext().getPackageName();
        PackageManager packages = getContext().getPackageManager();
        for (ResolveInfo candidate : packages.queryIntentActivities(send, PackageManager.MATCH_DEFAULT_ONLY)) {
            if (!self.equals(candidate.activityInfo.packageName)) {
                return true;
            }
        }
        return false;
    }

    /** The one file of an export, or null when the id does not name an export in the cache. */
    private File outgoing(String id) {
        if (!FileRules.isId(id)) {
            return null;
        }
        File[] files = new File(TempFiles.outgoing(getContext()), id).listFiles();
        return files != null && files.length == 1 ? files[0] : null;
    }

    private File outgoingOrReject(PluginCall call) {
        File file = outgoing(call.getString("id"));
        if (file == null) {
            call.reject(NO_SUCH_FILE);
        }
        return file;
    }

    private String typeOf(File file) {
        return types.getOrDefault(file.getParentFile().getName(), UNKNOWN_TYPE);
    }

    /** A message for the user: what went wrong, with the system's own reason in brackets when it gave one. */
    private static String sentence(String what, Exception cause) {
        String reason = cause.getLocalizedMessage();
        return reason == null || reason.isEmpty() ? what + "." : what + " (" + reason + ").";
    }
}
