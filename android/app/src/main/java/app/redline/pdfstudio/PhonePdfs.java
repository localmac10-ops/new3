package app.redline.pdfstudio;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.DirectoryIteratorException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Finds the PDFs on the phone's shared storage, for the list on the start screen.
 *
 * The folders are walked one by one instead of asking Android's media index: the index learns of a file
 * only when something scans it, and keeps files that are long gone, so a list made from it shows PDFs that
 * cannot be opened and misses ones that can. What is on the disk is always right. The walk is kept within
 * bounds, and it only looks: nothing here writes, moves or deletes.
 *
 * Nothing here touches Android, so the rules and the walk can be tested on a plain JVM.
 */
final class PhonePdfs {

    /** Where the search stops, so that a phone with a great many files cannot keep it busy for minutes. */
    static final class Limits {

        /** How many folders deep a PDF may lie below the top of the storage. */
        final int depth;
        /** How many folders are opened at most. */
        final int folders;
        /** How many files and folders are looked at in all. */
        final int entries;
        /** How many PDFs the list holds at most. */
        final int listed;

        Limits(int depth, int folders, int entries, int listed) {
            this.depth = depth;
            this.folders = folders;
            this.entries = entries;
            this.listed = listed;
        }
    }

    /** A phone full of photos has some tens of thousands of files. These bounds leave it room several times over. */
    static final Limits USUAL = new Limits(16, 20_000, 400_000, 500);

    /** One PDF of the list. */
    static final class Found {

        /** What the page hands back to have this file opened: a ticket of {@link Ids}, never a path. */
        final String id;
        final File file;
        /** The name with its extension, as the phone shows it. */
        final String name;
        /** Where the file lies below the top of the storage, for showing: {@code Documents/Bank}, or nothing for the top itself. */
        final String folder;
        final long size;
        /** Milliseconds since 1970. */
        final long modified;
        /** True when the file is a PDF by what the media index says of it and not by its name. */
        final boolean byType;

        Found(String id, File file, String folder, long size, long modified, boolean byType) {
            this.id = id;
            this.file = file;
            this.name = file.getName();
            this.folder = folder;
            this.size = size;
            this.modified = modified;
            this.byType = byType;
        }
    }

    /** What one search found: the newest PDFs. */
    static final class Listing {

        final List<Found> files;
        /** True when the phone holds more PDFs than are listed, or the search stopped at one of its bounds. */
        final boolean more;

        Listing(List<Found> files, boolean more) {
            this.files = Collections.unmodifiableList(files);
            this.more = more;
        }
    }

    /** What an id stands for: one file that a search listed. */
    static final class Ticket {

        final String id;
        final File file;
        /** True when the file was listed as a PDF for its type, so its name need not end in {@code .pdf}. */
        final boolean byType;

        Ticket(String id, File file, boolean byType) {
            this.id = id;
            this.file = file;
            this.byType = byType;
        }
    }

    /**
     * The ids handed to the page, for as long as the app runs. The page lists the PDFs again each time the
     * user comes back to it, and may be tapped on a row of the list before while the new one is still being
     * made, so an id has to go on working from one listing to the next, and a file keeps the id it was first
     * given. An id is a random token made here. The page cannot name a path: whatever it sends that was not
     * handed out by a listing stands for nothing.
     *
     * Only so many files are remembered. Past that number the ones that have gone longest without being
     * listed are forgotten, so that a phone whose PDFs come and go all day cannot fill the memory. Their ids
     * then stand for nothing, like any id that was never handed out.
     */
    static final class Ids {

        /** Eight full lists. A file is forgotten only after that many others were listed since it last was. */
        static final int USUALLY_KEPT = 8 * USUAL.listed;

        private final int kept;
        // In the order of last listing, longest ago first.
        private final LinkedHashMap<String, Ticket> byPath = new LinkedHashMap<>(16, 0.75f, true);
        private final Map<String, Ticket> byId = new HashMap<>();

        Ids() {
            this(USUALLY_KEPT);
        }

        /** @param kept how many files have an id at most. Not fewer than a list holds, or a list would lose ids as it is made. */
        Ids(int kept) {
            this.kept = kept;
        }

        /** The id of a file that a search is about to list: the one it has, or a new one nobody could have guessed. */
        synchronized String idOf(File file, boolean byType) {
            // Looking it up also marks it as listed just now.
            Ticket ticket = byPath.get(file.getPath());
            if (ticket == null) {
                ticket = new Ticket(UUID.randomUUID().toString().replace("-", ""), file, byType);
            } else if (byType && !ticket.byType) {
                ticket = new Ticket(ticket.id, ticket.file, true);
            } else {
                return ticket.id;
            }
            byPath.put(file.getPath(), ticket);
            byId.put(ticket.id, ticket);
            Iterator<Ticket> oldest = byPath.values().iterator();
            while (byPath.size() > kept && oldest.hasNext()) {
                byId.remove(oldest.next().id);
                oldest.remove();
            }
            return ticket.id;
        }

