import { Directory, File, Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';

// Files left in documents/ or people/ with no row pointing at them: the app was killed between
// copying a file and saving its row, or between deleting a row and its files. Nothing else ever
// removed them, and every backup carried them. Swept once per launch, very carefully, since a
// mistake here would delete real photos:
// - only documents/ and people/, only files older than a day (never one being saved right now)
// - every column that points at a file counts: document_files.path and thumb_path (current pages,
//   previous versions, the Cestino), documents.preview_image_path, people.photo_path
// - never while a restore was interrupted (restore-old/ or restore-work/ exist: those files may be
//   needed to put things back), never if the database can't be read
// - never if what would go looks wrong: more than 20 files AND more than 30 % of them (a database
//   that doesn't match its files must not empty the folder)
const FOLDERS = ['documents', 'people'] as const;
const MIN_AGE_MS = 24 * 60 * 60 * 1000;
const SUSPICIOUS_COUNT = 20;
const SUSPICIOUS_SHARE = 0.3;

export async function sweepOrphanFiles(db: SQLiteDatabase): Promise<void> {
  try {
    if (new Directory(Paths.document, 'restore-old').exists || new Directory(Paths.document, 'restore-work').exists) return;

    const rows = await db.getAllAsync<{ path: string | null }>(
      `SELECT path FROM document_files
       UNION SELECT thumb_path FROM document_files WHERE thumb_path IS NOT NULL
       UNION SELECT preview_image_path FROM documents WHERE preview_image_path IS NOT NULL
       UNION SELECT photo_path FROM people WHERE photo_path IS NOT NULL`,
    );
    // Compared in both forms: a name with "%" in it may come back decoded from list()
    const referenced = new Set<string>();
    for (const { path } of rows) {
      if (!path) continue;
      referenced.add(path);
      referenced.add(decoded(path));
    }

    const now = Date.now();
    let total = 0;
    const orphans: File[] = [];
    for (const folder of FOLDERS) {
      const directory = new Directory(Paths.document, folder);
      if (!directory.exists) continue;
      for (const entry of directory.list()) {
        if (!(entry instanceof File)) continue;
        total++;
        const name = `${folder}/${entry.name}`;
        if (referenced.has(name) || referenced.has(decoded(name)) || referenced.has(encodeURI(name))) continue;
        const modified = entry.lastModified ?? now; // unknown: treated as new, kept
        if (now - modified < MIN_AGE_MS) continue;
        orphans.push(entry);
      }
    }
    if (orphans.length === 0) return;
    if (orphans.length > SUSPICIOUS_COUNT && orphans.length > total * SUSPICIOUS_SHARE) {
      console.warn(`[files] ${orphans.length} of ${total} files look unused: left in place, something doesn't match`);
      return;
    }
    for (const file of orphans) {
      try {
        file.delete();
      } catch {
        // tried again at the next launch
      }
    }
  } catch (error) {
    console.warn(`[files] unused files not checked: ${String(error)}`);
  }
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
