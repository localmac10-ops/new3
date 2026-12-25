package app.redline.pdfstudio;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;

/**
 * The decisions about file names, types and paths that the native side makes for files it does not control.
 * Nothing here touches Android, so the rules can be tested on a plain JVM.
 */
final class FileRules {

    static final String PDF = "application/pdf";
    static final String ANY_IMAGE = "image/*";

    /** Longest file name in UTF-8 bytes. Most file systems stop at 255, and the system file picker may add a suffix. */
    static final int MAX_NAME_BYTES = 200;

    /** How many leading bytes {@link #imageTypeOf} looks at. */
    static final int SIGNATURE_BYTES = 12;

    /** How long an export stays in the cache, so that an app it was shared with can read it at its own pace. */
    static final long EXPORT_KEPT_MS = 60 * 60 * 1000;

    /**
     * The largest file that is copied into the cache for the page. The page holds a document in memory as a
     * whole, which a phone does not let it do with more than this. It also puts an end to a source that never ends.
     */
    static final long MAX_INCOMING_BYTES = 2L * 1024 * 1024 * 1024;

    /** The two routes by which Capacitor serves files that are not part of the app to the page. */
    static final String FILE_ROUTE = "/_capacitor_file_";
    static final String CONTENT_ROUTE = "/_capacitor_content_";

    /** A file that holds more bytes than the copy was allowed to take. */
    static final class TooLarge extends IOException {

        TooLarge() {
            super("The file is larger than the limit");
        }
    }

    /** A copy that was not finished by the time it had to be. */
    static final class TookTooLong extends IOException {

        TookTooLong() {
            super("The copy took too long");
        }
    }

    // An extension longer than this is more likely a sentence with a dot in it than a file type.
    private static final int MAX_EXTENSION_CHARS = 10;

    private static final Pattern ID = Pattern.compile("[0-9a-f]{32}");
    private static final Pattern MIME = Pattern.compile("[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*");

    private static final Map<String, String> MIME_BY_EXTENSION = new HashMap<>();
    private static final Map<String, String> EXTENSION_BY_MIME = new HashMap<>();

    static {
        // The first extension listed for a type is the one Redline writes itself.
        String[][] types = {
            { "pdf", PDF },
            { "jpg", "image/jpeg" },
            { "jpeg", "image/jpeg" },
            { "png", "image/png" },
            { "webp", "image/webp" },
            { "gif", "image/gif" },
            { "bmp", "image/bmp" },
            { "heic", "image/heic" },
            { "heif", "image/heif" },
            { "avif", "image/avif" }
        };
        for (String[] type : types) {
            MIME_BY_EXTENSION.put(type[0], type[1]);
            EXTENSION_BY_MIME.putIfAbsent(type[1], type[0]);
        }
    }

    private FileRules() {}

    /** Outgoing files are addressed by ids that the plugin made itself, so anything else is refused before it reaches a path. */
    static boolean isId(String id) {
        return id != null && ID.matcher(id).matches();
    }