        /** What an id stands for, or null when no listing handed it out or its file was forgotten since. */
        synchronized Ticket ticketOf(String id) {
            return FileRules.isId(id) ? byId.get(id) : null;
        }

        /** How many files have an id. */
        synchronized int issued() {
            return byId.size();
        }
    }

    private static final String PDF_ENDING = ".pdf";

    // Other apps' private folders. Android refuses them to everyone since version 11, all files access or not.
    private static final String APP_FOLDERS = "android";
    private static final Set<String> PRIVATE_APP_FOLDERS = new HashSet<>();

    static {
        PRIVATE_APP_FOLDERS.add("data");
        PRIVATE_APP_FOLDERS.add("obb");
    }

    /** Newest first. Files changed in the same instant keep a fixed order, so the list does not shuffle between two looks. */
    private static final Comparator<Found> NEWEST_FIRST = (a, b) -> {
        int order = Long.compare(b.modified, a.modified);
        if (order == 0) {
            order = a.name.compareToIgnoreCase(b.name);
        }
        return order != 0 ? order : a.file.getPath().compareTo(b.file.getPath());
    };

    private PhonePdfs() {}

    /** True for a name that ends in {@code .pdf}, in any mix of upper and lower case. */
    static boolean isPdfName(String name) {
        return name != null && name.toLowerCase(Locale.ROOT).endsWith(PDF_ENDING);
    }

    /** True for a file or folder the phone hides: its name starts with a dot. Downloads still in progress are among them. */
    static boolean isHidden(String name) {
        return name.startsWith(".");
    }

    /**
     * True when a path below the top of the storage is not for the list: something on the way is hidden,
     * or it lies in the folders where apps keep their own data.
     *
     * @param relativePath folders and name joined by {@code /}, as {@link #relativePath} gives it
     */
    static boolean isLeftOut(String relativePath) {
        String[] segments = relativePath.split("/", -1);
        for (String segment : segments) {
            // An empty segment or ".." is not a name a walk can produce, so a path with one is not trusted.
            if (segment.isEmpty() || isHidden(segment)) {
                return true;
            }
        }
        // The storage does not tell upper from lower case, so "android/DATA" is the same folder.
        return (
            segments.length >= 2 &&
            segments[0].toLowerCase(Locale.ROOT).equals(APP_FOLDERS) &&
            PRIVATE_APP_FOLDERS.contains(segments[1].toLowerCase(Locale.ROOT))
        );
    }

    /** The folder part of a relative path, for showing: {@code Documents/Bank} for a file in it, nothing for one at the top. */
    static String folderOf(String relativePath) {
        int end = relativePath.lastIndexOf('/');
        return end < 0 ? "" : relativePath.substring(0, end);
    }

    /**
     * The path of a file below a folder, joined by {@code /}. Null when the file is not below it.
     * Compares whole path segments, so a neighbour such as {@code 0-other} is not taken for a part of {@code 0}.
     */
    static String relativePath(File root, File file) {
        String top = root.getPath();
        String prefix = top.endsWith(File.separator) ? top : top + File.separator;
        String path = file.getPath();
        if (path.length() <= prefix.length() || !path.startsWith(prefix)) {
            return null;
        }
        return path.substring(prefix.length()).replace(File.separatorChar, '/');
    }

    /**
     * True when the file of a ticket would be listed if the search ran this moment: it is still on the disk,
     * and still a PDF in a place the list shows. A ticket is as old as the app has been running, and the
     * file may have been deleted, or swapped for something else, since.
     */
    static boolean isStillListed(File root, Ticket ticket) {
        String relative = relativePath(root, ticket.file);
        return (
            relative != null &&
            !isLeftOut(relative) &&
            (ticket.byType || isPdfName(ticket.file.getName())) &&
            isFileBelow(root, ticket.file) &&
            leadsToAListedPlace(root, ticket.file)
        );
    }

    /**
     * True when the place a path really leads to, with every link on the way followed, is one the list shows.
     * A folder that is a link could otherwise stand in for a hidden folder, or for one where apps keep their
     * own data, under a name that looks like any other.
     */
    static boolean leadsToAListedPlace(File root, File file) {
        try {
            String relative = relativePath(root.getCanonicalFile(), file.getCanonicalFile());
            return relative != null && !isLeftOut(relative);
        } catch (IOException e) {
            return false;
        }
    }

    /**
     * Opens a listed file for reading, and for nothing else. A name that has become a link since it was
     * checked is refused here, by the system itself, in the same step that opens it.
     */
    static InputStream read(File file) throws IOException {
        try {
            return Files.newInputStream(file.toPath(), LinkOption.NOFOLLOW_LINKS);
        } catch (InvalidPathException | UnsupportedOperationException e) {
            throw new IOException("The file cannot be opened by this name", e);
        }
    }

