import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import { jpegInfo } from '@/send/photo-pdf';

export type LoadedJpeg = { jpeg: Uint8Array; width: number; height: number };

// A stored photo as JPEG bytes for a PDF, at full quality: the file itself when it is an upright
// JPEG (scans and photos made in the app); otherwise (HEIC, PNG, a JPEG turned by EXIF) drawn
// upright once and saved as JPEG at 0.92
export async function loadJpeg(uri: string): Promise<LoadedJpeg> {
  const bytes = await new File(uri).bytes();
  const info = jpegInfo(bytes);
  if (info && info.orientation <= 1 && info.width > 0 && info.height > 0) {
    return { jpeg: bytes, width: info.width, height: info.height };
  }
  const image = await ImageManipulator.manipulate(uri).renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.92 });
  const file = new File(saved.uri);
  const jpeg = await file.bytes();
  try {
    file.delete();
  } catch {
    // the cache is cleared by the system anyway
  }
  return { jpeg, width: saved.width, height: saved.height };
}
