import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

// iOS only (Android: allowBackup false and the data extraction rules in app.json). In Expo Go
// the native module is not there: every call does nothing and says so with null.
type Native = {
  excludeAppData(): number;
  exclude(uri: string): boolean;
  isExcluded(uri: string): boolean;
};

const native = Platform.OS === 'ios' ? requireOptionalNativeModule<Native>('BackupExclusion') : null;

// Documents and Application Support with every directory directly inside them; null = not available
export function excludeAppDataFromBackup(): number | null {
  if (!native) return null;
  try {
    return native.excludeAppData();
  } catch {
    return 0;
  }
}

// One directory the app just created
export function excludeFromBackup(uri: string): boolean | null {
  if (!native) return null;
  try {
    return native.exclude(uri);
  } catch {
    return false;
  }
}

export function isExcludedFromBackup(uri: string): boolean | null {
  if (!native) return null;
  try {
    return native.isExcluded(uri);
  } catch {
    return null;
  }
}