    /**
     * True when the file is on the disk right now as a file of its own below the folder: not a link, and not
     * reached through one that leads out of the folder.
     */
    static boolean isFileBelow(File root, File file) {
        try {
            BasicFileAttributes attributes = attributesOf(file);
            return attributes != null && attributes.isRegularFile() && FileRules.isInside(root, file);
        } catch (IOException e) {
            return false;
        }
    }

    /**
     * Searches the storage for PDFs.
     *
     * @param root the top of the shared storage
     * @param pdfsByType files that are PDFs by their type whatever their name, from whoever knows the types.
     *     Each is checked against the disk and against the same rules as the files the walk finds.
     * @param ids where the listed files get their ids from
     * @throws IOException when the top of the storage cannot be read at all
     */
    static Listing list(File root, Collection<File> pdfsByType, Limits limits, Ids ids) throws IOException {
        Map<String, Found> found = new HashMap<>();
        boolean cutShort = walk(root, limits, found);

        for (File candidate : pdfsByType) {
            String relative = relativePath(root, candidate);
            if (relative == null || isLeftOut(relative) || found.containsKey(candidate.getPath())) {
                continue;
            }
            BasicFileAttributes attributes = attributesOf(candidate);
            if (attributes != null && attributes.isRegularFile() && attributes.size() > 0 && leadsToAListedPlace(root, candidate)) {
                found.put(candidate.getPath(), found(candidate, relative, attributes, !isPdfName(candidate.getName())));
            }
        }

        List<Found> newest = new ArrayList<>(found.values());
        Collections.sort(newest, NEWEST_FIRST);
        List<Found> listed = new ArrayList<>();
        for (Found pdf : newest.subList(0, Math.min(newest.size(), limits.listed))) {
            // Only the files that make it into the list are given an id.
            String id = ids.idOf(pdf.file, pdf.byType);
            listed.add(new Found(id, pdf.file, pdf.folder, pdf.size, pdf.modified, pdf.byType));
        }
        return new Listing(listed, cutShort || newest.size() > limits.listed);
    }

    /**
     * Goes through the folders level by level, so that when a bound stops the search it is the deepest
     * corners that were not seen, not Download or Documents.
     *
     * @return true when a bound kept the walk from looking everywhere
     */
    private static boolean walk(File root, Limits limits, Map<String, Found> found) throws IOException {
        boolean cutShort = false;
        int folders = 0;
        int entries = 0;
        ArrayDeque<Folder> queue = new ArrayDeque<>();
        queue.add(new Folder(root.toPath(), "", 0));

        while (!queue.isEmpty()) {
            Folder folder = queue.remove();
            try (DirectoryStream<Path> children = Files.newDirectoryStream(folder.path)) {
                for (Path child : children) {
                    if (++entries > limits.entries) {
                        return true;
                    }
                    String name = child.getFileName().toString();
                    if (isHidden(name)) {
                        continue;
                    }
                    String relative = folder.relative.isEmpty() ? name : folder.relative + "/" + name;
                    // One question to the disk answers all of: file or folder, link or not, how large, how old.
                    BasicFileAttributes attributes = attributesOf(child);
                    if (attributes == null) {
                        continue;
                    }
                    if (attributes.isDirectory()) {
                        if (isLeftOut(relative)) {
                            continue;
                        }
                        if (folder.depth >= limits.depth || folders >= limits.folders) {
                            cutShort = true;
                            continue;
                        }
                        folders++;
                        queue.add(new Folder(child, relative, folder.depth + 1));
                    } else if (attributes.isRegularFile() && isPdfName(name) && attributes.size() > 0) {
                        File file = child.toFile();
                        found.put(file.getPath(), found(file, relative, attributes, false));
                    }
                    // A link is neither of the two and is passed by, wherever it points.
                }
            } catch (IOException | DirectoryIteratorException | SecurityException e) {
                if (folder.depth == 0) {
                    throw new IOException("The top folder of the storage could not be read", e);
                }
                // A folder that will not open hides its files from the file manager as well.
            }
        }
        return cutShort;
    }

    private static Found found(File file, String relative, BasicFileAttributes attributes, boolean byType) {
        return new Found(null, file, folderOf(relative), attributes.size(), attributes.lastModifiedTime().toMillis(), byType);
    }

    /** What the disk says about a path, without following it if it is a link. Null when there is nothing there to ask about. */
    private static BasicFileAttributes attributesOf(Path path) {
        try {
            return Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        } catch (IOException | SecurityException e) {
            return null;
        }
    }

    private static BasicFileAttributes attributesOf(File file) {
        try {
            return attributesOf(file.toPath());
        } catch (InvalidPathException e) {
            // A name the system cannot spell is a file it cannot open either.
            return null;
        }
    }

    /** A folder still to be opened. */
    private static final class Folder {

        final Path path;
        final String relative;
        final int depth;

        Folder(Path path, String relative, int depth) {
            this.path = path;
            this.relative = relative;
            this.depth = depth;
        }
    }
}
