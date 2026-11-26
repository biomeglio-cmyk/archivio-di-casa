import { ImageManipulator } from 'expo-image-manipulator';

export type ImageSize = { width: number; height: number };

// Original pixel sizes, read once per file
const sizes = new Map<string, ImageSize>();

export async function imageSize(uri: string): Promise<ImageSize> {
  const cached = sizes.get(uri);
  if (cached) return cached;
  const image = await ImageManipulator.manipulate(uri).renderAsync();
  const size = { width: image.width, height: image.height };
  sizes.set(uri, size);
  return size;
}
