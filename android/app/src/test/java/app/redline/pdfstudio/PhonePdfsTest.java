package app.redline.pdfstudio;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class PhonePdfsTest {

    private static final List<File> NO_TYPES = Collections.emptyList();

    @Rule
    public TemporaryFolder temp = new TemporaryFolder();

    private final PhonePdfs.Ids ids = new PhonePdfs.Ids();
    private File storage;
    private File elsewhere;
    private long clock = 1_700_000_000_000L;

    @Before
    public void makeStorage() throws IOException {
        storage = temp.newFolder("0");
        elsewhere = temp.newFolder("elsewhere");
    }

    /** Writes a file of the given size below a folder. Each one is a minute newer than the one before. */
    private File write(File root, String path, int size) throws IOException {
        File file = new File(root, path);
        Files.createDirectories(file.getParentFile().toPath());
        Files.write(file.toPath(), new byte[size]);
        clock += 60_000;
        assertTrue(file.setLastModified(clock));
        return file;
    }

    private File pdf(String path) throws IOException {
        return write(storage, path, 10);
    }

    private static List<String> names(PhonePdfs.Listing listing) {
        List<String> names = new ArrayList<>();
        for (PhonePdfs.Found found : listing.files) {
            names.add(found.name);
        }
        return names;
    }

    private static PhonePdfs.Found only(PhonePdfs.Listing listing) {
        assertEquals(1, listing.files.size());
        return listing.files.get(0);
    }

    private PhonePdfs.Listing list() throws IOException {
        return PhonePdfs.list(storage, NO_TYPES, PhonePdfs.USUAL, ids);
    }

    private PhonePdfs.Listing list(int depth, int folders, int entries, int listed) throws IOException {
        return PhonePdfs.list(storage, NO_TYPES, new PhonePdfs.Limits(depth, folders, entries, listed), ids);
    }

    private PhonePdfs.Listing listWith(List<File> pdfsByType) throws IOException {
        return PhonePdfs.list(storage, pdfsByType, PhonePdfs.USUAL, ids);
    }

    // What counts as a PDF

    @Test
    public void aPdfIsKnownByItsEndingInAnyCase() {
        assertTrue(PhonePdfs.isPdfName("report.pdf"));
        assertTrue(PhonePdfs.isPdfName("REPORT.PDF"));
        assertTrue(PhonePdfs.isPdfName("scan 2024.Pdf"));
        assertTrue(PhonePdfs.isPdfName("archive.tar.pdf"));
        assertFalse(PhonePdfs.isPdfName("report.pdf.crdownload"));
        assertFalse(PhonePdfs.isPdfName("report.pdfx"));
        assertFalse(PhonePdfs.isPdfName("reportpdf"));
        assertFalse(PhonePdfs.isPdfName("pdf"));
        assertFalse(PhonePdfs.isPdfName(null));
    }

    // Which paths are left out

    @Test
    public void ordinaryFoldersAreListed() {
        assertFalse(PhonePdfs.isLeftOut("a.pdf"));
        assertFalse(PhonePdfs.isLeftOut("Download/a.pdf"));
        assertFalse(PhonePdfs.isLeftOut("Documents/Bank/2024/a.pdf"));
        assertFalse(PhonePdfs.isLeftOut("My files v1.2/a.b.pdf"));
    }

    @Test
    public void thePrivateFoldersOfAppsAreLeftOut() {
        assertTrue(PhonePdfs.isLeftOut("Android/data"));
        assertTrue(PhonePdfs.isLeftOut("Android/data/com.example/files/a.pdf"));
        assertTrue(PhonePdfs.isLeftOut("Android/obb/com.example/a.pdf"));
        // The storage does not tell upper from lower case.
        assertTrue(PhonePdfs.isLeftOut("android/DATA/com.example/a.pdf"));
        assertTrue(PhonePdfs.isLeftOut("ANDROID/Obb/a.pdf"));
    }

    @Test
    public void onlyThosePrivateFoldersAreLeftOutNotTheirNeighbours() {
        // Messengers keep the documents they receive under Android/media.
        assertFalse(PhonePdfs.isLeftOut("Android/media/com.example/Documents/a.pdf"));
        assertFalse(PhonePdfs.isLeftOut("Android/a.pdf"));
        assertFalse(PhonePdfs.isLeftOut("Android/database/a.pdf"));
        assertFalse(PhonePdfs.isLeftOut("Android/data.pdf"));
        assertFalse(PhonePdfs.isLeftOut("Backup/Android/data/a.pdf"));
        assertFalse(PhonePdfs.isLeftOut("data/a.pdf"));
    }

    @Test
    public void anythingHiddenOnTheWayIsLeftOut() {
        assertTrue(PhonePdfs.isLeftOut(".cache/a.pdf"));
        assertTrue(PhonePdfs.isLeftOut("Download/.thumbnails/a.pdf"));
        assertTrue(PhonePdfs.isLeftOut("Download/.pending-1700000000-a.pdf"));
        assertTrue(PhonePdfs.isLeftOut(".a.pdf"));
        // A dot elsewhere in a name hides nothing.
        assertFalse(PhonePdfs.isLeftOut("Download/a.b/c.pdf"));
    }

    @Test
    public void pathsThatAWalkCannotProduceAreNotTrusted() {
        assertTrue(PhonePdfs.isLeftOut("Download/../../data/a.pdf"));
        assertTrue(PhonePdfs.isLeftOut("../a.pdf"));
        assertTrue(PhonePdfs.isLeftOut("Download//a.pdf"));
        assertTrue(PhonePdfs.isLeftOut("/a.pdf"));
        assertTrue(PhonePdfs.isLeftOut(""));
    }

    // The folder shown beside a name

    @Test
    public void theFolderLabelIsThePathWithoutTheName() {
        assertEquals("Download", PhonePdfs.folderOf("Download/a.pdf"));
        assertEquals("Documents/Bank", PhonePdfs.folderOf("Documents/Bank/a.pdf"));
        assertEquals("", PhonePdfs.folderOf("a.pdf"));
    }

    @Test
    public void aPathIsRelativeOnlyToAFolderItLiesIn() {
        File root = new File("/storage/emulated/0");
        assertEquals("a.pdf", PhonePdfs.relativePath(root, new File("/storage/emulated/0/a.pdf")));
        assertEquals("Documents/Bank/a.pdf", PhonePdfs.relativePath(root, new File("/storage/emulated/0/Documents/Bank/a.pdf")));
        assertEquals("a.pdf", PhonePdfs.relativePath(new File("/storage/emulated/0/"), new File("/storage/emulated/0/a.pdf")));
        assertNull(PhonePdfs.relativePath(root, root));
        assertNull(PhonePdfs.relativePath(root, new File("/storage/emulated/0-other/a.pdf")));
        assertNull(PhonePdfs.relativePath(root, new File("/storage/emulated/10/a.pdf")));
        assertNull(PhonePdfs.relativePath(root, new File("/data/data/app.redline.pdfstudio/a.pdf")));
    }

    // The search

    @Test
    public void findsPdfsWithNameFolderSizeAndTime() throws IOException {
        File statement = write(storage, "Documents/Bank/Statement 2024-03 (final).pdf", 1234);

        PhonePdfs.Found found = only(list());
        assertEquals("Statement 2024-03 (final).pdf", found.name);
        assertEquals("Documents/Bank", found.folder);
        assertEquals(1234, found.size);
        assertEquals(statement.lastModified(), found.modified);
        assertEquals(statement, found.file);
    }

    @Test
    public void aPdfAtTheTopHasNoFolder() throws IOException {
        pdf("top.pdf");
        assertEquals("", only(list()).folder);
    }

    @Test
    public void listsNewestFirst() throws IOException {
        pdf("Download/oldest.pdf");
        pdf("newer.PDF");
        pdf("Documents/Bank/newest.pdf");
        assertEquals(Arrays.asList("newest.pdf", "newer.PDF", "oldest.pdf"), names(list()));
    }

    @Test
    public void filesOfTheSameInstantKeepAFixedOrder() throws IOException {
        for (String path : new String[] { "b/Zeta.pdf", "a/alpha.pdf", "c/Beta.pdf", "a/same.pdf", "b/same.pdf" }) {
            assertTrue(pdf(path).setLastModified(1_700_000_000_000L));
        }
        PhonePdfs.Listing listing = list();
        assertEquals(Arrays.asList("alpha.pdf", "Beta.pdf", "same.pdf", "same.pdf", "Zeta.pdf"), names(listing));
        assertEquals("a", listing.files.get(2).folder);
        assertEquals("b", listing.files.get(3).folder);
    }

    @Test
    public void leavesOutWhatIsNotAPdfOnTheDisk() throws IOException {
        pdf("Download/real.pdf");
        write(storage, "Download/notes.txt", 10);
        write(storage, "Download/photo.jpg", 10);
        write(storage, "Download/half.pdf.crdownload", 10);
        write(storage, "Download/empty.pdf", 0);
        // A folder may be named like a PDF. It is searched, not listed.
        pdf("Download/folder.pdf/inside.pdf");

        assertEquals(new HashSet<>(Arrays.asList("real.pdf", "inside.pdf")), new HashSet<>(names(list())));
    }

    @Test
    public void leavesOutPrivateAndHiddenPlaces() throws IOException {
        pdf("Android/data/com.example/files/private.pdf");
        pdf("Android/obb/com.example/private.pdf");
        pdf("android/DATA/com.example/private.pdf");
        pdf(".cache/hidden.pdf");
        pdf("Download/.trash/hidden.pdf");
        pdf("Download/.pending-1700000000-half.pdf");
        pdf("Android/media/com.example/Documents/received.pdf");
        pdf("Download/seen.pdf");

        PhonePdfs.Listing listing = list();
        assertEquals(new HashSet<>(Arrays.asList("received.pdf", "seen.pdf")), new HashSet<>(names(listing)));
        assertFalse(listing.more);
    }

    @Test
    public void doesNotFollowLinks() throws IOException {
        File outside = write(elsewhere, "secret/outside.pdf", 10);
        pdf("Download/inside.pdf");
        Files.createSymbolicLink(new File(storage, "Download/link.pdf").toPath(), outside.toPath());
        Files.createSymbolicLink(new File(storage, "linked-folder").toPath(), outside.getParentFile().toPath());
        // A link back to the top would make a walk that follows links go round for ever.
        Files.createSymbolicLink(new File(storage, "Download/loop").toPath(), storage.toPath());

        PhonePdfs.Listing listing = list();
        assertEquals(Collections.singletonList("inside.pdf"), names(listing));
        assertFalse(listing.more);
    }

    @Test
    public void anEmptyStorageGivesAnEmptyList() throws IOException {
        PhonePdfs.Listing listing = list();
        assertTrue(listing.files.isEmpty());
        assertFalse(listing.more);
    }

    @Test
    public void aStorageThatCannotBeReadIsAnError() {
        try {
            PhonePdfs.list(new File(storage, "not-there"), NO_TYPES, PhonePdfs.USUAL, ids);
            fail("Expected an IOException");
        } catch (IOException expected) {
            // The caller turns this into a sentence for the user.
        }
    }

    // The bounds

    @Test
    public void theUsualListHoldsFiveHundred() {
        assertEquals(500, PhonePdfs.USUAL.listed);
    }

    @Test
    public void keepsTheNewestWhenThereAreMoreThanTheListHolds() throws IOException {
        for (int i = 1; i <= 7; i++) {
            pdf("Download/" + i + ".pdf");
        }
        PhonePdfs.Listing listing = list(16, 100, 1000, 5);
        assertEquals(Arrays.asList("7.pdf", "6.pdf", "5.pdf", "4.pdf", "3.pdf"), names(listing));
        assertTrue(listing.more);
    }

    @Test
    public void aListThatIsExactlyFullHasNoMore() throws IOException {
        for (int i = 1; i <= 5; i++) {
            pdf("Download/" + i + ".pdf");
        }
        PhonePdfs.Listing listing = list(16, 100, 1000, 5);
        assertEquals(5, listing.files.size());
        assertFalse(listing.more);
    }

    @Test
    public void stopsAtTheDepthBoundAndSaysThereMayBeMore() throws IOException {
        pdf("top.pdf");
        pdf("one/first.pdf");
        pdf("one/two/second.pdf");
        pdf("one/two/three/third.pdf");

        PhonePdfs.Listing shallow = list(2, 100, 1000, 500);
        assertEquals(new HashSet<>(Arrays.asList("top.pdf", "first.pdf", "second.pdf")), new HashSet<>(names(shallow)));
        assertTrue(shallow.more);

        PhonePdfs.Listing deepEnough = list(3, 100, 1000, 500);
        assertEquals(4, deepEnough.files.size());
        assertFalse(deepEnough.more);
    }

    @Test
    public void stopsAtTheFolderBoundAndSearchesTheUpperLevelsFirst() throws IOException {
        pdf("a/deep/deeper/far.pdf");
        pdf("a/near.pdf");
        pdf("b/near.pdf");
        pdf("top.pdf");

        // Two folders may be opened below the top: a and b, whichever order the disk gives them in.
        PhonePdfs.Listing listing = list(16, 2, 1000, 500);
        assertEquals(Arrays.asList("top.pdf", "near.pdf", "near.pdf"), names(listing));
        assertTrue(listing.more);
    }

    @Test
    public void stopsAtTheEntryBoundAndSaysThereMayBeMore() throws IOException {
        for (int i = 1; i <= 20; i++) {
            pdf("Download/" + i + ".pdf");
        }
        PhonePdfs.Listing listing = list(16, 100, 10, 500);
        assertTrue(listing.files.size() < 20);
        assertTrue(listing.more);
    }

    // PDFs known by their type

    @Test
    public void aPdfKnownByTypeIsListedWhateverItsName() throws IOException {
        File unnamed = write(storage, "Download/statement", 99);
        PhonePdfs.Found found = only(listWith(Collections.singletonList(unnamed)));
        assertEquals("statement", found.name);
        assertEquals("Download", found.folder);
        assertEquals(99, found.size);
    }

    @Test
    public void aPdfFoundBothWaysIsListedOnce() throws IOException {
        File both = pdf("Download/both.pdf");
        assertEquals(1, listWith(Arrays.asList(both, both)).files.size());
    }

    @Test
    public void whatTheIndexSaysIsCheckedAgainstTheDiskAndTheRules() throws IOException {
        File outside = write(elsewhere, "outside", 10);
        File link = new File(storage, "Download/link");
        Files.createDirectories(link.getParentFile().toPath());
        Files.createSymbolicLink(link.toPath(), outside.toPath());
        Files.createSymbolicLink(new File(storage, "way-out").toPath(), elsewhere.toPath());
        Files.createDirectories(new File(storage, "Download/folder").toPath());

        List<File> claimed = Arrays.asList(
            new File(storage, "Download/deleted-long-ago"),
            outside,
            link,
            new File(storage, "way-out/outside"),
            new File(storage, "Download/../../elsewhere/outside"),
            new File(storage, "Download/folder"),
            write(storage, "Download/empty", 0),
            write(storage, ".hidden/doc", 10),
            write(storage, "Android/data/com.example/doc", 10),
            storage
        );
        PhonePdfs.Listing listing = listWith(claimed);
        assertEquals(Collections.emptyList(), names(listing));
    }

    // Ids

    @Test
    public void everyListedFileHasAnIdOfItsOwnThatOpensIt() throws IOException {
        pdf("a.pdf");
        pdf("Download/a.pdf");
        pdf("Download/b.pdf");

        Set<String> seen = new HashSet<>();
        for (PhonePdfs.Found found : list().files) {
            assertTrue(FileRules.isId(found.id));
            assertTrue(seen.add(found.id));
            PhonePdfs.Ticket ticket = ids.ticketOf(found.id);
            assertEquals(found.file, ticket.file);
            assertTrue(PhonePdfs.isStillListed(storage, ticket));
        }
        assertEquals(3, seen.size());
    }

    @Test
    public void nothingButAnIdThatAListingHandedOutOpensAFile() throws IOException {
        File listedPdf = pdf("Download/a.pdf");
        String id = only(list()).id;

        assertNull(ids.ticketOf(null));
        assertNull(ids.ticketOf(""));
        assertNull(ids.ticketOf(listedPdf.getPath()));
        assertNull(ids.ticketOf("Download/a.pdf"));
        assertNull(ids.ticketOf("../../data/data/app.redline.pdfstudio/files/secret"));
        assertNull(ids.ticketOf("0"));
        assertNull(ids.ticketOf("00000000000000000000000000000000"));
        assertNull(ids.ticketOf(id.toUpperCase()));
        assertNull(ids.ticketOf(id + "0"));
        assertNull(ids.ticketOf(" " + id));
    }

    @Test
    public void aFileKeepsItsIdFromOneListingToTheNext() throws IOException {
        pdf("Download/a.pdf");
        pdf("Download/b.pdf");
        PhonePdfs.Listing first = list();
        PhonePdfs.Listing second = list();

        assertEquals(first.files.get(0).id, second.files.get(0).id);
        assertEquals(first.files.get(1).id, second.files.get(1).id);
        assertNotEquals(first.files.get(0).id, first.files.get(1).id);
        assertEquals(2, ids.issued());
    }

    @Test
    public void anIdOfAnEarlierListingStillOpensItsFile() throws IOException {
        File old = pdf("Download/old.pdf");
        String id = only(list()).id;

        // The list has moved on: newer files have pushed this one off its end.
        pdf("Download/new.pdf");
        PhonePdfs.Listing later = list(16, 100, 1000, 1);
        assertEquals("new.pdf", only(later).name);

        PhonePdfs.Ticket ticket = ids.ticketOf(id);
        assertEquals(old, ticket.file);
        assertTrue(PhonePdfs.isStillListed(storage, ticket));
    }

    @Test
    public void aFileThatComesBackUnderItsOldNameHasItsOldId() throws IOException {
        File pdf = pdf("Download/a.pdf");
        String id = only(list()).id;
        assertTrue(pdf.delete());
        assertTrue(list().files.isEmpty());
        pdf("Download/a.pdf");
        assertEquals(id, only(list()).id);
    }

    @Test
    public void filesBeyondTheEndOfTheListGetNoId() throws IOException {
        pdf("Download/old.pdf");
        pdf("Download/new.pdf");
        PhonePdfs.Listing listing = list(16, 100, 1000, 1);
        assertEquals("new.pdf", only(listing).name);
        assertEquals(1, ids.issued());
    }

    @Test
    public void anIdMeansNothingToAnAppThatDidNotHandItOut() throws IOException {
        pdf("Download/a.pdf");
        String id = only(list()).id;
        // After a restart the app has handed out nothing yet.
        PhonePdfs.Ids afterRestart = new PhonePdfs.Ids();
        assertNull(afterRestart.ticketOf(id));
        assertEquals(0, afterRestart.issued());
    }

    @Test
    public void aTicketRemembersThatItsFileIsAPdfByTypeOnceThatIsKnown() throws IOException {
        File unnamed = write(storage, "Download/statement", 99);
        String id = ids.idOf(unnamed, false);
        assertFalse(ids.ticketOf(id).byType);
        assertEquals(id, ids.idOf(unnamed, true));
        assertTrue(ids.ticketOf(id).byType);
        // And does not forget it when a later search finds the file by another way.
        assertEquals(id, ids.idOf(unnamed, false));
        assertTrue(ids.ticketOf(id).byType);
        assertEquals(1, ids.issued());
    }

    // Opening a listed file later

    @Test
    public void anIdOpensItsFileOnlyWhileTheFileIsStillThere() throws IOException {
        File pdf = pdf("Download/a.pdf");
        PhonePdfs.Ticket ticket = ids.ticketOf(only(list()).id);
        assertTrue(PhonePdfs.isStillListed(storage, ticket));

        assertTrue(pdf.delete());
        assertFalse(PhonePdfs.isStillListed(storage, ticket));

        // Swapped for a link to a file elsewhere, or for a folder, after it was listed.
        File outside = write(elsewhere, "outside.pdf", 10);
        Files.createSymbolicLink(pdf.toPath(), outside.toPath());
        assertFalse(PhonePdfs.isStillListed(storage, ticket));
        assertTrue(pdf.delete());
        assertTrue(pdf.mkdir());
        assertFalse(PhonePdfs.isStillListed(storage, ticket));

        // Back as a file, the old id is good again.
        assertTrue(pdf.delete());
        pdf("Download/a.pdf");
        assertTrue(PhonePdfs.isStillListed(storage, ticket));
    }

    @Test
    public void anIdDoesNotOpenAFileReachedThroughALinkOutOfTheStorage() throws IOException {
        File pdf = pdf("Docs/a.pdf");
        PhonePdfs.Ticket ticket = ids.ticketOf(only(list()).id);

        // The folder is swapped for a link to a folder elsewhere that holds a file of the same name.
        assertTrue(pdf.delete());
        assertTrue(pdf.getParentFile().delete());
        File outside = write(elsewhere, "docs/a.pdf", 10);
        Files.createSymbolicLink(pdf.getParentFile().toPath(), outside.getParentFile().toPath());
        assertTrue(pdf.isFile());
        assertFalse(PhonePdfs.isStillListed(storage, ticket));
    }

    @Test
    public void aTicketIsHeldToTheRulesOfTheListEachTimeItIsUsed() throws IOException {
        // No search hands out tickets like these. The rules hold all the same, whoever made the ticket.
        String[] places = {
            "Android/data/com.example/files/a.pdf",
            "Android/obb/com.example/a.pdf",
            ".hidden/a.pdf",
            "Download/.a.pdf",
            "Download/notes.txt"
        };
        for (String place : places) {
            File file = write(storage, place, 10);
            assertFalse(place, PhonePdfs.isStillListed(storage, ids.ticketOf(ids.idOf(file, false))));
        }
        File outside = write(elsewhere, "a.pdf", 10);
        assertFalse(PhonePdfs.isStillListed(storage, ids.ticketOf(ids.idOf(outside, false))));
        assertFalse(PhonePdfs.isStillListed(storage, ids.ticketOf(ids.idOf(new File(storage, "Download/../../elsewhere/a.pdf"), false))));
        assertFalse(PhonePdfs.isStillListed(storage, ids.ticketOf(ids.idOf(storage, false))));
    }

    @Test
    public void aPdfByTypeNeedsNoPdfNameToBeOpenedButAnyOtherFileDoes() throws IOException {
        File unnamed = write(storage, "Download/statement", 99);
        PhonePdfs.Ticket byType = ids.ticketOf(only(listWith(Collections.singletonList(unnamed))).id);
        assertTrue(byType.byType);
        assertTrue(PhonePdfs.isStillListed(storage, byType));

        File other = write(storage, "Download/other", 99);
        assertFalse(PhonePdfs.isStillListed(storage, ids.ticketOf(ids.idOf(other, false))));
    }

    @Test
    public void aFileBelowAFolderIsAFileOfItsOwnNotALink() throws IOException {
        File pdf = pdf("Download/a.pdf");
        assertTrue(PhonePdfs.isFileBelow(storage, pdf));
        File outside = write(elsewhere, "docs/outside.pdf", 10);
        assertFalse(PhonePdfs.isFileBelow(storage, outside));
        Files.createSymbolicLink(new File(storage, "link.pdf").toPath(), outside.toPath());
        assertFalse(PhonePdfs.isFileBelow(storage, new File(storage, "link.pdf")));
        assertFalse(PhonePdfs.isFileBelow(storage, new File(storage, "Download")));
        assertFalse(PhonePdfs.isFileBelow(storage, new File(storage, "Download/missing.pdf")));
    }

    // Links inside the storage

    @Test
    public void aLinkToAPlaceTheListLeavesOutOpensNothing() throws IOException {
        File inAppData = write(storage, "Android/data/com.example/files/a.pdf", 10);
        File inHidden = write(storage, ".secret/b.pdf", 10);
        Files.createSymbolicLink(new File(storage, "Docs").toPath(), inAppData.getParentFile().toPath());
        Files.createSymbolicLink(new File(storage, "Notes").toPath(), inHidden.getParentFile().toPath());
        File viaDocs = new File(storage, "Docs/a.pdf");
        File viaNotes = new File(storage, "Notes/b.pdf");
        assertTrue(viaDocs.isFile());
        assertTrue(viaNotes.isFile());

        // The walk passes links by. The index may still name the files by the way through the link.
        assertEquals(Collections.emptyList(), names(list()));
        assertEquals(Collections.emptyList(), names(listWith(Arrays.asList(viaDocs, viaNotes))));
        // And a ticket made before the folder was swapped for the link opens nothing.
        assertFalse(PhonePdfs.isStillListed(storage, ids.ticketOf(ids.idOf(viaDocs, false))));
        assertFalse(PhonePdfs.isStillListed(storage, ids.ticketOf(ids.idOf(viaNotes, true))));

        // A link to an ordinary folder of the storage is not what this is about: the file there is listed under its own name.
        File plain = pdf("Download/c.pdf");
        Files.createSymbolicLink(new File(storage, "Shortcut").toPath(), plain.getParentFile().toPath());
        assertTrue(PhonePdfs.leadsToAListedPlace(storage, new File(storage, "Shortcut/c.pdf")));
        assertEquals(Collections.singletonList("c.pdf"), names(list()));
    }

    @Test
    public void readingAListedFileDoesNotFollowALinkPutInItsPlace() throws IOException {
        File pdf = write(storage, "Download/a.pdf", 10);
        try (InputStream in = PhonePdfs.read(pdf)) {
            assertEquals(10, in.readAllBytes().length);
        }

        // Between the check and the read, the file is swapped for a link to a file elsewhere.
        File secret = write(elsewhere, "secret.bin", 99);
        assertTrue(pdf.delete());
        Files.createSymbolicLink(pdf.toPath(), secret.toPath());
        assertTrue(pdf.isFile());
        try (InputStream in = PhonePdfs.read(pdf)) {
            fail("Read " + in.readAllBytes().length + " bytes through a link");
        } catch (IOException expected) {
            // Refused by the system in the step that opens the file.
        }
        try (InputStream in = PhonePdfs.read(new File(storage, "Download/missing.pdf"))) {
            fail("Opened a file that is not there");
        } catch (IOException expected) {
            // Nothing to read.
        }
    }

    // How many ids are kept

    @Test
    public void filesLongNotListedAreForgottenSoTheIdsCannotGrowWithoutEnd() throws IOException {
        PhonePdfs.Ids few = new PhonePdfs.Ids(4);
        PhonePdfs.Limits two = new PhonePdfs.Limits(16, 100, 1000, 2);
        String firstId = null;
        // A phone whose PDFs come and go: each look finds two files that were not there before.
        for (int round = 0; round < 50; round++) {
            File a = pdf("Download/a" + round + ".pdf");
            File b = pdf("Download/b" + round + ".pdf");
            PhonePdfs.Listing listing = PhonePdfs.list(storage, NO_TYPES, two, few);
            assertEquals(Arrays.asList(b.getName(), a.getName()), names(listing));
            // Every id of the list just made opens its file.
            for (PhonePdfs.Found found : listing.files) {
                assertEquals(found.file, few.ticketOf(found.id).file);
            }
            if (round == 0) {
                firstId = listing.files.get(0).id;
            }
            if (round == 1) {
                // The list before this one is still good: a row tapped while the new list was on its way opens.
                assertEquals("b0.pdf", few.ticketOf(firstId).file.getName());
            }
            assertTrue(few.issued() <= 4);
        }
        assertEquals(4, few.issued());
        assertNull(few.ticketOf(firstId));
    }

    @Test
    public void aFileThatIsListedAgainAndAgainIsNeverForgotten() throws IOException {
        PhonePdfs.Ids few = new PhonePdfs.Ids(3);
        File kept = pdf("Download/kept.pdf");
        String id = few.idOf(kept, false);
        for (int i = 0; i < 20; i++) {
            few.idOf(new File(storage, "Download/passing" + i + ".pdf"), false);
            assertEquals(id, few.idOf(kept, false));
        }
        assertEquals(kept, few.ticketOf(id).file);
        assertEquals(3, few.issued());
    }

    @Test
    public void theUsualNumberOfIdsHoldsSeveralFullLists() {
        assertTrue(PhonePdfs.Ids.USUALLY_KEPT >= 4 * PhonePdfs.USUAL.listed);
    }
}
