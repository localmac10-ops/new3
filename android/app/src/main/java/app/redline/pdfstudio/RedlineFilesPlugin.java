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
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import android.print.PrintJob;
import android.print.PrintManager;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.app.ActivityCompat;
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
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.channels.FileChannel;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Moves files between the page and the rest of the device, which a WebView cannot do on its own:
 * out through the system "save as" picker, the share sheet or the print dialog, and in from "Open with" and "Share".
 * It also answers the few questions about the device that the page has no way to ask, and lists the PDFs
 * on the phone once the user has allowed that.
 * Nothing here sends a byte anywhere but to the place the user picks, and nothing on the phone's shared
 * storage is ever written, moved or deleted: the files there are only listed and read.
 */
@CapacitorPlugin(
    name = "RedlineFiles",
    // Android 8 to 10 only. From Android 11 on the user allows "All files access" on a settings screen instead.
    permissions = { @Permission(alias = RedlineFilesPlugin.STORAGE, strings = { Manifest.permission.READ_EXTERNAL_STORAGE }) }
)
public class RedlineFilesPlugin extends Plugin {

    static final String STORAGE = "storage";

    private static final String EVENT_INCOMING = "redlineIncoming";
    private static final String UNKNOWN_TYPE = "application/octet-stream";
    private static final String NO_SUCH_FILE = "There is no file in progress with this id.";
    private static final String NO_ACCESS = "Redline has not been allowed to see the files on this phone.";

    // A person needs longer than this to answer a question. A prompt or screen that closes sooner was never before them.
    private static final long NOBODY_ANSWERS_WITHIN_MS = 500;
    // How long a settings screen may take to cover the app. After that, an app still in front was never covered.
    private static final long SCREEN_OPENS_WITHIN_MS = 2_000;

    // The page stops waiting for openPdf after two minutes (SLOW_ANSWER_MS in native.ts). The answer has to be
    // there before that, or a file would open on a page that has just said it could not be opened.
    private static final long OPEN_ANSWERS_WITHIN_MS = 100_000;
    private static final String TOO_LARGE = "This file is larger than 2 GB, which is more than Redline can open.";

    /** Searching the phone takes seconds. A thread of its own keeps every other call to the plugin moving meanwhile. */
    private static final ExecutorService SEARCHER = Executors.newSingleThreadExecutor();

    // The ids of the PDFs listed since the app started. The page opens a file by one of these and by nothing else.
    private static final PhonePdfs.Ids LISTED = new PhonePdfs.Ids();

    // The calls that wait for the search that is running now. Null while none runs. Guarded by SEARCHER.
    private static List<PluginCall> searchers;

    // Only the pickers need the type, and only while the page that began the file is alive, so memory is enough.
    private final Map<String, String> types = new ConcurrentHashMap<>();

    // The calls that wait for the user to come back from the question about access to the files.
    private final List<PluginCall> askers = new ArrayList<>();
    private final Handler mainThread = new Handler(Looper.getMainLooper());
    // When the question last went out, and when the app last left the front, on the clock that counts from boot.
    private volatile long askedAt;
    private volatile long pausedAt;
    // Main thread only.
    private boolean inFront;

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

    /**
     * The user is looking at the app again. If it was covered since the question about access went out, they
     * are back from it, by whatever way: Back, Home and the launcher, the list of recent apps. Android reports
     * a closed screen before this runs, so whoever still waits here was not answered by that report and never
     * will be.
     */
    @Override
    protected void handleOnResume() {
        inFront = true;
        if (pausedAt < askedAt || !isAsking()) {
            return;
        }
        if (askedJustNow()) {
            // Too soon to be the user coming back: the app only blinked while the question was on its way out.
            answerIfStillInFront(askedAt);
        } else {
            answerAskers();
        }
    }

    @Override
    protected void handleOnPause() {
        inFront = false;
        pausedAt = SystemClock.elapsedRealtime();
    }

