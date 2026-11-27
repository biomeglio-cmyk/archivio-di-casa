import { router, type Href } from 'expo-router';

// router.push, but a second call within a moment is ignored: a double tap on "+", Invia, Scadenza,
// Cancella… pushed the same screen twice (two "Nuovo documento" stacked, two delete dialogs).
const QUIET_MS = 800;
let lastPush = 0;

export function pushOnce(href: Href): void {
  const now = Date.now();
  if (now - lastPush < QUIET_MS) return;
  lastPush = now;
  router.push(href);
}
