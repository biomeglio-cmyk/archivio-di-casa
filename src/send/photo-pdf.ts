import { PDFDocument, PDFName, PDFRawStream, PDFDict, PDFRef } from 'pdf-lib';

import { jpegInfo } from '@/pdf/pdf-optimize';
import { A4_MM, FACE_GAP_MM, MM_PER_INCH } from '@/send/physical-size';

// Scans and photos made in the app as ONE PDF at full quality, with pdf-lib: the stored JPEGs
// go in as they are (no re-encoding), each at its printed size on an A4 page (an ID or a card at
// its real size, front and back on one page when chosen), centered. Then the same engine as for
// imported PDFs (pdf/pdf-optimize.ts) makes it fit a limit: the ppi of each photo comes from that
// printed size. Pure pdf-lib (tested in node).

export type PhotoFace = { jpeg: Uint8Array; widthMm: number; heightMm: number };
export type PhotoPage = { faces: PhotoFace[] };

const PT_PER_MM = 72 / MM_PER_INCH;
const PAGE = { width: A4_MM.width * PT_PER_MM, height: A4_MM.height * PT_PER_MM };

export async function buildPhotoPdf(pages: PhotoPage[], title?: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  if (title) pdf.setTitle(title);
  pdf.setCreator('Sottomano');
  for (const page of pages) {
    const out = pdf.addPage([PAGE.width, PAGE.height]);
    const gap = FACE_GAP_MM * PT_PER_MM;
    const total = page.faces.reduce((sum, face) => sum + face.heightMm * PT_PER_MM, 0) + gap * (page.faces.length - 1);
    let top = (PAGE.height + total) / 2; // the faces stacked, the block centered on the page
    for (const face of page.faces) {
      const image = await pdf.embedJpg(face.jpeg);
      const width = face.widthMm * PT_PER_MM;
      const height = face.heightMm * PT_PER_MM;
      top -= height;
      out.drawImage(image, { x: (PAGE.width - width) / 2, y: top, width, height });
      top -= gap;
    }
  }
  return pdf.save({ useObjectStreams: true });
}

// The JPEG drawn on each page, in page order (the "Foto" tab: one photo per page)
export async function jpegsOfPages(bytes: Uint8Array): Promise<Uint8Array[]> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const out: Uint8Array[] = [];
  for (const page of pdf.getPages()) {
    const xobjects = page.node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    let found: Uint8Array | null = null;
    for (const [, value] of xobjects?.entries() ?? []) {
      const stream = value instanceof PDFRef ? pdf.context.lookup(value) : value;
      if (stream instanceof PDFRawStream && stream.dict.lookup(PDFName.of('Filter')) === PDFName.of('DCTDecode')) {
        found = stream.contents;
        break;
      }
    }
    if (!found) throw new Error('page without a photo');
    out.push(found);
  }
  return out;
}

// Size and EXIF orientation of a JPEG (in pdf/pdf-optimize.ts, which needs it too)
export { jpegInfo };
