// Physical size of a document on paper: where each photo goes on the page (and so its ppi).
// 'card' = an ID-1 card at its real size, 85.6 × 54 mm; 'page' = fitted on an A4 page (190 × 277 mm
// inside the margins). A photo can't tell the real size of the object (a sheet cropped by the
// scanner can have the shape of a card), so the shape alone never decides: see effectivePrintFormat.

import type { Category } from '@/db/types';

export const MM_PER_INCH = 25.4;

export const A4_MM = { width: 210, height: 297 };
export const PAGE_MARGIN_MM = 10;
export const FACE_GAP_MM = 10; // space between front and back on the same page
export const CARD_MM = { width: 85.6, height: 54 };

export type PrintFormat = 'card' | 'page';

type CategoryKey = Pick<Category, 'builtinKey'>;

// Built-in categories keep their key (original icon) after any rename or new icon
const DOCUMENTS_KEY = 'person.text.rectangle'; // Documenti
const CARDS_KEY = 'creditcard'; // Tessere e card

// The only categories where the format can be chosen ("Formato" in Invia)
export function canChoosePrintFormat(category: CategoryKey | null | undefined): boolean {
  return category?.builtinKey === DOCUMENTS_KEY || category?.builtinKey === CARDS_KEY;
}

// ±5 % around 85.6 / 54, long side over short side (1.506–1.664)
const ID1_RATIO = CARD_MM.width / CARD_MM.height;
const PAIR_TOLERANCE = 0.05;

export function isCardRatio(aspect: number): boolean {
  if (!(aspect > 0)) return false;
  const ratio = aspect >= 1 ? aspect : 1 / aspect;
  return ratio >= ID1_RATIO * (1 - PAIR_TOLERANCE) && ratio <= ID1_RATIO * (1 + PAIR_TOLERANCE);
}

// The format of a document, one decision for all its photos: the user's choice if stored, else
//  - Tessere e card: 'card'
//  - Documenti: 'card' only for exactly 2 photos both card-shaped (front and back of an ID);
//    one photo, 3 or more, or any other shape: 'page'
//  - any other category: always 'page' (a stored choice is ignored there)
// `aspects`: width / height of each photo, as shown (upright).
export function effectivePrintFormat(category: CategoryKey, aspects: number[], stored: PrintFormat | null): PrintFormat {
  if (!canChoosePrintFormat(category)) return 'page';
  if (stored) return stored;
  if (category.builtinKey === CARDS_KEY) return 'card';
  return aspects.length === 2 && aspects.every(isCardRatio) ? 'card' : 'page';
}

// "Aggiungi retro" instead of "Aggiungi pagina" after the first photo: the second one will be the
// back if the document is a card (chosen, Tessere e card, or in Documenti a card-shaped first photo)
export function expectsBack(category: CategoryKey | null | undefined, firstAspect: number | undefined, stored: PrintFormat | null): boolean {
  if (!category || !canChoosePrintFormat(category)) return false;
  if (stored) return stored === 'card';
  if (category.builtinKey === CARDS_KEY) return true;
  return firstAspect === undefined || isCardRatio(firstAspect);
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
