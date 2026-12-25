package app.redline.pdfstudio;

import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintDocumentInfo;
import com.getcapacitor.Logger;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Gives one finished PDF from the app's cache to Android's print dialog. The file is a PDF already, so there
 * is nothing to lay out: whatever paper the user picks, the dialog gets the same bytes and fits them itself.
 * Android calls every method here on the main thread.
 */
final class PdfPrintAdapter extends PrintDocumentAdapter {

    private final File file;
    private final int pages;
    private final Runnable whenOver;

    /**
     * @param file the PDF to print
     * @param pages how many pages it has, or 0 when that is not known
     * @param whenOver run once when the print dialog has what it needs or was closed, to clear the file away
     */
    PdfPrintAdapter(File file, int pages, Runnable whenOver) {
        this.file = file;
        this.pages = pages;
        this.whenOver = whenOver;
    }

    @Override
    public void onLayout(
        PrintAttributes oldAttributes,
        PrintAttributes newAttributes,
        CancellationSignal cancellationSignal,
        LayoutResultCallback callback,
        Bundle extras
    ) {
        if (cancellationSignal.isCanceled()) {
            callback.onLayoutCancelled();
            return;
        }
        try {
            // The name is what "Save as PDF" in the print dialog suggests for the new file.
            PrintDocumentInfo info = new PrintDocumentInfo.Builder(file.getName())
                .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                .setPageCount(pages > 0 ? pages : PrintDocumentInfo.PAGE_COUNT_UNKNOWN)
                .build();
            // Other paper or margins do not change a byte of the file, so it is only asked for again when
            // the dialog does not have it yet.
            callback.onLayoutFinished(info, !newAttributes.equals(oldAttributes));
        } catch (RuntimeException e) {
            Logger.error(TempFiles.LOG_TAG, "Could not describe the document to the print dialog", e);
            callback.onLayoutFailed(RedlineFilesPlugin.sentence("The document could not be prepared for printing", e));
        }
    }

    @Override
    public void onWrite(PageRange[] pageRanges, ParcelFileDescriptor destination, CancellationSignal cancellationSignal, WriteResultCallback callback) {
        // A document of many megabytes takes a while to copy, and this is the thread that draws the screen.
        // Android closes the destination itself once one of the callback's methods has been called.
        try {
            TempFiles.WORKER.execute(() -> write(destination, cancellationSignal, callback));
        } catch (RuntimeException e) {
            callback.onWriteFailed(RedlineFilesPlugin.sentence("The file could not be given to the printer", e));
        }
    }

    private void write(ParcelFileDescriptor destination, CancellationSignal cancellationSignal, WriteResultCallback callback) {
        try (InputStream in = new FileInputStream(file); OutputStream out = new FileOutputStream(destination.getFileDescriptor())) {
            if (PrintRules.copy(in, out, cancellationSignal::isCanceled)) {
                // The whole file every time: which of its pages are printed is the dialog's business.
                callback.onWriteFinished(new PageRange[] { PageRange.ALL_PAGES });
            } else {
                callback.onWriteCancelled();
            }
        } catch (IOException | RuntimeException e) {
            Logger.error(TempFiles.LOG_TAG, "Could not copy the document to the print dialog", e);
            callback.onWriteFailed(RedlineFilesPlugin.sentence("The file could not be given to the printer", e));
        }
    }

    /** The dialog was closed, or the job went to the printer with a copy of its own. Either way the file has done its part. */
    @Override
    public void onFinish() {
        whenOver.run();
    }
}
