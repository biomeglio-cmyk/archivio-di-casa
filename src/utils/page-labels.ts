import type { Category } from '@/db/types';
import { t } from '@/i18n';
import { printFormatFor, printFormatForFaces } from '@/send/physical-size';

type CategoryKind = Pick<Category, 'builtinKey'> | null | undefined;

// One rule for the whole app (new document, detail, Modifica, Invia), the same as the layout of
// the PDF (send/physical-size.ts): "Fronte"/"Retro" only for an ID or a card (Documenti, Tessere e
// card) with exactly 2 photos that have the shape of a card. Everything else is just pages: a
// 2-page A4 scan in Documenti is "Pagina 1 / Pagina 2". `aspects` (width / height of each photo):
// when they are not known yet (a new empty document), the category decides as before.
export function usesFrontBack(category: CategoryKind, imageCount: number, aspects?: number[]): boolean {
  if (!category || imageCount !== 2) return false;
  if (aspects && aspects.length === imageCount) return printFormatForFaces(category, aspects) === 'card';
  return printFormatFor(category) === 'card';
}

// Label of the photo at `index` (0-based, in page order): null when there is only one photo
export function pageLabel(index: number, imageCount: number, frontBack: boolean): string | null {
  if (imageCount <= 1) return null;
  if (frontBack) return index === 0 ? t('pageLabels.front') : t('pageLabels.back');
  return t('pageLabels.page', { number: index + 1 });
}