    @Override
    protected void handleOnDestroy() {
        IncomingFiles.removeListener(announceIncoming);
        mainThread.removeCallbacksAndMessages(null);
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

    /**
     * Opens Android's print dialog for an export. Answers as soon as the dialog is on its way: what the user
     * does there, and whether paper comes out, is between them and the printer. The export is deleted when
     * the dialog is done with it; one that is left behind goes the way of every old export.
     */
    @PluginMethod
    public void print(PluginCall call) {
        File file = outgoingOrReject(call);
        if (file == null) {
            return;
        }
        try {
            // The print dialog lays out PDFs and nothing else. Anything else would come out as an error page or not at all.
            if (!PrintRules.isPdf(typeOf(file), TempFiles.head(file, PrintRules.HEADER_BYTES))) {
                call.reject(PrintRules.NOT_A_PDF);
                return;
            }
        } catch (IOException e) {
            call.reject(sentence("The file could not be read for printing", e), e);
            return;
        }
        int pages = PrintRules.knownPages(call.getInt("pages"));
        File root = TempFiles.outgoing(getContext());
        Runnable whenOver = () -> {
            File folder = PrintRules.folderToDelete(root, file);
            if (folder == null) {
                return;
            }
            types.remove(folder.getName());
            if (!TempFiles.delete(folder)) {
                Logger.error(TempFiles.LOG_TAG, "Could not delete an export after printing it", null);
            }
        };
        // Android opens the print dialog for an activity only, and only from the thread that draws it.
        bridge.executeOnMainThread(() -> {
            try {
                Activity activity = getActivity();
                PrintManager printing = activity == null ? null : (PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                // No job means no dialog: the phone was built without printing, or its print service is switched off.
                PrintJob job = printing == null
                    ? null
                    : printing.print(PrintRules.jobName(file.getName()), new PdfPrintAdapter(file, pages, whenOver), null);
                if (job == null) {
                    call.reject(PrintRules.NO_PRINTING);
                } else {
                    call.resolve(new JSObject().put("opened", true));
                }
            } catch (RuntimeException e) {
                call.reject(sentence("The print dialog could not be opened", e) + " Share the file to a printer app instead.", e);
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

    /** Only looks, like {@link #cameraAllowed}. */
    @PluginMethod
    public void filesAccess(PluginCall call) {
        call.resolve(new JSObject().put("granted", hasFilesAccess()));
    }

    /**
     * Asks the user for access to the files on the phone and answers when they are back, with what holds then.
     * From Android 11 on that is a settings screen with one switch, before it a prompt.
     */
    @PluginMethod
    public void askFilesAccess(PluginCall call) {
        if (hasFilesAccess()) {
            call.resolve(new JSObject().put("granted", true));
            return;
        }
        synchronized (askers) {
            boolean alreadyAsking = !askers.isEmpty();
            askers.add(call);
            if (alreadyAsking) {
                // A second tap while the question is on its way. One screen answers both.
                return;
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            openAccessSettings(call);
            return;
        }
        try {
            askedAt = SystemClock.elapsedRealtime();
            requestPermissionForAlias(STORAGE, call, "onStoragePrompt");
        } catch (RuntimeException e) {
            rejectAskers(sentence("The question about access to your files could not be shown", e), e);
        }
    }

    /**
     * Runs on the main thread when the prompt of Android 8 to 10 closes.
     *
     * @param call null when Android rebuilt the activity behind the prompt. No page waits for an answer then,
     *     and the page that starts in its place finds out with {@link #filesAccess}.
     */
    @PermissionCallback
    private void onStoragePrompt(PluginCall call) {
        boolean mayAskAgain = ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), Manifest.permission.READ_EXTERNAL_STORAGE);
        if (hasFilesAccess() || !askedJustNow() || mayAskAgain || call == null || !isAsking()) {
            answerAskers();
            return;
        }
        // The user said "don't ask again" at some time, so Android answered for them without showing anything.
        // The switch on the app's settings screen is the one place left where they can change their mind.
        openAccessSettings(call);
    }

    /**
     * Runs on the main thread when Android reports the settings screen as closed. The screen itself reports
     * nothing, so the state is read.
     *
     * @param call null, or a call no page is waiting for, when Android rebuilt the activity behind the screen
     */
    @ActivityCallback
    private void onAccessSettingsClosed(PluginCall call, ActivityResult result) {
        if (hasFilesAccess() || !askedJustNow()) {
            answerAskers();
            return;
        }
        // A phone that opens its settings apart from the app, as some do on large screens, reports the screen
        // as closed the moment it opens. The user is only now looking at it, so the answer waits until the app
        // is in front again: see handleOnResume.
        answerIfStillInFront(askedAt);
    }

    /**
     * Looks again once any screen that was going to open has had the time to. An app that is in front then has
     * its user before it: the screen never came, or they were quicker with it than seemed possible. Either
     * way nobody is away who could still come back, so this is the moment to answer.
     */
    private void answerIfStillInFront(long asked) {
        mainThread.postDelayed(
            () -> {
                // A question asked since then has its own look coming.
                if (inFront && askedAt == asked) {
                    answerAskers();
                }
            },
            SCREEN_OPENS_WITHIN_MS
        );
    }

    /**
     * Lists the PDFs on the phone's shared storage, newest first. The search is done afresh, so the list is
     * what is on the disk now and not what an index remembers. The page asks every time the user comes back
     * to it, so calls that arrive while a search is running wait for that search instead of starting another.
     */
    @PluginMethod
    public void listPdfs(PluginCall call) {
        if (!hasFilesAccess()) {
            call.reject(NO_ACCESS);
            return;
        }
        synchronized (SEARCHER) {
            if (searchers != null) {
                searchers.add(call);
                return;
            }
            searchers = new ArrayList<>();
            searchers.add(call);
        }
        ContentResolver resolver = getContext().getApplicationContext().getContentResolver();
        try {
            SEARCHER.execute(() -> search(resolver));
        } catch (RuntimeException e) {
            answerSearchers(null, sentence("The files on this phone could not be listed", e), e);
        }
    }

    /** Runs on the search thread. Every outcome, whatever it is, goes to all the calls that wait for it. */
    private static void search(ContentResolver resolver) {
        JSObject result = null;
        String failure = null;
        Exception cause = null;
        try {
            // The search reads many thousands of folder entries. It gives way to whatever the user is doing meanwhile.
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
            String state = Environment.getExternalStorageState();
            if (Environment.MEDIA_MOUNTED.equals(state) || Environment.MEDIA_MOUNTED_READ_ONLY.equals(state)) {
                PhonePdfs.Listing listing = PhonePdfs.list(sharedStorage(), pdfsByType(resolver), PhonePdfs.USUAL, LISTED);
                JSArray files = new JSArray();
                for (PhonePdfs.Found pdf : listing.files) {
                    JSObject file = new JSObject();
                    file.put("id", pdf.id);
                    file.put("name", pdf.name);
                    file.put("folder", pdf.folder);
                    file.put("size", pdf.size);
                    file.put("modified", pdf.modified);
                    files.put(file);
                }
                result = new JSObject().put("files", files).put("more", listing.more);
            } else {
                failure = "The phone's storage is not available right now.";
            }
        } catch (IOException | RuntimeException e) {
            failure = sentence("The files on this phone could not be listed", e);
            cause = e;
        }
        answerSearchers(result, failure, cause);
    }

    /** Answers the calls that waited for a search, and lets the next call start a new one. */
    private static void answerSearchers(JSObject result, String failure, Exception cause) {
        List<PluginCall> waiting;
        synchronized (SEARCHER) {
            waiting = searchers;
            searchers = null;
        }
        if (waiting == null) {
            return;
        }
        for (PluginCall call : waiting) {
            if (result != null) {
                call.resolve(result);
            } else {
                call.reject(failure, cause);
            }
        }
    }

    /**
     * Hands a listed PDF to the page, by the way every file from outside comes in: as a copy in the cache
     * that the page is told about. The file on the phone is read and otherwise left alone.
     */
    @PluginMethod
    public void openPdf(PluginCall call) {
        PhonePdfs.Ticket ticket = LISTED.ticketOf(call.getString("id"));
        if (ticket == null) {
            call.reject("This PDF is not in the list. Refresh the list and pick it again.");
            return;
        }
        if (!hasFilesAccess()) {
            call.reject(NO_ACCESS);
            return;
        }
        Context app = getContext().getApplicationContext();
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(OPEN_ANSWERS_WITHIN_MS);
        // The same thread that copies what other apps send, so files reach the page in the order they were asked for.
        TempFiles.WORKER.execute(() -> {
            try {
                // The id may be from a list made a while ago. The file may have been deleted or swapped since.
                if (!PhonePdfs.isStillListed(sharedStorage(), ticket)) {
                    call.reject("This file is no longer on the phone. Refresh the list to see what is there now.");
                    return;
                }
                long size = ticket.file.length();
                if (size > FileRules.MAX_INCOMING_BYTES) {
                    call.reject(TOO_LARGE);
                    return;
                }
                // The file is opened from a copy in the app's cache, which needs as much room again.
                if (size > app.getCacheDir().getUsableSpace()) {
                    call.reject("There is not enough free space on this phone to open this file. Free up some space and try again.");
                    return;
                }
                IncomingFiles.takeIn(app, ticket.file, deadline);
                call.resolve(new JSObject());
            } catch (FileRules.TooLarge e) {
                call.reject(TOO_LARGE, e);
            } catch (FileRules.TookTooLong e) {
                call.reject("This file took too long to copy, so it was not opened. Try again.", e);
            } catch (IOException | RuntimeException e) {
                call.reject(sentence("The file could not be read", e), e);
            }
        });
    }

    /** True when the question went out so short a time ago that no person can have answered it yet. */
    private boolean askedJustNow() {
        return SystemClock.elapsedRealtime() - askedAt < NOBODY_ANSWERS_WITHIN_MS;
    }

    /** True when Redline may read the files on the phone's shared storage right now. */
    private boolean hasFilesAccess() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager();
        }
        int state = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.READ_EXTERNAL_STORAGE);
        return state == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * Opens the settings screen where the user can allow access to the files: the one for this app and this
     * access where the phone has it, then the list of all apps with that access, then the app's own page.
     * Rejects everyone waiting when the phone opens none of them.
     */
    private void openAccessSettings(PluginCall call) {
        Uri self = Uri.fromParts("package", getContext().getPackageName(), null);
        List<Intent> screens = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            screens.add(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, self));
            screens.add(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
        }
        screens.add(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, self));

        RuntimeException refusal = null;
        for (Intent screen : screens) {
            try {
                askedAt = SystemClock.elapsedRealtime();
                startActivityForResult(call, screen, "onAccessSettingsClosed");
                return;
            } catch (RuntimeException e) {
                // Mostly "no such screen", sometimes a refusal to let this app open it. Either way the next one is tried.
                refusal = e;
            }
        }
        rejectAskers("This phone has no settings screen where access to your files can be allowed.", refusal);
    }

    /** True while a call waits for the user to come back from the question about access. */
    private boolean isAsking() {
        synchronized (askers) {
            return !askers.isEmpty();
        }
    }

    /**
     * Answers every call that waited for the user to come back, with what holds now. Does nothing when nobody
     * waits: they were answered already, or their page went with an activity that Android rebuilt meanwhile.
     */
    private void answerAskers() {
        List<PluginCall> waiting = takeAskers();
        if (waiting.isEmpty()) {
            return;
        }
        JSObject answer = new JSObject().put("granted", hasFilesAccess());
        for (PluginCall asker : waiting) {
            asker.resolve(answer);
        }
    }

    private void rejectAskers(String message, Exception cause) {
        for (PluginCall asker : takeAskers()) {
            asker.reject(message, cause);
        }
    }

    private List<PluginCall> takeAskers() {
        List<PluginCall> waiting;
        synchronized (askers) {
            waiting = new ArrayList<>(askers);
            askers.clear();
        }
        for (PluginCall asker : waiting) {
            // Capacitor holds on to a call it started a screen for until it is told to let go.
            bridge.releaseCall(asker);
        }
        return waiting;
    }

    /** The top of the storage the user sees in a file manager. */
    private static File sharedStorage() {
        return Environment.getExternalStorageDirectory();
    }

    /**
     * The files Android's media index holds as PDFs. Their names are not looked at here, which brings in the
     * rare PDF that was saved without its ending. The index can be out of date, so this is a list of places
     * to look and no more: {@link PhonePdfs#list} checks each one against the disk.
     */
    private static List<File> pdfsByType(ContentResolver resolver) {
        List<File> pdfs = new ArrayList<>();
        String[] columns = { MediaStore.Files.FileColumns.DATA };
        String where = MediaStore.Files.FileColumns.MIME_TYPE + "=?";
        String[] type = { FileRules.PDF };
        try (Cursor cursor = resolver.query(MediaStore.Files.getContentUri("external"), columns, where, type, null)) {
            while (cursor != null && cursor.moveToNext()) {
                if (!cursor.isNull(0)) {
                    pdfs.add(new File(cursor.getString(0)));
                }
            }
        } catch (RuntimeException e) {
            // The walk through the folders finds every PDF that is named as one, with or without the index.
            Logger.error(TempFiles.LOG_TAG, "Could not ask the media index for PDFs", e);
        }
        return pdfs;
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
    static String sentence(String what, Exception cause) {
        String reason = cause.getLocalizedMessage();
        return reason == null || reason.isEmpty() ? what + "." : what + " (" + reason + ").";
    }
}
