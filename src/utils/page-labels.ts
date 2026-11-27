import type { Category } from '@/db/types';
import { t } from '@/i18n';
import { canChoosePrintFormat, effectivePrintFormat, type PrintFormat } from '@/send/physical-size';

type CategoryKind = Pick<Category, 'builtinKey'> | null | undefined;

// One rule for the whole app (new document, detail, Modifica, Invia), the same as the layout of
// the PDF: "Fronte"/"Retro" only when the document's effective format is 'card' (Documenti, Tessere
// e card: send/physical-size.ts effectivePrintFormat, the user's choice first) and it has exactly
// 2 photos. Everything else is just pages: a 2-page A4 scan in Documenti is "Pagina 1 / Pagina 2".
// `aspects` (width / height of each photo): until they are known, the stored choice or else the
// category decides, as before.
export function usesFrontBack(
  category: CategoryKind,
  imageCount: number,
  aspects?: number[],
  stored: PrintFormat | null = null,
): boolean {
  if (!category || imageCount !== 2 || !canChoosePrintFormat(category)) return false;
  if (aspects && aspects.length === imageCount) return effectivePrintFormat(category, aspects, stored) === 'card';
  return stored ? stored === 'card' : true;
}

// Label of the photo at `index` (0-based, in page order): null when there is only one photo
export function pageLabel(index: number, imageCount: number, frontBack: boolean): string | null {
  if (imageCount <= 1) return null;
  if (frontBack) return index === 0 ? t('pageLabels.front') : t('pageLabels.back');
  return t('pageLabels.page', { number: index + 1 });
}
