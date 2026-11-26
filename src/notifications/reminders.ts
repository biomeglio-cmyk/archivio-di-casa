import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import type { SQLiteDatabase } from 'expo-sqlite';
import Storage from 'expo-sqlite/kv-store';
import { Platform } from 'react-native';

import { countUrgentDeadlines } from '@/db/urgent-count';
import { t } from '@/i18n';
import { getPreferences, reminderDaysFor, type Preferences } from '@/settings/preferences';
import { addDaysIso, describeDistance, formatShortDate, parseISODate, toISODate } from '@/utils/dates';
import { daysUntil } from '@/utils/deadlines';

// Local reminders for the deadlines (no server, no push): one notification per document,
// `reminder_days` before its expiry (the document's value, otherwise the default from the
// settings), at the chosen time. Everything is rebuilt from the database each time.

const IOS_PENDING_LIMIT = 64; // iOS keeps at most 64 scheduled local notifications per app
const ASKED_KEY = 'notifications.asked';
// Android: every reminder goes to this channel (its name is what the system settings show)
const ANDROID_CHANNEL_ID = 'deadlines';

type ReminderSource = {
  id: number;
  title: string;
  expires_at: string;
  reminder_days: number | null;
  person_name: string | null;
};

// Notifications that arrive while the app is open are shown as banners too
export function configureNotificationHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
    }),
  });
}

// Android only: creates the "Promemoria scadenze" channel, or renames it after a language
// change (the name and description are the only things Android lets an app change later).
// Must exist before the permission request and before scheduling. Never throws.
export async function ensureNotificationChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  try {
    await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL_ID, {
      name: t('deadlineReminders.channelName'),
      importance: AndroidImportance.HIGH,
    });
  } catch {
    // the library falls back to its default channel
  }
}

async function canNotify(): Promise<boolean> {
  const permission = await Notifications.getPermissionsAsync();
  return permission.granted;
}

// Asked in context: the first time a document with a deadline is saved, never at launch.
// Returns whether reminders are allowed.
export async function askPermissionForDeadline(): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain || Storage.getItemSync(ASKED_KEY) === '1') return false;
  Storage.setItemSync(ASKED_KEY, '1');
  await ensureNotificationChannel();
  const result = await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowBadge: true, allowSound: true },
  });
  return result.granted;
}

// After saving a document: if it has a deadline, ask for notifications (only the first time)
// and schedule the reminders right away when allowed
export async function afterDocumentSaved(db: SQLiteDatabase, expiresAt: string | null): Promise<void> {
  if (!expiresAt) return;
  if (await askPermissionForDeadline()) {
    await rescheduleReminders(db);
  }
}

// When the reminder for this document should ring (local time), or null if it can't anymore
function reminderDate(doc: ReminderSource, preferences: Preferences, now: Date): Date | null {
  const { reminderHour: hour, reminderMinute: minute } = preferences;
  const expiry = parseISODate(doc.expires_at);
  const days = reminderDaysFor(doc.reminder_days, preferences);
  if (days < 0) return null; // "Ricordamelo" off for this document
  const at = new Date(expiry.getFullYear(), expiry.getMonth(), expiry.getDate() - days, hour, minute);
  if (at > now) return at;
  // The reminder day has passed but the deadline hasn't: remind on the expiry day itself
  const onTheDay = new Date(expiry.getFullYear(), expiry.getMonth(), expiry.getDate(), hour, minute);
  return onTheDay > now ? onTheDay : null;
}

// The number on the app icon (same rule as the Scadenze tab), or 0 when switched off in Settings.
// Without the badge permission iOS ignores it, so this never fails.
// Not on Android: there setBadgeCountAsync(0) cancels every notification in the shade
// (expo-notifications BadgeHelper.kt), and launchers show a dot for pending reminders anyway.
export async function updateAppBadge(db: SQLiteDatabase): Promise<void> {
  if (Platform.OS === 'android') return;
  try {
    const count = getPreferences().iconBadgeEnabled ? await countUrgentDeadlines(db) : 0;
    await Notifications.setBadgeCountAsync(count);
  } catch {
    // no permission or not supported: nothing to show
  }
}

// The icon number as it will be on a given day: deadlines up to a week after it (overdue included)
function urgentCountOn(day: Date, expiryDates: string[]): number {
  const weekLater = addDaysIso(toISODate(day), 7);
  return expiryDates.filter((iso) => iso <= weekLater).length;
}

// "Carta d'identità · Step scade gio 12 nov (tra 2 giorni)"
function reminderBody(doc: ReminderSource, at: Date, hidePreviews: boolean): string {
  const distance = describeDistance(daysUntil(doc.expires_at, at));
  // "Nascondi anteprime": nothing about the document on the lock screen
  const date = formatShortDate(doc.expires_at);
  if (hidePreviews) return t('deadlineReminders.hiddenBody', { date, distance });
  const name = doc.person_name ? `${doc.title} · ${doc.person_name}` : doc.title;
  return t('deadlineReminders.body', { name, date, distance });
}

// Rebuilds all reminders: on app start, and after every create, edit or delete. Never throws.
// One rebuild at a time, in order: two overlapping ones (a save, then a move to the Cestino)
// could each cancel and then schedule from what they had read, and a reminder of a document
// already in the Cestino came back. A call made while one runs waits for it, then runs.
let rebuilding: Promise<void> = Promise.resolve();
export function rescheduleReminders(db: SQLiteDatabase): Promise<void> {
  rebuilding = rebuilding.then(() => rebuildReminders(db));
  return rebuilding;
}

async function rebuildReminders(db: SQLiteDatabase): Promise<void> {
  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
    // Also at app start and after a language change, so the channel name follows the language
    await ensureNotificationChannel();
    const preferences = getPreferences();
    if (!preferences.remindersEnabled || !(await canNotify())) return;

    const now = new Date();
    const allExpiries = (
      await db.getAllAsync<{ expires_at: string }>('SELECT expires_at FROM documents WHERE expires_at IS NOT NULL AND deleted_at IS NULL')
    ).map((row) => row.expires_at);
    const docs = await db.getAllAsync<ReminderSource>(
      `SELECT d.id, d.title, d.expires_at, d.reminder_days, p.name AS person_name
       FROM documents d LEFT JOIN people p ON p.id = d.person_id
       WHERE d.expires_at IS NOT NULL AND d.expires_at >= ? AND d.deleted_at IS NULL`,
      toISODate(now),
    );

    // The nearest ones first, so the iOS limit keeps those that matter now
    const planned = docs
      .map((doc) => ({
        doc,
        at: reminderDate(doc, preferences, now),
      }))
      .filter((r): r is { doc: ReminderSource; at: Date } => r.at !== null)
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .slice(0, IOS_PENDING_LIMIT);

    for (const { doc, at } of planned) {
      await Notifications.scheduleNotificationAsync({
        identifier: `deadline-${doc.id}`,
        content: {
          title: t('deadlineReminders.title'),
          body: reminderBody(doc, at, preferences.hidePreviews),
          sound: 'default',
          // The app icon shows the right number when this reminder arrives
          ...(preferences.iconBadgeEnabled ? { badge: urgentCountOn(at, allExpiries) } : {}),
          // Tapping the notification opens this document (see useNotificationTaps)
          data: { url: `/(tabs)/(deadlines)/document/${doc.id}` },
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: at,
          ...(Platform.OS === 'android' ? { channelId: ANDROID_CHANNEL_ID } : {}),
        },
      });
    }
  } catch (error) {
    console.warn('Reminders could not be scheduled', error);
  }
}
