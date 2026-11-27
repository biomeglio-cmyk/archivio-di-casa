# Interrupted restore: design proposal (not implemented)

Status: proposal only. Nothing in the code uses it yet.

## The problem

`applyRestore` (src/backup/restore-backup.ts) does four things in a row:

1. moves `documents/` and `people/` into `restore-old/`;
2. moves the backup's folders from `restore-work/` into place;
3. copies the backup's database into the open one (`backupDatabaseAsync`);
4. runs the migrations, swaps the Keychain passwords, and deletes `restore-old/`.

If the app is killed between 2 and 3, the old database points at the backup's files: every row
whose file is not in the backup shows a missing photo or PDF. At the next launch
`cleanupBackupLeftovers` keeps both folders "for a manual fix" that users can't do.

A second restore attempt then calls `removeIfExists(old)` and **deletes the original photos and
PDFs**. If something fails after step 3 (a migration of an older backup, the Keychain), the user
sees "Ripristino non riuscito" while data and files are already replaced, and the Keychain may
hold the passwords of the other set.

## Proposal: a small journal next to the data

A file `Paths.document/restore-state.json`, written and replaced atomically: write a temp file,
then `move` it over the old one. It holds:

```json
{ "phase": "swapping" | "swapped" | "db-copied" | "secrets-done", "startedAt": "…", "passwordIds": [12, 40] }
```

| Step | Journal written **before** it | Recovery at launch if it is the last phase found |
|---|---|---|
| move current folders to `restore-old/` | `swapping` | roll **back**: move every folder still in `restore-old/` into place, delete what came from `restore-work/` |
| move backup folders in | (still `swapping`) | roll back |
| copy the database | `swapped` | roll back: the database is still the old one, so put the old folders back |
| migrations + Keychain | `db-copied` | roll **forward**: run the migrations (they retry at every launch anyway), write the backup's secrets again (they are still in `restore-work/secrets` until the end), then delete `restore-old/` |
| delete `restore-old/`, `restore-work/` | `secrets-done` | finish the cleanup |

Rules:

- `restore-old/` is deleted **only** when the journal says `db-copied` or later. Never by a new
  restore attempt and never by `cleanupBackupLeftovers` on its own. A new restore refuses to start
  while a journal exists, and recovers first.
- The journal is deleted last. No journal means no recovery and no deletion.
- **Keychain:** delete the items of every id in the old **and** the restored database before
  saving the backup's secrets. Ids are reused, so this avoids mixing the two sets.
- A migration error after `db-copied` is not "Ripristino non riuscito": the data is the restored
  data and the migration runs again at the next launch. The screen says the restore is done and
  the app will finish updating it.
- **Recovery** runs in `initDatabase` before anything reads files, with the database open. It
  shows nothing if it succeeds; if it can't, it keeps everything and the Backup screen offers
  "Riprova il ripristino" or "Torna ai dati di prima".

## Tests to write with it

Kill points simulated by throwing after each step in a test build:

- after each kill, the next launch ends either with the old data complete or with the restored data complete;
- never with a mix of the two;
- never with a photo deleted.
