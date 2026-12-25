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
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.function.BooleanSupplier;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class FileRulesTest {

    @Rule
    public TemporaryFolder temp = new TemporaryFolder();

    private static String repeat(String text, int times) {
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < times; i++) {
            out.append(text);
        }
        return out.toString();
    }

    private static byte[] bytes(int... values) {
        byte[] out = new byte[values.length];
        for (int i = 0; i < values.length; i++) {
            out[i] = (byte) values[i];
        }
        return out;
    }

    // Names

    @Test
    public void ordinaryNamesPassUnchanged() {
        assertEquals("Annual report 2024 (final).pdf", FileRules.safeName("Annual report 2024 (final).pdf", "x"));
        assertEquals("Überweisung №7 – 完成.pdf", FileRules.safeName("Überweisung №7 – 完成.pdf", "x"));
    }

    @Test
    public void pathSeparatorsCannotLeaveTheFolder() {
        assertEquals("_.._.._etc_passwd", FileRules.safeName("/../../etc/passwd", "x"));
        assertEquals("_.._evil.pdf", FileRules.safeName("..\\..\\evil.pdf", "x"));
        assertEquals("a_b_c.pdf", FileRules.safeName("a/b\\c.pdf", "x"));
    }

    @Test
    public void charactersThatFileSystemsRefuseAreReplaced() {
        assertEquals("a_b_c_d_e_f_g.pdf", FileRules.safeName("a:b*c?d\"e<f>g.pdf", "x"));
        assertEquals("a_b.pdf", FileRules.safeName("a|b.pdf", "x"));
    }

    @Test
    public void controlCharactersAreDropped() {
        assertEquals("ab.pdf", FileRules.safeName("a\u0000b\n.pdf\r\t", "x"));
        assertEquals("ab.pdf", FileRules.safeName("a\u007Fb\u0085.pdf", "x"));
        assertEquals("ab.pdf", FileRules.safeName("a\u2028b\u2029.pdf", "x"));
    }

    @Test
    public void directionMarksCannotDisguiseAnExtension() {
        // With the override in place this name is displayed as "invoice-exe.pdf".
        assertEquals("invoice-fdp.exe", FileRules.safeName("invoice-\u202Efdp.exe", "x"));
        assertEquals("ab.pdf", FileRules.safeName("\u200Fa\u2066b\u2069.pdf", "x"));
    }

    @Test
    public void joinersThatScriptsNeedAreKept() {
        assertEquals("می\u200Cخواهم.pdf", FileRules.safeName("می\u200Cخواهم.pdf", "x"));
    }

    @Test
    public void halfOfASurrogatePairIsDropped() {
        assertEquals("ab.pdf", FileRules.safeName("a\uD83Db.pdf", "x"));
        assertEquals("a😀b.pdf", FileRules.safeName("a😀b.pdf", "x"));
    }

    @Test
    public void leadingDotsAreStrippedSoNoFileIsHidden() {
        assertEquals("hidden.pdf", FileRules.safeName(".hidden.pdf", "x"));
        assertEquals("hidden.pdf", FileRules.safeName(" . .. hidden.pdf", "x"));
    }

    @Test
    public void trailingDotsAndSpacesAreStripped() {
        assertEquals("report.pdf", FileRules.safeName("  report.pdf.. ", "x"));
    }

    @Test
    public void namesWithNothingLeftFallBack() {
        assertEquals("document.pdf", FileRules.safeName(null, "document.pdf"));
        assertEquals("document.pdf", FileRules.safeName("", "document.pdf"));
        assertEquals("document.pdf", FileRules.safeName("   ", "document.pdf"));
        assertEquals("document.pdf", FileRules.safeName("..", "document.pdf"));
        assertEquals("document.pdf", FileRules.safeName("\u0000\u202E", "document.pdf"));
    }

    @Test
    public void longNamesAreCutButKeepTheirExtension() {
        String name = FileRules.safeName(repeat("a", 500) + ".pdf", "x");
        assertEquals(repeat("a", FileRules.MAX_NAME_BYTES - 4) + ".pdf", name);
    }

    @Test
    public void longNamesAreCutBetweenCharactersNotInsideOne() {
        // Each of these takes four bytes in UTF-8 and two chars in Java.
        String name = FileRules.safeName(repeat("😀", 100) + ".pdf", "x");
        assertEquals(repeat("😀", (FileRules.MAX_NAME_BYTES - 4) / 4) + ".pdf", name);
        assertTrue(name.getBytes(StandardCharsets.UTF_8).length <= FileRules.MAX_NAME_BYTES);
    }

    @Test
    public void aLongTailAfterADotIsNotTreatedAsAnExtension() {
        String name = FileRules.safeName("a." + repeat("b", 500), "x");
        assertEquals(FileRules.MAX_NAME_BYTES, name.length());
        assertTrue(name.startsWith("a.bbb"));
    }

    @Test
    public void cuttingDoesNotLeaveASpaceBeforeTheExtension() {
        String stem = repeat("a", FileRules.MAX_NAME_BYTES - 5) + " " + repeat("b", 50);
        assertEquals(repeat("a", FileRules.MAX_NAME_BYTES - 5) + ".pdf", FileRules.safeName(stem + ".pdf", "x"));
    }

    @Test
    public void defaultNamesFollowTheType() {
        assertEquals("document.pdf", FileRules.defaultName("application/pdf"));
        assertEquals("image.jpg", FileRules.defaultName("image/jpeg"));
        assertEquals("image.png", FileRules.defaultName("image/png"));
        assertEquals("image.webp", FileRules.defaultName("image/webp"));
        assertEquals("image", FileRules.defaultName("image/*"));
        assertEquals("image", FileRules.defaultName("image/x-unknown"));
        assertEquals("file", FileRules.defaultName("application/zip"));
        assertEquals("file", FileRules.defaultName(null));
    }

    // Ids

    @Test
    public void onlyIdsThePluginMakesAreAccepted() {
        assertTrue(FileRules.isId("0123456789abcdef0123456789abcdef"));
        assertFalse(FileRules.isId(null));
        assertFalse(FileRules.isId(""));
        assertFalse(FileRules.isId(".."));
        assertFalse(FileRules.isId("../../../../etc/passwd/aaaaaaaaaaaaa"));
        assertFalse(FileRules.isId("0123456789ABCDEF0123456789ABCDEF"));
        assertFalse(FileRules.isId("0123456789abcdef0123456789abcde"));
        assertFalse(FileRules.isId("0123456789abcdef0123456789abcdef0"));
        assertFalse(FileRules.isId("0123456789abcdef0123456789abcde/"));
    }

    // Types

    @Test
    public void mimeTypesAreNormalized() {
        assertEquals("application/pdf", FileRules.normalizeMime("Application/PDF"));
        assertEquals("text/plain", FileRules.normalizeMime(" text/plain; charset=utf-8"));
        assertEquals("image/svg+xml", FileRules.normalizeMime("image/svg+xml"));
        assertNull(FileRules.normalizeMime(null));
        assertNull(FileRules.normalizeMime(""));
        assertNull(FileRules.normalizeMime("pdf"));
        assertNull(FileRules.normalizeMime("*/*"));
        assertNull(FileRules.normalizeMime("image/*"));
        assertNull(FileRules.normalizeMime("application/pdf\nX-Injected: 1"));
    }

    @Test
    public void pdfsAndImagesAreAccepted() {
        assertEquals("application/pdf", FileRules.acceptedMime("a.pdf", "application/pdf"));
        assertEquals("application/pdf", FileRules.acceptedMime("no extension", "APPLICATION/PDF"));
        assertEquals("image/jpeg", FileRules.acceptedMime("a.jpg", "image/jpeg"));
        assertEquals("image/png", FileRules.acceptedMime(null, "image/png"));
        assertEquals("image/heic", FileRules.acceptedMime("a.heic", "image/heic"));
    }

    @Test
    public void otherTypesAreRefused() {
        assertNull(FileRules.acceptedMime("a.txt", "text/plain"));
        assertNull(FileRules.acceptedMime("a.zip", "application/zip", "application/pdf"));
        assertNull(FileRules.acceptedMime("a.mp4", "video/mp4"));
        assertNull(FileRules.acceptedMime("a.docx", (String) null));
        assertNull(FileRules.acceptedMime(null));
    }

    @Test
    public void anExactTypeBeatsAMisleadingName() {
        assertNull(FileRules.acceptedMime("really-a-script.pdf", "text/html"));
        assertNull(FileRules.acceptedMime("photo.png", "application/x-msdownload", "image/png"));
    }

    @Test
    public void aPdfNameCountsWhenTheTypeSaysNothing() {
        assertEquals("application/pdf", FileRules.acceptedMime("scan.pdf", "application/octet-stream"));
        assertEquals("application/pdf", FileRules.acceptedMime("SCAN.PDF", "binary/octet-stream"));
        assertEquals("application/pdf", FileRules.acceptedMime("scan.pdf", null, "*/*"));
        assertEquals("application/pdf", FileRules.acceptedMime("scan.pdf", "", null));
        assertEquals("image/jpeg", FileRules.acceptedMime("photo.JPEG", "application/octet-stream"));
        assertNull(FileRules.acceptedMime("scan.pdf.exe", "application/octet-stream"));
        assertNull(FileRules.acceptedMime("pdf", "application/octet-stream"));
        assertNull(FileRules.acceptedMime("scan.", "application/octet-stream"));
    }

    @Test
    public void theFirstUsefulTypeWins() {
        // The provider's answer comes before the sender's claim.
        assertEquals("application/pdf", FileRules.acceptedMime("x", null, "application/pdf"));
        assertEquals("image/png", FileRules.acceptedMime("x", "image/png", "application/pdf"));
        assertEquals("application/pdf", FileRules.acceptedMime("x", "application/octet-stream", "application/pdf"));
    }

    @Test
    public void anyImageIsNarrowedByTheNameWhenPossible() {
        assertEquals("image/png", FileRules.acceptedMime("a.png", null, "image/*"));
        assertEquals("image/jpeg", FileRules.acceptedMime("a.png", "image/jpeg", "image/*"));
        assertEquals("image/*", FileRules.acceptedMime("IMG_0001", null, "image/*"));
        // A sender that says "images" does not get a PDF in by its name.
        assertEquals("image/*", FileRules.acceptedMime("a.pdf", null, "image/*"));
    }

    @Test
    public void imageSignaturesAreRecognized() {
        assertEquals("image/jpeg", FileRules.imageTypeOf(bytes(0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, 'J', 'F', 'I', 'F', 0, 1)));
        assertEquals("image/png", FileRules.imageTypeOf(bytes(0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D)));
        assertEquals("image/webp", FileRules.imageTypeOf(bytes('R', 'I', 'F', 'F', 1, 2, 3, 4, 'W', 'E', 'B', 'P')));
        assertEquals("image/gif", FileRules.imageTypeOf(bytes('G', 'I', 'F', '8', '9', 'a')));
        assertNull(FileRules.imageTypeOf(bytes('R', 'I', 'F', 'F', 1, 2, 3, 4, 'W', 'A', 'V', 'E')));
        assertNull(FileRules.imageTypeOf(bytes('%', 'P', 'D', 'F', '-', '1', '.', '7')));
        assertNull(FileRules.imageTypeOf(bytes(0xFF, 0xD8)));
        assertNull(FileRules.imageTypeOf(new byte[0]));
    }

    // Paths

    @Test
    public void filesInsideTheFolderAreInside() throws IOException {
        File incoming = temp.newFolder("cache", "incoming");
        assertTrue(FileRules.isInside(incoming, new File(incoming, "abc/document.pdf")));
        assertTrue(FileRules.isInside(incoming, new File(incoming, "abc")));
        assertTrue(FileRules.isInside(incoming, new File(incoming, "abc/../def/x.pdf")));
        assertTrue(FileRules.isInside(new File(incoming, "."), new File(incoming, "abc")));
    }

    @Test
    public void theFolderItselfIsNotInside() throws IOException {
        File incoming = temp.newFolder("cache", "incoming");
        assertFalse(FileRules.isInside(incoming, incoming));
        assertFalse(FileRules.isInside(incoming, new File(incoming, ".")));
        assertFalse(FileRules.isInside(incoming, new File(incoming, "abc/..")));
    }

    @Test
    public void dotDotCannotClimbOut() throws IOException {
        File incoming = temp.newFolder("cache", "incoming");
        assertFalse(FileRules.isInside(incoming, new File(incoming, "../outgoing/abc/document.pdf")));
        assertFalse(FileRules.isInside(incoming, new File(incoming, "abc/../../../secret")));
        assertFalse(FileRules.isInside(incoming, new File(incoming, "..")));
        assertFalse(FileRules.isInside(incoming, new File("/")));
        assertFalse(FileRules.isInside(incoming, new File("/etc/passwd")));
    }

    @Test
    public void aSiblingWithTheSamePrefixIsOutside() throws IOException {
        File incoming = temp.newFolder("cache", "incoming");
        File cache = incoming.getParentFile();
        assertFalse(FileRules.isInside(incoming, new File(cache, "incoming-evil/x.pdf")));
        assertFalse(FileRules.isInside(incoming, new File(cache, "incoming-evil")));
        assertFalse(FileRules.isInside(incoming, new File(cache, "incomingx")));
        assertFalse(FileRules.isInside(incoming, new File(cache, "incoming/../incoming-evil/x.pdf")));
    }

    @Test
    public void aLinkThatPointsOutsideIsOutside() throws IOException {
        File incoming = temp.newFolder("cache", "incoming");
        File secret = temp.newFile("secret.txt");
        File link = new File(incoming, "link.pdf");
        Files.createSymbolicLink(link.toPath(), secret.toPath());
        assertFalse(FileRules.isInside(incoming, link));

        File outside = temp.newFolder("elsewhere");
        File folderLink = new File(incoming, "folder");
        Files.createSymbolicLink(folderLink.toPath(), outside.toPath());
        assertFalse(FileRules.isInside(incoming, new File(folderLink, "x.pdf")));
    }

    // Exports kept for the app they were shared with

    @Test
    public void anExportIsKeptForAnHour() {
        long now = 1_800_000_000_000L;
        long hour = FileRules.EXPORT_KEPT_MS;
        assertEquals(60 * 60 * 1000, hour);
        assertFalse(FileRules.isStaleExport(now, now));
        assertFalse(FileRules.isStaleExport(now - 5 * 60 * 1000, now));
        assertFalse(FileRules.isStaleExport(now - hour, now));
        assertTrue(FileRules.isStaleExport(now - hour - 1, now));
        assertTrue(FileRules.isStaleExport(now - 24 * hour, now));
    }

    @Test
    public void anExportThatIsNotThereIsStale() {
        // File.lastModified answers 0 for a folder that is gone or cannot be read.
        assertTrue(FileRules.isStaleExport(0, 1_800_000_000_000L));
    }

    @Test
    public void anExportStampedInTheFutureIsKept() {
        long now = 1_800_000_000_000L;
        assertFalse(FileRules.isStaleExport(now + 1, now));
        assertFalse(FileRules.isStaleExport(now + 10 * FileRules.EXPORT_KEPT_MS, now));
    }

    // Whether a failed save may remove the document it was writing to

    private static final BooleanSupplier NOT_ASKED = () -> {
        fail("The document was read although its provider reported a size");
        return false;
    };

    @Test
    public void aDocumentReportedEmptyWasNew() {
        assertTrue(FileRules.wasNewDocument(0L, NOT_ASKED));
    }

    @Test
    public void aDocumentReportedToHoldBytesWasThereBefore() {
        assertFalse(FileRules.wasNewDocument(1L, NOT_ASKED));
        assertFalse(FileRules.wasNewDocument(48_213L, NOT_ASKED));
        assertFalse(FileRules.wasNewDocument(Long.MAX_VALUE, NOT_ASKED));
    }

    @Test
    public void aDocumentOfUnknownSizeWasNewOnlyWhenItReadsAsEmpty() {
        assertTrue(FileRules.wasNewDocument(null, () -> true));
        assertFalse(FileRules.wasNewDocument(null, () -> false));
    }

    @Test
    public void aNegativeSizeCountsAsUnknown() {
        assertTrue(FileRules.wasNewDocument(-1L, () -> true));
        assertFalse(FileRules.wasNewDocument(-1L, () -> false));
    }

    // What the page may fetch by URL

    private static final String CACHE = "/data/user/0/app.redline.pdfstudio/cache";

    @Test
    public void theRoutesThatServeFilesFromOutsideTheAppAreKnown() {
        assertTrue(FileRules.isFileRequest("/_capacitor_file_/storage/emulated/0/DCIM/Camera/photo.jpg"));
        assertTrue(FileRules.isFileRequest("/_capacitor_file_" + CACHE + "/incoming/0123/document.pdf"));
        assertTrue(FileRules.isFileRequest("/_capacitor_content_/media/external/file/41"));
        assertFalse(FileRules.isFileRequest("/"));
        assertFalse(FileRules.isFileRequest("/index.html"));
        assertFalse(FileRules.isFileRequest("/assets/_capacitor_file_.js"));
        assertFalse(FileRules.isFileRequest(null));
    }

    @Test
    public void thePageMayFetchTheCopiesMadeForItAndNothingElse() throws IOException {
        File cache = temp.newFolder("cache");
        File incoming = new File(cache, "incoming");
        File copy = new File(incoming, "0123456789abcdef0123456789abcdef/document.pdf");
        assertTrue(copy.getParentFile().mkdirs());
        assertTrue(copy.createNewFile());
        File storage = temp.newFolder("storage");
        File photo = new File(storage, "DCIM/photo.jpg");
        assertTrue(photo.getParentFile().mkdirs());
        assertTrue(photo.createNewFile());
        File export = new File(cache, "outgoing/0123456789abcdef0123456789abcdef/export.pdf");
        assertTrue(export.getParentFile().mkdirs());
        assertTrue(export.createNewFile());

        assertTrue(FileRules.isForIncomingCopy(incoming, "/_capacitor_file_" + copy.getPath()));

        // The app may read the whole storage once the user allowed it. The page is not handed that by URL.
        assertFalse(FileRules.isForIncomingCopy(incoming, "/_capacitor_file_" + photo.getPath()));
        assertFalse(FileRules.isForIncomingCopy(incoming, "/_capacitor_file_" + export.getPath()));
        assertFalse(FileRules.isForIncomingCopy(incoming, "/_capacitor_file_" + cache.getPath() + "/incoming-other/a.pdf"));
        assertFalse(FileRules.isForIncomingCopy(incoming, "/_capacitor_file_" + incoming.getPath()));
        assertFalse(FileRules.isForIncomingCopy(incoming, "/_capacitor_file_" + incoming.getPath() + "/../../storage/DCIM/photo.jpg"));
        assertFalse(FileRules.isForIncomingCopy(incoming, "/_capacitor_file_" + incoming.getPath() + "/x/../../outgoing/0123456789abcdef0123456789abcdef/export.pdf"));
        assertFalse(FileRules.isForIncomingCopy(incoming, "/_capacitor_file_" + copy.getPath() + "\0.jpg"));
        assertFalse(FileRules.isForIncomingCopy(incoming, "/_capacitor_file_"));
        assertFalse(FileRules.isForIncomingCopy(incoming, "/_capacitor_content_/media/external/file/41"));
        assertFalse(FileRules.isForIncomingCopy(incoming, "/index.html"));
        assertFalse(FileRules.isForIncomingCopy(incoming, null));

        // A link in the incoming folder does not lead the page out of it.
        File link = new File(incoming, "link");
        Files.createSymbolicLink(link.toPath(), storage.toPath());
        assertFalse(FileRules.isForIncomingCopy(incoming, "/_capacitor_file_" + link.getPath() + "/DCIM/photo.jpg"));
    }

    // Copies with an end

    private static final long NO_DEADLINE = Long.MAX_VALUE / 2;

    /** A source like /dev/zero: it gives bytes for as long as anyone reads. */
    private static InputStream endless() {
        return new InputStream() {
            @Override
            public int read() {
                return 0;
            }

            @Override
            public int read(byte[] buffer, int offset, int length) {
                return length;
            }
        };
    }

    @Test
    public void aBoundedCopyCopiesAFileThatFits() throws IOException {
        byte[] data = new byte[200_000];
        for (int i = 0; i < data.length; i++) {
            data[i] = (byte) (i * 31);
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        assertEquals(data.length, FileRules.copyBounded(new ByteArrayInputStream(data), out, data.length, System.nanoTime() + NO_DEADLINE));
        assertArrayEquals(data, out.toByteArray());
    }

    @Test
    public void aBoundedCopyStopsAtAFileLargerThanTheLimit() throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            FileRules.copyBounded(new ByteArrayInputStream(new byte[200_001]), out, 200_000, System.nanoTime() + NO_DEADLINE);
            fail("A file over the limit was copied");
        } catch (FileRules.TooLarge expected) {
            assertTrue(out.size() <= 200_000);
        }
    }

    @Test
    public void aBoundedCopyOfASourceWithoutEndEnds() throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            FileRules.copyBounded(endless(), out, 1_000_000, System.nanoTime() + NO_DEADLINE);
            fail("The copy of an endless source came to an end by itself");
        } catch (FileRules.TooLarge expected) {
            assertTrue(out.size() <= 1_000_000);
        }
    }

    @Test
    public void aBoundedCopyGivesUpOnceNobodyWaitsForIt() throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            // The deadline passed while the copy waited for its turn.
            FileRules.copyBounded(new ByteArrayInputStream(new byte[10]), out, 1_000_000, System.nanoTime() - 1);
            fail("A copy nobody waits for was made");
        } catch (FileRules.TookTooLong expected) {
            assertEquals(0, out.size());
        }
    }

    @Test
    public void theLimitForIncomingFilesIsTwoGigabytes() {
        assertEquals(2L * 1024 * 1024 * 1024, FileRules.MAX_INCOMING_BYTES);
    }
}
