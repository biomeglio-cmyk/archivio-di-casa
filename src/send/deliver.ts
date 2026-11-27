import * as Clipboard from 'expo-clipboard';
import { Directory, File } from 'expo-file-system';
import * as MailComposer from 'expo-mail-composer';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { Alert, Platform, Share } from 'react-native';

import { t } from '@/i18n';
import type { PreparedFile } from '@/send/prepare';
import { systemScreen } from '@/security/system-screen';

function typeOf(file: PreparedFile) {
  return file.name.endsWith('.pdf')
    ? { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' }
    : { mimeType: 'image/jpeg', UTI: 'public.jpeg' };
}

// iOS share sheet (WhatsApp, Mail, Messaggi, AirDrop…). It takes one file at a time in Expo Go,
// so two JPEGs open it twice; if the first one is dismissed, the second is not shown.
// With a message (the note of the document), the React Native sheet carries it next to the file.
export async function shareFiles(files: PreparedFile[], title: string, message: string | null = null): Promise<void> {
  if (Platform.OS === 'android') {
    await shareFilesAndroid(files, title, message);
    return;
  }
  if (files.length === 1 && message) {
    await systemScreen(() => Share.share({ url: files[0].uri, message, title }));
    return;
  }
  if (files.length === 1) {
    await systemScreen(() => Sharing.shareAsync(files[0].uri, { ...typeOf(files[0]), dialogTitle: title }));
    return;
  }
  for (const file of files) {
    const result = await systemScreen(() => Share.share({ url: file.uri, title: file.name }));
    if (result.action === Share.dismissedAction) return;
  }
}

// A resolved Alert: true for the second button, false for the first or a tap outside
function ask(title: string, message: string, buttons: [string, string] | [string]): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      buttons.map((text, index) => ({ text, onPress: () => resolve(index === 1 || buttons.length === 1) })),
      { cancelable: true, onDismiss: () => resolve(buttons.length === 1) },
    );
  });
}

// Android: React Native's Share drops `url` there, and expo-sharing sends one file per sheet with
// no text. So the note is copied first (the user pastes it into the message), then each file gets
// its own sheet; between two sheets the user is asked whether to go on, because Android doesn't
// tell the app whether a sheet was dismissed. A single file (the usual case) is one sheet.
async function shareFilesAndroid(files: PreparedFile[], title: string, message: string | null): Promise<void> {
  if (message) {
    await Clipboard.setStringAsync(message);
    await ask(t('send.shareAndroid.noteCopiedTitle'), t('send.shareAndroid.noteCopiedMessage'), [t('common.ok')]);
  }
  for (const [index, file] of files.entries()) {
    if (index > 0) {
      const next = await ask(
        t('send.shareAndroid.nextTitle'),
        t('send.shareAndroid.nextMessage', { name: file.name, index: index + 1, count: files.length }),
        [t('common.done'), t('common.share')],
      );
      if (!next) return;
    }
    await systemScreen(() =>
      Sharing.shareAsync(file.uri, { mimeType: typeOf(file).mimeType, dialogTitle: files.length === 1 ? title : file.name }),
    );
  }
}

// Android: the picked folder is a Storage Access Framework tree (content://), where a path
// joined to it is not a document. The file is created by the provider under a name not yet in
// that folder ("nome-2.pdf"…, as on iOS), then the bytes are written into it.
async function saveToFilesAndroid(directory: Directory, files: PreparedFile[]): Promise<void> {
  const taken = new Set((directory.info().files ?? []).map((name) => name.toLowerCase()));
  for (const file of files) {
    let name = file.name;
    for (let n = 2; taken.has(name.toLowerCase()); n++) {
      name = file.name.replace(/(\.[a-z]+)$/, `-${n}$1`);
    }
    taken.add(name.toLowerCase());
    const target = directory.createFile(name, typeOf(file).mimeType);
    await target.write(await new File(file.uri).bytes());
  }
}

// "Salva su File": the user picks a folder in the Files app, the files are copied there.
// Returns false if the user cancelled the folder picker.
export async function saveToFiles(files: PreparedFile[]): Promise<boolean> {
  let directory: Directory;
  try {
    directory = await systemScreen(() => Directory.pickDirectoryAsync());
  } catch {
    return false; // picker closed
  }
  if (Platform.OS === 'android') {
    await saveToFilesAndroid(directory, files);
    return true;
  }
  for (const file of files) {
    let target = new File(directory, file.name);
    // Never overwrite something already in that folder: "nome-2.pdf", "nome-3.pdf"…
    for (let n = 2; target.exists; n++) {
      target = new File(directory, file.name.replace(/(\.[a-z]+)$/, `-${n}$1`));
    }
    await new File(file.uri).copy(target);
  }
  return true;
}

// "Email": a new message in Mail with the files attached, the name as subject and the note as text.
// Returns false when Mail has no account on this phone (the caller falls back to the share sheet).
export async function emailFiles(files: PreparedFile[], subject: string, body: string | null): Promise<boolean> {
  if (!(await MailComposer.isAvailableAsync())) return false;
  await systemScreen(() => MailComposer.composeAsync({ subject, body: body ?? '', attachments: files.map((f) => f.uri) }));
  return true;
}

// "Stampa": the iOS print sheet (AirPrint). A PDF is printed as it is; photos one per page.
export async function printFiles(files: PreparedFile[]): Promise<void> {
  const pdf = files.find((f) => f.name.endsWith('.pdf'));
  if (pdf) {
    await systemScreen(() => Print.printAsync({ uri: pdf.uri }));
    return;
  }
  // Android prints the HTML with no access to local files (file:// images come out blank): there
  // the photos go inline as base64. They are the prepared JPEGs, already reduced.
  const sources = await Promise.all(
    files.map(async (f) => (Platform.OS === 'android' ? `data:image/jpeg;base64,${await new File(f.uri).base64()}` : f.uri)),
  );
  const pages = sources
    .map((src) => `<div style="page-break-after: always; text-align: center"><img src="${src}" style="max-width: 100%; max-height: 100vh" /></div>`)
    .join('');
  await systemScreen(() => Print.printAsync({ html: `<html><body style="margin: 0">${pages}</body></html>` }));
}

// "Copia": a photo goes to the clipboard as an image (the first one); a PDF can't, so its name,
// and the note when included, go as text. Returns what was copied.
export async function copyToClipboard(files: PreparedFile[], text: string): Promise<'image' | 'text'> {
  const image = files.find((f) => f.name.endsWith('.jpg') || f.name.endsWith('.jpeg'));
  if (image) {
    await Clipboard.setImageAsync(await new File(image.uri).base64());
    return 'image';
  }
  await Clipboard.setStringAsync(text);
  return 'text';
}
