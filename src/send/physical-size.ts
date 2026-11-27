// Physical size of a document on paper: where each photo goes on the page (and so its ppi).
// ID-1 cards are 85.6 × 54 mm; everything else is placed on an A4 page. A document is laid out
// as a card only when its category is card-like (Documenti, Tessere e card) AND its photos have
// the shape of a card (printFormatForFaces): an A4 sheet scanned into Documenti is an A4 page.

import type { Category } from '@/db/types';

export const MM_PER_INCH = 25.4;

export const A4_MM = { width: 210, height: 297 };
export const PAGE_MARGIN_MM = 10;
export const FACE_GAP_MM = 10; // space between front and back on the same page
export const CARD_MM = { width: 85.6, height: 54 };

export type PrintFormat = 'card' | 'a4';

// Built-in categories keep their key (original icon) after any rename or new icon
const CARD_KEYS = new Set(['person.text.rectangle', 'creditcard']);

// The category alone, for the callers that don't know the photos (a new empty document)
export function printFormatFor(category: Pick<Category, 'builtinKey'>): PrintFormat {
  return category.builtinKey !== null && CARD_KEYS.has(category.builtinKey) ? 'card' : 'a4';
}

// The shape of an ID-1 card (85.6 × 54), either way round, within ±8.5 % (a slightly loose crop)
const ID1_RATIO = CARD_MM.width / CARD_MM.height;
const CARD_SHAPE_TOLERANCE = 0.085;

export function isCardShape(aspect: number): boolean {
  if (!(aspect > 0)) return false;
  const ratio = aspect >= 1 ? aspect : 1 / aspect;
  return ratio >= ID1_RATIO * (1 - CARD_SHAPE_TOLERANCE) && ratio <= ID1_RATIO * (1 + CARD_SHAPE_TOLERANCE);
}

// One decision per document (front and back are always treated alike): 'card' only for a
// card-like category whose every photo has the shape of a card; anything else is A4 pages.
// `aspects`: width / height of each photo, as shown (upright).
export function printFormatForFaces(category: Pick<Category, 'builtinKey'>, aspects: number[]): PrintFormat {
  return printFormatFor(category) === 'card' && aspects.length > 0 && aspects.every(isCardShape) ? 'card' : 'a4';
}

// Box available for one face, in mm. On a shared A4 page each face gets half of the height. A
// card is boxed the way the photo is turned: 85.6 × 54 lying, 54 × 85.6 upright (never shrunk).
function faceBox(format: PrintFormat, sharedPage: boolean, aspect: number) {
  if (format === 'card') return aspect >= 1 ? CARD_MM : { width: CARD_MM.height, height: CARD_MM.width };
  const width = A4_MM.width - PAGE_MARGIN_MM * 2;
  const fullHeight = A4_MM.height - PAGE_MARGIN_MM * 2;
  return { width, height: sharedPage ? (fullHeight - FACE_GAP_MM) / 2 : fullHeight };
}

// Printed size in mm of an image with this aspect ratio (width / height), fitted in its box
export function printedSizeMm(format: PrintFormat, aspect: number, sharedPage: boolean) {
  const box = faceBox(format, sharedPage, aspect);
  const width = Math.min(box.width, box.height * aspect);
  return { width, height: width / aspect };
}
