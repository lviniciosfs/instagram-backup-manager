# Backup manager improvements: TDD evidence

Source: project analysis + improvement pass done via team-agent-orchestration workflow
(single-agent execution, one work item per commit, gated on `npm test`).

| User journey | Guarantee | Test | Result |
|---|---|---|---|
| Delete unwanted media on macOS | File goes to the Trash (recoverable), not a permanent unlink | `should ask Finder to trash the file when platform is darwin` | PASS |
| Delete with unusual filenames | Double quotes in the path don't break the AppleScript call | `should escape double quotes in the path when building the AppleScript command` | PASS |
| Delete on a non-macOS platform | Falls back to the previous permanent-delete behavior, no crash | `should permanently delete the file when platform has no trash support` | PASS |
| Index a large multi-part Instagram export | More than 3 backup folders can be configured and are all indexed | `should list media from more than three configured backup folders` | PASS |
| Find duplicates across large video libraries | Hashing streams files instead of loading full buffers, still finds true content duplicates | `should find duplicate files by content across folders using streamed hashing` | PASS |
| Prevent unbounded config growth | Folder list is capped at `MAX_FOLDERS` (20) instead of accepted unlimited | `should reject configuring more than the maximum number of backup folders` | PASS |

RED: `test/trash.test.js` and `test/server.test.js` failed because `trash.js` did not exist yet
and `server.js` still capped folders at `slice(0, 3)` / hashed via `fs.readFile`.

GREEN: `npm test` passes 13/13 after adding `trash.js`, parallelizing `listFilesRecursive`,
switching `/api/duplicates` to streamed SHA-256 hashing, binding the server to `127.0.0.1` by
default, and lifting the folder cap to 20 with dynamic add/remove rows in the settings UI.