    /**
     * Turns a name from the web page or from another app into one path segment that is safe to create:
     * no separators, no control characters, no leading dots, and short enough for any file system.
     * The extension survives shortening. Returns the fallback when nothing usable is left.
     */
    static String safeName(String raw, String fallback) {
        if (raw == null) {
            return fallback;
        }
        StringBuilder cleaned = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); ) {
            int codePoint = raw.codePointAt(i);
            i += Character.charCount(codePoint);
            if (isUnprintable(codePoint)) {
                continue;
            }
            cleaned.appendCodePoint(isReserved(codePoint) ? '_' : codePoint);
        }

        String name = trim(cleaned.toString(), true);
        if (name.isEmpty()) {
            return fallback;
        }
        return shorten(name);
    }

    /** The name used when a file arrives or leaves without a usable one. */
    static String defaultName(String mime) {
        String stem = PDF.equals(mime) ? "document" : mime != null && mime.startsWith("image/") ? "image" : "file";
        String extension = EXTENSION_BY_MIME.get(mime);
        return extension == null ? stem : stem + "." + extension;
    }

    /** Lower case and without parameters such as a charset. Null unless the text names one exact type. */
    static String normalizeMime(String raw) {
        String mime = withoutParameters(raw);
        return mime != null && MIME.matcher(mime).matches() ? mime : null;
    }

    /**
     * Decides whether Redline opens a file another app handed over, and as what type.
     *
     * @param name the display name of the file, used when the declared types say nothing useful
     * @param declared the types other parties claim for the file, most trusted first
     * @return {@code application/pdf}, an image type, or null when Redline cannot open the file
     */
    static String acceptedMime(String name, String... declared) {
        boolean someImage = false;
        for (String raw : declared) {
            String loose = withoutParameters(raw);
            if (ANY_IMAGE.equals(loose)) {
                someImage = true;
                continue;
            }
            String mime = normalizeMime(raw);
            if (mime == null || isGeneric(mime)) {
                // Missing, a wildcard such as */*, or "some bytes": the next source may know more.
                continue;
            }
            // An exact type settles it, so a .pdf name cannot smuggle in something else.
            return mime.equals(PDF) || mime.startsWith("image/") ? mime : null;
        }

        String byName = mimeFromName(name);
        if (!someImage) {
            return byName;
        }
        return byName != null && byName.startsWith("image/") ? byName : ANY_IMAGE;
    }

    /**
     * Names the image format from the first bytes of a file, for the formats that carry a fixed signature there.
     * Null when the bytes are none of them.
     */
    static String imageTypeOf(byte[] head) {
        if (startsWith(head, 0, 0xFF, 0xD8, 0xFF)) {
            return "image/jpeg";
        }
        if (startsWith(head, 0, 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A)) {
            return "image/png";
        }
        if (startsWith(head, 0, 'R', 'I', 'F', 'F') && startsWith(head, 8, 'W', 'E', 'B', 'P')) {
            return "image/webp";
        }
        if (startsWith(head, 0, 'G', 'I', 'F', '8')) {
            return "image/gif";
        }
        return null;
    }

    /**
     * True when the candidate, after links and {@code ..} are resolved, lies strictly inside the directory.
     * Comparing whole path segments keeps a sibling such as {@code incoming-evil} out.
     */
    static boolean isInside(File directory, File candidate) throws IOException {
        String root = directory.getCanonicalPath();
        String path = candidate.getCanonicalPath();
        String prefix = root.endsWith(File.separator) ? root : root + File.separator;
        return path.length() > prefix.length() && path.startsWith(prefix);
    }

    /**
     * True when the page asks, by the path of a URL, for a file that is not part of the app itself. Capacitor
     * would serve any file on the phone's storage this way, and any content another app offers.
     *
     * @param urlPath the path of the URL, decoded
     */
    static boolean isFileRequest(String urlPath) {
        return urlPath != null && (urlPath.startsWith(FILE_ROUTE) || urlPath.startsWith(CONTENT_ROUTE));
    }

    /**
     * True when such a request is for one of the copies that were made for the page: a file in the incoming
     * folder of the cache. Nothing else is the page's to read, whatever the app itself has been allowed to.
     *
     * @param urlPath the path of the URL, decoded, as {@link #isFileRequest} takes it
     */
    static boolean isForIncomingCopy(File incoming, String urlPath) {
        if (urlPath == null || !urlPath.startsWith(FILE_ROUTE)) {
            return false;
        }
        String path = urlPath.substring(FILE_ROUTE.length());
        // A path with a NUL in it is cut short by some layers and not by others, so it names two files at once.
        if (path.isEmpty() || path.indexOf('\0') >= 0) {
            return false;
        }
        try {
            return isInside(incoming, new File(path));
        } catch (IOException e) {
            return false;
        }
    }

    /**
     * Copies a file a piece at a time, and stops when it turns out larger than allowed or takes too long, so
     * that neither a huge file nor one without an end can fill the phone or keep the copying thread for good.
     *
     * @param limit the most bytes the source may hold
     * @param deadline the moment on {@link System#nanoTime} by which the copy must be done
     * @return how many bytes were copied
     * @throws TooLarge when the source holds more than the limit
     * @throws TookTooLong when the deadline passed before the end of the source
     */
    static long copyBounded(InputStream in, OutputStream out, long limit, long deadline) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        long copied = 0;
        int read;
        while ((read = in.read(buffer)) != -1) {
            copied += read;
            if (copied > limit) {
                throw new TooLarge();
            }
            if (System.nanoTime() - deadline > 0) {
                throw new TookTooLong();
            }
            out.write(buffer, 0, read);
        }
        return copied;
    }

    /**
     * True when an export was last touched more than {@link #EXPORT_KEPT_MS} ago, so no app can still be waiting
     * to read it. One stamped in the future is kept until the clock has passed it by that much.
     *
     * @param lastModified as {@link File#lastModified} gives it: 0 for a file that is not there, which is stale
     */
    static boolean isStaleExport(long lastModified, long now) {
        return now - lastModified > EXPORT_KEPT_MS;
    }

    /**
     * True when the document the "save as" picker handed over held nothing before the save began. Only such a
     * document was made for this save, and only such a document may be removed again when the save fails.
     *
     * @param reportedSize the size its provider reports; null or negative when the provider reports none
     * @param readsAsEmpty whether reading the document gives no bytes at all. Asked only when no size is
     *     reported, because the answer can mean fetching the document from far away.
     */
    static boolean wasNewDocument(Long reportedSize, BooleanSupplier readsAsEmpty) {
        if (reportedSize != null && reportedSize >= 0) {
            return reportedSize == 0;
        }
        return readsAsEmpty.getAsBoolean();
    }

    private static boolean startsWith(byte[] bytes, int offset, int... signature) {
        if (bytes.length < offset + signature.length) {
            return false;
        }
        for (int i = 0; i < signature.length; i++) {
            if ((bytes[offset + i] & 0xFF) != signature[i]) {
                return false;
            }
        }
        return true;
    }

    private static String withoutParameters(String raw) {
        if (raw == null) {
            return null;
        }
        int parameters = raw.indexOf(';');
        return (parameters < 0 ? raw : raw.substring(0, parameters)).trim().toLowerCase(Locale.ROOT);
    }

    private static String mimeFromName(String name) {
        if (name == null) {
            return null;
        }
        int dot = name.lastIndexOf('.');
        if (dot < 0) {
            return null;
        }
        return MIME_BY_EXTENSION.get(name.substring(dot + 1).toLowerCase(Locale.ROOT));
    }

    /** The types providers use when they do not know what a file is. */
    private static boolean isGeneric(String mime) {
        return mime.equals("application/octet-stream") || mime.equals("binary/octet-stream");
    }

    /**
     * Control characters, line separators, broken surrogates, and the direction marks that can make
     * {@code fdp.exe} read as {@code exe.pdf}. Joiners stay, because Indic and Persian names need them.
     */
    private static boolean isUnprintable(int codePoint) {
        if (Character.isISOControl(codePoint)) {
            return true;
        }
        int type = Character.getType(codePoint);
        if (type == Character.SURROGATE || type == Character.LINE_SEPARATOR || type == Character.PARAGRAPH_SEPARATOR) {
            return true;
        }
        return (
            codePoint == 0x061C ||
            codePoint == 0x200E ||
            codePoint == 0x200F ||
            (codePoint >= 0x202A && codePoint <= 0x202E) ||
            (codePoint >= 0x2066 && codePoint <= 0x2069)
        );
    }

    /** Path separators, and the characters that FAT and many document providers refuse in names. */
    private static boolean isReserved(int codePoint) {
        return codePoint < 0x80 && "/\\:*?\"<>|".indexOf(codePoint) >= 0;
    }

    /** Removes surrounding white space and trailing dots, and leading dots as well when asked to. */
    private static String trim(String name, boolean leadingDots) {
        int start = 0;
        int end = name.length();
        while (start < end && (Character.isWhitespace(name.charAt(start)) || (leadingDots && name.charAt(start) == '.'))) {
            start++;
        }
        while (end > start && (Character.isWhitespace(name.charAt(end - 1)) || name.charAt(end - 1) == '.')) {
            end--;
        }
        return name.substring(start, end);
    }

    private static String shorten(String name) {
        if (utf8Length(name) <= MAX_NAME_BYTES) {
            return name;
        }
        int dot = name.lastIndexOf('.');
        boolean hasExtension = dot > 0 && name.length() - dot - 1 <= MAX_EXTENSION_CHARS;
        String extension = hasExtension ? name.substring(dot) : "";
        String stem = hasExtension ? name.substring(0, dot) : name;

        int budget = MAX_NAME_BYTES - utf8Length(extension);
        StringBuilder kept = new StringBuilder();
        int used = 0;
        for (int i = 0; i < stem.length(); ) {
            int codePoint = stem.codePointAt(i);
            int size = utf8Length(new String(Character.toChars(codePoint)));
            if (used + size > budget) {
                break;
            }
            kept.appendCodePoint(codePoint);
            used += size;
            i += Character.charCount(codePoint);
        }
        // Cutting can leave white space or a dot at the end of the stem.
        return trim(kept.toString(), false) + extension;
    }

    private static int utf8Length(String text) {
        return text.getBytes(StandardCharsets.UTF_8).length;
    }
}
