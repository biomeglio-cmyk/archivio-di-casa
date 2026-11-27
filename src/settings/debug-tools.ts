// The hidden test panel (Impostazioni › tap the version 5 times: Anteprima limite, Home vuota,
// onboarding) and the previews it stores: in development and in the EAS "development" and
// "preview" builds only, never in "production". Set at build time by eas.json (env of each
// profile); EXPO_PUBLIC_ variables are written into the bundle when it is built.
export const DEBUG_TOOLS = __DEV__ || process.env.EXPO_PUBLIC_DEBUG_TOOLS === '1';