Coverage: `npm run test:coverage` now also reports `trash.js` (100% lines/branches/functions),
`server.js` (~77% lines — uncovered paths are macOS-GUI-only code like the native folder
picker, which needs an interactive desktop session and isn't exercised by `node --test`), and
`public/move-destination.js` (100%, already tested but missing from the coverage script
before this pass).

Isolation note: `test/server.test.js` never touches the real `config.json`. `server.js` now
resolves the config path via `configFilePath()`, honoring a `CONFIG_FILE` env var; tests point
it at a fresh temp file per server instance so runs can't race each other or corrupt real data.

## Round 2: category filter + fixed-destination quick backup

| User journey | Guarantee | Test | Result |
|---|---|---|---|
| Tell posts, stories, reels, and archived posts apart | Category derived from the Instagram export's own subfolder structure, unrecognized folders fall back to `other` | `should tag each item with its Instagram export category when listing the library` | PASS |
| One-click backup of selected keepers | Selected files move straight into a fixed folder, created automatically if missing, no destination dialog | `should move a selected file into the fixed backup-fotos folder, creating it if missing` | PASS |
| Backup a stale/invalid selection | Backing up a nonexistent id returns 404, not a crash | `should return not found when backing up an id that does not exist` | PASS |

RED: `test/server.test.js` failed because `category` was not derived (flattened by
`listFilesRecursive`) and `/api/backup-photos/:id` did not exist yet.

GREEN: `npm test` passes 16/16 after adding `categoryFor()` (derives category from the
top-level export subfolder) and `backupPhotosDir()` + `POST /api/backup-photos/:id` +
`GET /api/backup-photos-path` (fixed destination, auto-`mkdir`, path overridable via
`BACKUP_PHOTOS_DIR` for test isolation).

Real-data validation: category counts cross-checked against the 3 actual configured backups
(posts 208/3/86, stories 597/3586/1024, reels 9/0/7, archived_posts 37/0/0 — stories alone are
~93% of the library). The fixed backup path was smoke-tested end-to-end against the real
running server and the real `~/Documents/backup-fotos` folder (which already existed from prior
manual use, confirming the chosen default path matches real usage) using a disposable dummy
file injected via a temporary 4th config entry — never a real Instagram photo — then fully
cleaned up and `config.json` restored byte-for-byte (verified via `md5`) afterward.

Design assumption (stated, not confirmed by user due to unavailability): this quick-backup
button is additive, not a replacement for the existing flexible `Mover` flow. Both coexist in
the selection bar and the viewer.

## Round 3: viewer auto-advance (slideshow) with pause/resume

This project has no browser/DOM test runner (only Node module unit tests via `node --test`),
so `public/app.js`'s viewer logic — like the rest of its DOM-wiring code — is verified by
manual trace plus static consistency checks rather than an automated test file, matching the
existing convention (only pure, DOM-free modules like `move-file.js` and
`public/move-destination.js` have dedicated test files).

| User journey | Guarantee | Verification | Result |
|---|---|---|---|
| Browse photos hands-free | Photo auto-advances to the next item 5s after opening | Manual trace of `scheduleAutoAdvance` timer path | PASS |
| Browse videos hands-free | Video auto-advances only when it actually finishes playing (not a fixed timer) | Manual trace of `scheduleAutoAdvance` video `ended`-listener path | PASS |
| Stop the auto-advance | Pause button (⏸/▶, top-left of viewer) halts advancing until resumed; state persists across manual prev/next navigation | Manual trace of `toggleAutoAdvance` + `clearAutoAdvance` | PASS |
| Pause/resume the same still-playing video without navigating away | No double-advance from a stray leftover listener | Traced and fixed a real bug found during review: resuming re-called `scheduleAutoAdvance` on the same video element, which would have left two `ended` listeners attached (the original, now-inert one, plus a new one), double-navigating when the video ended. Fixed by having `clearAutoAdvance()` explicitly `removeEventListener` the tracked handler before any new one is attached, instead of relying on an in-callback paused-flag check | PASS |
| No orphaned selector references | Every `$("#...")` id used in `app.js` (including the new `#viewerAutoplayToggle`) resolves to a real element in `index.html` | `comm -23` diff of ids referenced in `app.js` vs. ids declared in `index.html` (only expected diff: `loadMoreSentinel`, which is created dynamically in JS, not present in the static HTML) | PASS |

`npm test` still 16/16 (unaffected — this feature touches only `public/` client code, no
server-side changes).

## Round 4: bugfix — "Unexpected token 'N', 'Not Found' is not valid JSON" when moving files

User-reported bug. Root cause had two layers:

1. **Client crash**: `moveFiles`/`backupToFixedFolder` called `response.json()` unconditionally,
   even on error responses. `POST /api/move/:id`, `POST /api/backup-photos/:id`, and
   `DELETE /api/media/:id` all used `res.sendStatus(404)` when the id wasn't found, which sends
   a plain-text `"Not Found"` body (`Content-Type: text/plain`), not JSON — `response.json()`
   on that throws exactly `Unexpected token 'N', "Not Found" is not valid JSON`.
2. **Why the 404 happened at all**: none of the batch action buttons (Mover, Backup Fotos,
   Lixeira) were disabled while their request was in flight, and `moveFiles`/`backupToFixedFolder`
   used `Promise.all` (fail-fast). An impatient double-click while a large batch was still moving
   (plausible on slow/network volumes) could send the same id twice; whichever request lost the
   race then hit a file that was already gone.

| User journey | Guarantee | Test | Result |
|---|---|---|---|
| Move/backup/delete an id that no longer exists | Server returns a JSON body with an `error` field and 404 status, never a plain-text body | `should return a JSON error body (not a plain-text 404) when backing up/moving/deleting an id that does not exist` (3 tests, one per route) | PASS |
| Two requests race to move the exact same file | The loser gets a friendly, actionable error (not a raw `ENOENT` stack-style message) | `should give a friendly error message when the source file has already been moved or deleted` in `test/move-file.test.js` | PASS |

RED: reverted the 3 route fixes locally and reran the suite — all 3 new JSON-body tests failed
with the user's *exact* reported error (`Unexpected token 'N', "Not Found" is not valid JSON"`),
confirming the root cause before re-applying the fix.

GREEN: `npm test` passes 19/19 after (a) the 3 affected routes return
`res.status(404).json({ error: "..." })` instead of `res.sendStatus(404)`, (b) `move-file.js`
maps a race-condition `ENOENT` on `fs.rename` to the same friendly message, (c) the client gained
a `parseJsonResponse()` helper (reads text first, only parses as JSON, falls back to a
status-based message) used everywhere a per-id route is called, (d) `moveFiles`/
`backupToFixedFolder`/`deleteSelected` switched `Promise.all` → `Promise.allSettled` via a shared
`runBatch()` helper so one bad id no longer aborts or hides the fate of the rest of a batch (a
summary `alert` reports partial failures), and (e) the trigger buttons (`Mover`, `Backup Fotos`,
`Lixeira`, and the move-dialog's confirm button, both in the selection bar and the viewer)
disable for the duration of their request via a `withBusyButtons()` helper, closing the
double-submit race that most likely caused the original 404 in the first place.

Real-world validation: reproduced the exact double-click race against the live server (two
concurrent `POST /api/move/:id` calls for the same id, using a disposable dummy file, never a
real Instagram photo) both before and after the fix. Before: identical crash-inducing plain-text
404. After: both responses are valid JSON — one `{"ok":true,...}`, the other the new friendly
"source file no longer exists" message. Also confirmed a true 404 (id not in the library at all)
returns proper JSON on all 3 routes. `config.json` restored byte-for-byte afterward (verified via
`md5`) and all temp files cleaned up.

## Round 5: "Ocultar duplicados" toggle (hide redundant duplicate copies)

User's request ("Add a category that not show the duplicated one") was ambiguous. Decided
(stated to the user, not confirmed due to real-time unavailability being the norm in this
session) that the most useful reading was: a new toolbar toggle that hides the *redundant*
copies within each duplicate group while browsing normally — the inverse of, and a distinct
feature from, the existing exclusive `Duplicados` nav button (which shows *only* duplicates,
replacing whatever other filter was active). The new toggle instead combines with every other
active filter (type, category, folder, search, sort).

Client-only change — no server changes, `npm test` unaffected (still 19/19, same as Round 4).
This project has no browser/DOM test runner (established convention from Round 3), so verified
by manual trace plus real-data validation against the live server and the actual configured
backups:

| Guarantee | Verification | Result |
|---|---|---|
| Toggling on hides all but the newest copy in each duplicate group | Traced `computeDuplicateExtraIds()`: each group's `items` array is confirmed (via real `/api/duplicates` response) to arrive newest-first, since it's derived from the already newest-first-sorted library — `items.slice(1)` therefore always keeps the newest and hides only older redundant copies | PASS |
| Toggle is combinable with other filters, unlike the exclusive `Duplicados` view | `filteredItems()` adds `(!hideDuplicates \|\| !duplicateExtraIds \|\| !duplicateExtraIds.has(x.id))` as one more `&&` condition alongside type/folder/category/search, rather than replacing them | PASS |
| No redundant re-hashing of the whole library | `findDuplicates()` and the new toggle both route through a shared `ensureDuplicateGroups()` cache, invalidated in `load()` (since duplicate composition changes whenever files move/get deleted/added) | PASS |
| Toggle state and its hidden-id set survive an unrelated library reload (e.g. after a move) | Traced `load()`: cache is dropped, then silently recomputed via `ensureDuplicateGroups()` before `render()` if `hideDuplicates` is still `true` | PASS |
| Real-data math checks out | Simulated the exact client exclusion logic in Python against the real live server's `/api/library` (5475 items) and `/api/duplicates` (1036 duplicate groups) responses: 1050 extra/redundant copies computed, `5475 − 1050 = 4425` remaining items — matches the client-side arithmetic exactly | PASS |
| Sample real duplicate group is actually newest-first | Inspected a real group from the live server: `17842109214036928.webp` at `2026-06-03T03:38:54Z` (kept) appears before the same-name file at `2026-06-03T01:43:40Z` (hidden) | PASS |
| Every new selector resolves | `id="hideDuplicatesToggle"` cross-checked present in both the served HTML and referenced in `app.js`; full id cross-check (same method as Round 3) shows no orphaned references | PASS |




## Round 6 — "Duplicados" as a combinable category

Request: "add a category for only duplicated fotos / videos". The old exclusive `#duplicatesBtn`
view was replaced by a **Duplicados** entry under CATEGORIA that combines with the type
(Fotos/Vídeos), folder, category and search filters.

Client-only change; `npm test` 19/19, `node --check public/app.js` passes.

| Guarantee | Verification | Result |
|---|---|---|
| Category shows every member of every duplicate group | `computeDuplicateIds(groups)` collects all ids of all groups from the shared `ensureDuplicateGroups()` cache | PASS |
| Combinable with Fotos/Vídeos, folder, search | `filteredItems()` adds `duplicateIds.has(x.id)` as one more `&&` condition | PASS |
| Hide-duplicates does not hide copies while the category is active | Exclusion skipped when `duplicatesOnly` is on | PASS |
| Old button fully removed | Served HTML contains `duplicatesBtn` 0 times; no orphaned references in `app.js` | PASS |
| Real-data numbers | Live server: 5475 items, 1036 groups, 2086 duplicate ids (1192 images, 894 videos) | PASS |
