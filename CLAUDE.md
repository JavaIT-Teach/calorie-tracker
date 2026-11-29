# Macro Tracker

Single-page React 18 app with no build step. `index.html` loads React, ReactDOM
and Babel from unpkg; Babel compiles the JSX in the browser. The other files are
`data.js` (seed foods, seed recipes, diet plans, helpers), `sync.js` (GitHub
sync engine, plain JS), `lookup.js` (online macro lookup, plain JS), `FoodDatabase.jsx`, `GroceryList.jsx` and
`tweaks-panel.jsx`. The site is served by GitHub Pages
from the repository root on `main`. Keep this single-file setup unless the owner
asks otherwise.

## User data rules (mandatory)

All user data lives in the browser's `localStorage`. These rules apply to every
change:

1. **Stored data is the source of truth.** Data saved from the app must never be
   overwritten by a code deploy. That covers the log, goals, foods, recipes,
   stock marks, grocery check-offs and custom grocery items.
2. **Migrations only add missing items or fix broken fields.** A migration must
   never replace a value the user could have edited, such as a macro, quantity,
   name or goal. Each migration has a unique versioned flag
   (`migration_<name>_v1`), must be idempotent, and goes in the `MIGRATIONS`
   array in `index.html`. Never reuse or rename a flag.
3. **Seeds only fill gaps.** A seed food or recipe in `data.js` is added only if
   its ID has never been offered before (recorded in `macroseeded_v1`) and is not
   in storage. If the ID exists in storage, the stored version wins, and seed
   items the user deleted are not re-added. Editing an existing seed changes new
   installs only. To change an existing user's item, ask the owner first, and
   never do it silently in code.
4. **Back up before changing anything.** On load, before seed fill or
   migrations, every `macro*` key is copied to `macrobackup_v1` as
   `{ savedAt, data: { key: rawString } }`. If the backup fails, nothing runs.
   Do not remove or bypass this step.

Code that writes to `localStorage` outside a user action is a bug. Exceptions:
the load sequence in `index.html` (`protectAndUpgradeData`) and loading the
GitHub copy in `sync.js` (`applyRemote`, which backs up first).

5. **Never overwrite data that failed to read.** App code reads and writes
   storage only through `StorageGuard.read(key, def)` and
   `StorageGuard.write(key, value)` (in `index.html`). A key that can't be
   read (invalid JSON or blocked storage) is left untouched and its writes are
   paused until a reload reads it correctly. A failed save is reported, never
   thrown or swallowed. Both show `StorageBanner`. Don't call
   `localStorage.setItem` directly from app code.

6. **GitHub sync never overwrites without asking.** `sync.js` saves all synced
   keys (every `macro*` key except `macrobackup_v1`, plus `migration_*` flags)
   to `macro-data.json` in the owner's **private** data repo (default
   `JavaIT-Teach/calorie-tracker-data`). It refuses public repos. If this device
   and GitHub both changed, the user chooses which copy to keep. Taking the
   GitHub copy backs this device up to `macrobackup_v1` first. Nothing is sent
   while any synced key is unreadable. The key (fine-grained token, Contents
   read/write on the data repo only) lives in `ct-sync-v1` on the device only:
   never put it in a `macro*` key, a backup, the synced file, or the code.
   New data keys must start with `macro` so they are backed up and synced.

## Storage keys

| Key | Contents |
|---|---|
| `macrolog_v1` | `{ "YYYY-MM-DD": [ { time, items[] } ] }` (logged items are snapshots) |
| `macrogoals_v1` | `{ cal, p, c, f, s, fat }` |
| `macrofooddb_v1` | ingredients array |
| `macrorecipes_v1` | recipes array (totals are derived live from `lineItems`) |
| `macrostocked_v1` | food IDs marked in stock |
| `macrogrocery_checked_v1` | grocery check-offs, grouped by day × days |
| `macrogrocery_custom_v1` | custom grocery items |
| `macroseeded_v1` | `{ foods: [ids], recipes: [ids] }` seed IDs already offered |
| `macrobackup_v1` | snapshot taken before the last seed fill or migration run |
| `migration_*` | migration flags (`'done'`); synced |
| `ct-sync-v1` | GitHub sync settings and **key**; this device only, never synced or backed up |
| `ct-usda-v1` | USDA FoodData Central API **key**; this device only, never synced or backed up |
| `ct-edited-at` | time of the last edit on this device (sync uses it to detect local data) |

Macro fields: `cal`, `p` protein, `c` carbs, `f` fiber, `s` sugar, `fat`.

## Online macro lookup

`lookup.js` searches USDA FoodData Central (whole foods; needs the owner's free
key in `ct-usda-v1`) and Open Food Facts (packaged foods and barcodes; no key)
side by side. Open Food Facts name search finds barcodes via
`search.openfoodfacts.org`, then reads each product from `/api/v2/product/`;
the old `cgi/search.pl` is only a fallback (it often returns 503 with no CORS
headers). Results only fill the New Ingredient form; the user checks the
numbers and saves. Lookup never writes user data. It appears in Food Database →
New Ingredient, in the recipe builder's inline new ingredient, and in Add to Log
→ "Find online".

Camera barcode scanning (Barcode tab → "Scan with camera") uses the browser's
`BarcodeDetector` where available (Android Chrome) and otherwise lazy-loads
ZXing (`@zxing/library@0.21.3` from unpkg, with SRI) only when the user taps
Scan. Do not enable ZXing's `TRY_HARDER` hint: it stops live-video reads from
ever succeeding. Camera access needs HTTPS (GitHub Pages is fine).

## Phone layout

Screens ≤ 640 px render `PhoneShell` (slim top bar + bottom tabs) instead of the
sidebar layout; `PhoneToday` replaces the desktop Dashboard there. Both use
`useDayLog` for the day's data and actions, so add day-log logic there, not in
one view. Other screens are shared: keep them usable at 390 px wide with no
sideways scrolling. On phones every action must work by tapping (no
drag-only or hover-only features), tap targets are ≥ 44 px, and inputs stay at
16 px so iOS doesn't zoom. Check both widths after UI changes.

## Dates

Date keys are local calendar dates. Use `localDateKey(d)` and `todayKey()` from
`data.js`, never `toISOString().slice(0, 10)`, which returns the UTC date.

## Adding things

- **New food or recipe for everyone:** add it to `FOOD_DB` or `RECIPES` with a
  new, unique ID. The seed fill adds it on the next load.
- **Fixing a broken field for existing users:** add a migration that only touches
  records where the field is missing or clearly invalid.
- **Verify** every data change by loading the app with an existing store: edit
  data in the UI, deploy the change, reload, and confirm the edits are unchanged.
