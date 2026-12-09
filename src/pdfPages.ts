import type { PDFDocumentProxy } from 'pdfjs-dist';

/** Loaded on demand so the PDF renderer stays out of the main bundle. */
async function pdfjs() {
  const [library, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  library.GlobalWorkerOptions.workerSrc = worker.default;
  return library;
}

export type OpenPdf = { document: PDFDocumentProxy; close: () => Promise<void> };

export async function openPdf(file: File): Promise<OpenPdf> {
  const { getDocument } = await pdfjs();
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), enableXfa: false });
  try {
    return { document: await task.promise, close: () => task.destroy() };
  } catch (error) {
    void task.destroy();
    throw new Error(
      (error as Error).name === 'PasswordException'
        ? 'This PDF is password protected. Export the page as an image instead.'
        : 'This PDF could not be opened.',
    );
  }
}

/** Renders one page on white so its longest side is about `maxSide` pixels. */
export async function renderPdfPage(
  document: PDFDocumentProxy,
  pageNumber: number,
  maxSide: number,
) {
  const page = await document.getPage(pageNumber);
  try {
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({
      scale: Math.min(8, maxSide / Math.max(natural.width, natural.height)),
    });
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvas, viewport, background: '#ffffff' }).promise;
    return canvas;
  } finally {
    page.cleanup();
  }
}
