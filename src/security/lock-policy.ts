// Whether the app lock ("Blocca con…") can work on this phone. A pure function, no imports, so
// scripts/test-reveal.js can test it in Node.

// expo-local-authentication SecurityLevel.NONE: no PIN, pattern, password, passcode or biometrics
const SECURITY_LEVEL_NONE = 0;

// level: what getEnrolledLevelAsync() returned, or null when it threw. With no screen lock the phone
// can verify nobody, so the app lock protects nothing there (and would lock the user out). When the
// level is not known, the lock is kept and asks as usual: when in doubt, protect.
export function appLockPossible(level: number | null): boolean {
  return level !== SECURITY_LEVEL_NONE;
}
