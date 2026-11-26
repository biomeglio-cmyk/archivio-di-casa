import { router } from 'expo-router';
import { useEffect } from 'react';

// A transparent confirmation route (Cancella documento / categoria / persona) whose item is no
// longer there (a second one opened by a double tap, already confirmed in the first; or the query
// failed): it closes itself instead of staying as an invisible layer that takes every touch
export function useCloseWhenMissing(item: unknown, error: Error | undefined): void {
  const missing = item === null || error !== undefined;
  useEffect(() => {
    if (missing && router.canGoBack()) router.back();
  }, [missing]);
}
