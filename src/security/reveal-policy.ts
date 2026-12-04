// When a saved secret (a PIN, a password, the Wi-Fi QR) may be shown or copied. Pure functions,
// no imports, so scripts/test-reveal.js can test them in Node.

// expo-local-authentication SecurityLevel.NONE: no PIN, pattern, password, passcode or biometrics
const SECURITY_LEVEL_NONE = 0;

// level: what getEnrolledLevelAsync() returned, or null when it threw. A phone with no screen lock
// has nothing to ask: allowed at once. Anything else (or not known) asks the system prompt.
export function revealDecision(level: number | null): 'allow' | 'ask' {
  return level === SECURITY_LEVEL_NONE ? 'allow' : 'ask';
}

// The prompt ended because the user (or the system, the app going to the background) stopped it:
// nothing to tell. Any other error gets a short message, so the button never seems dead.
const SILENT_ERRORS = new Set(['user_cancel', 'system_cancel', 'app_cancel', 'user_fallback']);

export function isSilentFailure(error: string | undefined): boolean {
  return error !== undefined && SILENT_ERRORS.has(error);
}
