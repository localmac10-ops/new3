package app.redline.pdfstudio;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;
import java.util.function.BooleanSupplier;

/**
 * The decisions about printing that need nothing from Android, so that they can be tested on a plain JVM:
 * what may be printed, what the print job is called, how the file reaches the printing service, and what
 * is deleted afterwards.
 */
final class PrintRules {

    /** The page shows these as they are. */
    static final String NO_PRINTING = "This phone has no print service. Share the file to a printer app instead.";
    static final String NOT_A_PDF = "Only PDF files can be printed.";

    /** A PDF may begin with other bytes, but its mark has to come within this many. Readers look no further. */
    static final int HEADER_BYTES = 1024;

    /** The name of a print job for a file whose own name says nothing. */
    static final String DEFAULT_JOB = "Redline document";

    private static final byte[] PDF_MARK = { '%', 'P', 'D', 'F', '-' };
    private static final String PDF_ENDING = ".pdf";

    private PrintRules() {}

    /**
     * True when the file may go to Android's print dialog, which lays out PDFs and nothing else: the page
     * handed it over as a PDF, and it starts like one.
     *
     * @param mime the type the file was begun with
     * @param head the first bytes of the file, up to {@link #HEADER_BYTES} of them
     */
    static boolean isPdf(String mime, byte[] head) {
        if (!FileRules.PDF.equals(mime) || head == null) {
            return false;
        }
        for (int start = 0; start + PDF_MARK.length <= head.length; start++) {
            int matched = 0;
            while (matched < PDF_MARK.length && head[start + matched] == PDF_MARK[matched]) {
                matched++;
            }
            if (matched == PDF_MARK.length) {
                return true;
            }
        }
        return false;
    }

    /**
     * What the print job is called in the phone's list of print jobs: the document's name without its ending.
     * Android refuses a job without a name, so a file name that leaves nothing gets a general one.
     */
    static String jobName(String fileName) {
        String name = fileName == null ? "" : fileName.trim();
        if (name.toLowerCase(Locale.ROOT).endsWith(PDF_ENDING)) {
            name = name.substring(0, name.length() - PDF_ENDING.length()).trim();
        }
        return name.isEmpty() ? DEFAULT_JOB : name;
    }

    /**
     * The number of pages to tell the print dialog, or 0 when it is not known. The page knows how many pages
     * it put into the file; counting them here would mean reading the whole PDF a second time.
     */
    static int knownPages(Integer told) {
        return told != null && told > 0 ? told : 0;
    }

    /**
     * Copies the file to the printing service a piece at a time, and stops between two pieces once the user
     * has left the print dialog or changed its settings, so that a large file does not keep being written to
     * a place nobody reads any more.
     *
     * @param cancelled asked before every piece
     * @return true when all of the file was copied, false when the copy was stopped
     */
    static boolean copy(InputStream in, OutputStream out, BooleanSupplier cancelled) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        while (true) {
            if (cancelled.getAsBoolean()) {
                return false;
            }
            int read = in.read(buffer);
            if (read == -1) {
                out.flush();
                return true;
            }
            out.write(buffer, 0, read);
        }
    }

    /**
     * What to delete when a print job is over: the folder that was made for the file, which holds nothing
     * else. Null when the file is not in a folder of its own inside the outgoing folder, so that a mistake
     * anywhere else can never make printing delete something it did not put there.
     */
    static File folderToDelete(File outgoing, File printed) {
        File folder = printed == null ? null : printed.getParentFile();
        if (folder == null || !FileRules.isId(folder.getName())) {
            return null;
        }
        try {
            File root = folder.getCanonicalFile().getParentFile();
            return outgoing.getCanonicalFile().equals(root) ? folder : null;
        } catch (IOException e) {
            return null;
        }
    }
}
