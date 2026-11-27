import { excludeAppDataFromBackup } from '../../modules/backup-exclusion';

// iOS: the app's data stays out of iCloud and computer backups (as on Android, allowBackup
// false): the only copy outside the phone is the backup made in the app. The flag is set on the
// directories (Documents with the database in Documents/SQLite, documents/, people/, Backup/…, and
// Application Support), never on single files, whose flag a copy would lose. Called at launch,
// whenever the app creates a top-level folder, and after a restore. Idempotent; in Expo Go and
// on Android it does nothing.
export function keepOutOfBackups(): void {
  const folders = excludeAppDataFromBackup();
  // Development builds: how many folders carry the flag (null in Expo Go: no native module)
  if (__DEV__) console.log(`[backup] folders excluded from iCloud backups: ${folders ?? 'not available here'}`);
}
