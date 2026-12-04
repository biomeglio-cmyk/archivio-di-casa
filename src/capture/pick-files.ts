import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { Alert, Linking } from 'react-native';

import { t } from '@/i18n';
import { chooseAction } from '@/utils/action-sheet';
import { pagesToFiles, type PendingFile } from '@/storage/pending-files';
import { systemScreen } from '@/security/system-screen';

// "Scegli dalle foto": any number of images, as pages in the order they were tapped
// (1 = front, 2 = back, then only the page number). Returns null if the user cancels.
export async function pickPhotos(): Promise<PendingFile[] | null> {
  const result = await systemScreen(() => ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: true,
    selectionLimit: 0, // no limit
    orderedSelection: true, // numbers the photos 1, 2, 3… in the order they are tapped
    quality: 0.85, // below 1 iOS also converts HEIC photos to JPEG
  }));
  if (result.canceled || result.assets.length === 0) return null;

  return pagesToFiles(result.assets.map((asset) => asset.uri));
}

// "Importa file": one PDF from the Files app (iCloud Drive, Downloads…)
export async function pickPdf(): Promise<PendingFile[] | null> {
  const result = await systemScreen(() => DocumentPicker.getDocumentAsync({
    type: 'application/pdf',
    copyToCacheDirectory: true, // we get a local copy we are allowed to read
    multiple: false,
  }));
  if (result.canceled || result.assets.length === 0) return null;

  const asset = result.assets[0];
  return [{ uri: asset.uri, kind: 'pdf', side: null, name: asset.name }];
}

// Person photo: our choice sheet (take / choose / remove), then the system square crop.
// Returns the URI of the square photo, 'remove', or null if cancelled.
export async function pickPersonPhoto(hasPhoto: boolean): Promise<string | 'remove' | null> {
  const options = [
    t('pickFiles.takePhoto'),
    t('pickFiles.choosePhoto'),
    ...(hasPhoto ? [t('pickFiles.removePhoto')] : []),
  ];
  const index = await chooseAction(t('pickFiles.personPhoto'), options, { destructive: hasPhoto ? 2 : undefined });

  if (index === 0) {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      // Denied (now or for good): say why nothing opens, and where to allow it when it can't be asked again
      Alert.alert(t('cameraCapture.permissionTitle'), t('cameraCapture.permissionText'), [
        { text: permission.canAskAgain ? t('common.ok') : t('common.cancel'), style: 'cancel' },
        ...(permission.canAskAgain
          ? []
          : [{ text: t('cameraCapture.openSettings'), onPress: () => void Linking.openSettings() }]),
      ]);
      return null;
    }
    // allowsEditing shows the system crop screen (square on iOS; `aspect` makes it square on Android)
    const result = await systemScreen(() => ImagePicker.launchCameraAsync({ allowsEditing: true, aspect: [1, 1], quality: 0.85 }));
    return result.canceled ? null : result.assets[0].uri;
  }
  if (index === 1) {
    const result = await systemScreen(() => ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.85,
    }));
    return result.canceled ? null : result.assets[0].uri;
  }
  if (hasPhoto && index === 2) return 'remove';
  return null;
}

// One photo from the library, any use (cards: front or barcode). null if cancelled.
export async function pickImageUri(): Promise<string | null> {
  const result = await systemScreen(() => ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: false,
    quality: 0.92, // a card or its code from the library: as sharp as the camera crops
  }));
  return result.canceled || result.assets.length === 0 ? null : result.assets[0].uri;
}
