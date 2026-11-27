import { useEffect, useState } from 'react';

import { imageSize } from '@/send/images';

// Width / height of each image (as shown, upright), read once per file (imageSize caches them).
// undefined until they are known for exactly these uris; an unreadable image gives NaN.
export function useImageAspects(uris: string[]): number[] | undefined {
  const key = JSON.stringify(uris);
  const [state, setState] = useState<{ key: string; aspects: number[] } | null>(null);
  useEffect(() => {
    const list = JSON.parse(key) as string[];
    if (list.length === 0) return;
    let active = true;
    Promise.all(list.map((uri) => imageSize(uri).then((size) => size.width / size.height, () => Number.NaN))).then(
      (aspects) => active && setState({ key, aspects }),
    );
    return () => {
      active = false;
    };
  }, [key]);
  return state?.key === key ? state.aspects : undefined;
}
