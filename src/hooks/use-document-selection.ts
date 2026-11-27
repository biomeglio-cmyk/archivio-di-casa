import { useState } from 'react';

import { useAndroidBack } from '@/hooks/use-android-back';

// "Seleziona" mode of a document list: which documents are ticked. Android back leaves the mode
// first (like Annulla), and only then the screen.
export function useDocumentSelection() {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  useAndroidBack(selecting, () => {
    setSelecting(false);
    setSelected(new Set());
    return true;
  });

  return {
    selecting,
    selected,
    start: () => setSelecting(true),
    cancel: () => {
      setSelecting(false);
      setSelected(new Set());
    },
    toggle: (id: number) =>
      setSelected((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
  };
}
