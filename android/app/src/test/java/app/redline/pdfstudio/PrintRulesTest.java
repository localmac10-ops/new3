package app.redline.pdfstudio;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class PrintRulesTest {

    private static final String ID = "0123456789abcdef0123456789abcdef";

    @Rule
    public TemporaryFolder temp = new TemporaryFolder();

    private static byte[] ascii(String text) {
        return text.getBytes(StandardCharsets.US_ASCII);
    }

    /** Bytes that differ all the way through, so a piece that is lost, doubled or out of place shows. */
    private static byte[] noise(int length) {
        byte[] out = new byte[length];
        int seed = 7;
        for (int i = 0; i < length; i++) {
            seed = (int) ((seed * 16807L) % 2147483647L);
            out[i] = (byte) seed;
        }
        return out;
    }

    /** Counts how often it is asked, and says yes from the given time on. */
    private static final class CancelAt implements java.util.function.BooleanSupplier {

        private final int at;
        int asked;

        CancelAt(int at) {
            this.at = at;
        }

        @Override
        public boolean getAsBoolean() {
            return ++asked >= at;
        }
    }

    // What may be printed

    @Test
    public void aPdfThatWasHandedOverAsOneIsPrinted() {
        assertTrue(PrintRules.isPdf("application/pdf", ascii("%PDF-1.7\n%\u00e2\u00e3\n1 0 obj")));
        assertTrue(PrintRules.isPdf("application/pdf", ascii("%PDF-")));
    }

    @Test
    public void aPdfMayStartWithOtherBytesBeforeItsMark() {
        byte[] head = new byte[PrintRules.HEADER_BYTES];
        Arrays.fill(head, (byte) ' ');
        byte[] mark = ascii("%PDF-");
        System.arraycopy(mark, 0, head, head.length - mark.length, mark.length);
        assertTrue(PrintRules.isPdf("application/pdf", head));
        // A near miss just before the real mark does not hide it.
        assertTrue(PrintRules.isPdf("application/pdf", ascii("%P%PD%PDF-1.4")));
    }

    @Test
    public void otherTypesAreRefusedWhateverTheyHold() {
        byte[] pdf = ascii("%PDF-1.7\n");
        assertFalse(PrintRules.isPdf("application/zip", pdf));
        assertFalse(PrintRules.isPdf("text/plain", pdf));
        assertFalse(PrintRules.isPdf("image/png", pdf));
        assertFalse(PrintRules.isPdf("application/octet-stream", pdf));
        assertFalse(PrintRules.isPdf("application/pdf; charset=utf-8", pdf));
        assertFalse(PrintRules.isPdf(null, pdf));
    }

    @Test
    public void aFileThatOnlyClaimsToBeAPdfIsRefused() {
        assertFalse(PrintRules.isPdf("application/pdf", ascii("PK\u0003\u0004 not a pdf")));
        assertFalse(PrintRules.isPdf("application/pdf", ascii("%PDF")));
        assertFalse(PrintRules.isPdf("application/pdf", ascii("%pdf-1.7")));
        assertFalse(PrintRules.isPdf("application/pdf", new byte[0]));
        assertFalse(PrintRules.isPdf("application/pdf", null));
    }

    // The name of the job

    @Test
    public void theJobIsCalledLikeTheDocumentWithoutItsEnding() {
        assertEquals("Annual report 2024 (final)", PrintRules.jobName("Annual report 2024 (final).pdf"));
        assertEquals("scan", PrintRules.jobName("scan.PDF"));
        assertEquals("Überweisung №7 – 完成", PrintRules.jobName("Überweisung №7 – 完成.pdf"));
        // Only the last ending goes, and a name without one stays whole.
        assertEquals("draft.pdf", PrintRules.jobName("draft.pdf.pdf"));
        assertEquals("notes.v2", PrintRules.jobName("notes.v2"));
        assertEquals("letter", PrintRules.jobName("  letter .pdf "));
    }

    @Test
    public void aJobAlwaysHasAName() {
        // Android throws when a print job is started without a name.
        assertEquals(PrintRules.DEFAULT_JOB, PrintRules.jobName(".pdf"));
        assertEquals(PrintRules.DEFAULT_JOB, PrintRules.jobName("   "));
        assertEquals(PrintRules.DEFAULT_JOB, PrintRules.jobName(""));
        assertEquals(PrintRules.DEFAULT_JOB, PrintRules.jobName(null));
        assertFalse(PrintRules.DEFAULT_JOB.isEmpty());
    }

    // The number of pages

    @Test
    public void onlyARealCountOfPagesIsPassedOn() {
        assertEquals(1, PrintRules.knownPages(1));
        assertEquals(480, PrintRules.knownPages(480));
        assertEquals(0, PrintRules.knownPages(0));
        assertEquals(0, PrintRules.knownPages(-3));
        assertEquals(0, PrintRules.knownPages(null));
    }

    // The copy to the printing service

    @Test
    public void theWholeFileArrivesUnchanged() throws IOException {
        // Several buffers and a rest, so the pieces have to be put together in order.
        byte[] file = noise(64 * 1024 * 3 + 12_345);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        assertTrue(PrintRules.copy(new ByteArrayInputStream(file), out, () -> false));
        assertArrayEquals(file, out.toByteArray());
    }

    @Test
    public void aFileOfNoBytesIsCopiedAsThat() throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        assertTrue(PrintRules.copy(new ByteArrayInputStream(new byte[0]), out, () -> false));
        assertEquals(0, out.size());
    }

    @Test
    public void aSourceThatGivesLittleAtATimeIsStillCopiedInFull() throws IOException {
        byte[] file = noise(5_000);
        InputStream trickle = new ByteArrayInputStream(file) {
            @Override
            public synchronized int read(byte[] buffer, int offset, int length) {
                return super.read(buffer, offset, Math.min(length, 7));
            }
        };
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        assertTrue(PrintRules.copy(trickle, out, () -> false));
        assertArrayEquals(file, out.toByteArray());
    }

    @Test
    public void aCopyCancelledBeforeItStartsWritesNothing() throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        assertFalse(PrintRules.copy(new ByteArrayInputStream(noise(200_000)), out, () -> true));
        assertEquals(0, out.size());
    }

    @Test
    public void aCopyCancelledOnTheWayStopsBeforeTheNextPiece() throws IOException {
        byte[] file = noise(64 * 1024 * 5);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        CancelAt cancel = new CancelAt(3);
        assertFalse(PrintRules.copy(new ByteArrayInputStream(file), out, cancel));
        // Asked before each piece: two went through, the third question stopped it.
        assertEquals(3, cancel.asked);
        assertEquals(64 * 1024 * 2, out.size());
        assertArrayEquals(Arrays.copyOf(file, out.size()), out.toByteArray());
    }

    @Test
    public void cancellingIsAskedOnceMoreBeforeTheEndIsReported() throws IOException {
        // The last piece is written, and the user leaves before the copy says it is done: that is a cancelled copy.
        byte[] file = noise(64 * 1024);
        CancelAt cancel = new CancelAt(2);
        assertFalse(PrintRules.copy(new ByteArrayInputStream(file), new ByteArrayOutputStream(), cancel));
        assertEquals(2, cancel.asked);
    }

    @Test
    public void aFailureToReadOrWriteIsPassedOnAndNotTakenForTheEnd() {
        InputStream broken = new InputStream() {
            @Override
            public int read() throws IOException {
                throw new IOException("read failed");
            }
        };
        try {
            PrintRules.copy(broken, new ByteArrayOutputStream(), () -> false);
            fail("A source that cannot be read must not count as copied");
        } catch (IOException e) {
            assertEquals("read failed", e.getMessage());
        }

        OutputStream full = new OutputStream() {
            @Override
            public void write(int b) throws IOException {
                throw new IOException("write failed: EPIPE (Broken pipe)");
            }
        };
        try {
            PrintRules.copy(new ByteArrayInputStream(noise(10)), full, () -> false);
            fail("A destination that cannot be written must not count as copied");
        } catch (IOException e) {
            assertEquals("write failed: EPIPE (Broken pipe)", e.getMessage());
        }
    }

    @Test
    public void theCopyEndsByFlushingWhatItWrote() throws IOException {
        boolean[] flushed = { false };
        OutputStream out = new ByteArrayOutputStream() {
            @Override
            public void flush() {
                flushed[0] = true;
            }
        };
        assertTrue(PrintRules.copy(new ByteArrayInputStream(noise(10)), out, () -> false));
        assertTrue(flushed[0]);
    }

    // What is deleted when the job is over

    @Test
    public void theFoldersOfThePrintedFileIsWhatGoes() throws IOException {
        File outgoing = temp.newFolder("cache", "outgoing");
        File folder = new File(outgoing, ID);
        assertTrue(folder.mkdir());
        File printed = new File(folder, "report.pdf");
        Files.write(printed.toPath(), ascii("%PDF-1.7"));

        assertEquals(folder, PrintRules.folderToDelete(outgoing, printed));
        // The file may be gone already, when the app cleared its cache in between. Its folder is still the one to remove.
        assertTrue(printed.delete());
        assertEquals(folder, PrintRules.folderToDelete(outgoing, printed));
    }

    @Test
    public void nothingOutsideTheOutgoingFolderIsEverDeleted() throws IOException {
        File cache = temp.newFolder("cache");
        File outgoing = new File(cache, "outgoing");
        File incoming = new File(cache, "incoming");
        assertTrue(new File(outgoing, ID).mkdirs());
        assertTrue(new File(incoming, ID).mkdirs());

        // A copy another app sent, a file loose in the outgoing folder, the outgoing folder itself, a file elsewhere.
        assertNull(PrintRules.folderToDelete(outgoing, new File(new File(incoming, ID), "report.pdf")));
        assertNull(PrintRules.folderToDelete(outgoing, new File(outgoing, "report.pdf")));
        assertNull(PrintRules.folderToDelete(outgoing, new File(cache, "outgoing")));
        assertNull(PrintRules.folderToDelete(outgoing, new File(temp.getRoot(), "report.pdf")));
        assertNull(PrintRules.folderToDelete(outgoing, new File("report.pdf")));
        assertNull(PrintRules.folderToDelete(outgoing, null));
        // A folder that is not one of the plugin's own, and one a level too deep.
        assertNull(PrintRules.folderToDelete(outgoing, new File(new File(outgoing, "photos"), "report.pdf")));
        assertNull(PrintRules.folderToDelete(outgoing, new File(new File(new File(outgoing, ID), ID), "report.pdf")));
    }

    @Test
    public void aLinkThatLeadsOutOfTheOutgoingFolderIsNotFollowed() throws IOException {
        File cache = temp.newFolder("cache");
        File outgoing = new File(cache, "outgoing");
        File elsewhere = new File(cache, "elsewhere");
        File real = new File(elsewhere, ID);
        assertTrue(outgoing.mkdirs());
        assertTrue(real.mkdirs());
        File link = new File(outgoing, ID);
        try {
            Files.createSymbolicLink(link.toPath(), real.toPath());
        } catch (UnsupportedOperationException | IOException e) {
            return; // a file system without links has nothing to test here
        }
        assertNull(PrintRules.folderToDelete(outgoing, new File(link, "report.pdf")));
    }

    // The sentences the page shows

    @Test
    public void theRefusalsAreWholeSentences() {
        assertEquals("This phone has no print service. Share the file to a printer app instead.", PrintRules.NO_PRINTING);
        assertEquals("Only PDF files can be printed.", PrintRules.NOT_A_PDF);
    }
}
