import { Platform } from 'react-native';

// Android: the system screens the app itself opens (document scanner, photo and file pickers,
// share sheet, print, mail, folder picker, the camera of a person's photo) pause the app's
// activity, which AppState reports as "background". The app lock (components/app-lock.tsx) must
// not take those for leaving the app: no cover flashing behind them, no new unlock on return.
// Leaving the app for real (Home, recent apps) keeps the 60-second rule. iOS: nothing changes
// (those screens run inside the app there).
//
//   const result = await systemScreen(() => ImagePicker.launchImageLibraryAsync(…));

let open = 0;
let openedAt: number | null = null;
// The app's "active" event can arrive a moment after the screen's answer: the mark stays a little
const AFTER_MS = 1500;

export async function systemScreen<T>(show: () => Promise<T>): Promise<T> {
  if (Platform.OS !== 'android') return show();
  if (open === 0) openedAt = Date.now();
  open++;
  try {
    return await show();
  } finally {
    setTimeout(() => {
      open--;
      if (open === 0) openedAt = null;
    }, AFTER_MS);
  }
}

// Since when one of those screens is open (null when none is)
export function systemScreenOpenSince(): number | null {
  return open > 0 ? openedAt : null;
}
