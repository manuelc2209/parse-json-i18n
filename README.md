# i18n Translation Tool

A small browser tool for the boring parts of translating an app: turning JSON locale files into spreadsheets translators can work in, finding what is missing or wrong, and turning the finished spreadsheet back into JSON, **merging it into the files you already have without losing anything**.

Everything runs in your browser. Files are never uploaded anywhere.

## The workflow

```
your JSON files  ──►  Build Sheet  ──►  translators fill in Excel  ──►  Import Sheet  ──►  updated JSON files
                                                                          (merged into your existing files)
```

Use **Compare Locales** at any point (point it at your locales folder and every language is checked in one go) to see what still needs attention, and **String Parser** / **Multi-File Upload** for quick one-off conversions.

Languages are not hard-coded. Any column header in the sheet is a language: `es`, `it-IT`, `cy`, `Welsh`. To add a language, add a column in Excel and import again.

## Features

### String Parser

Paste lines of `"key": "value"` and get a clean table you can copy straight into Excel or download as CSV/TSV.

![String Parser](docs/screenshots/01-string-parser.png)

### Multi-File Upload

Drop several JSON files (`courier.json`, `driver.json`...), and get one combined table with a column showing which file each key came from. Nested keys are flattened to dotted keys (`home.title`).

![Multi-File Upload](docs/screenshots/02-multi-file.png)

### Compare Locales

**Scan a folder.** Choose your locales folder and every language in it is compared against the base language automatically, file by file (`en-GB/common.json` against `it-IT/common.json`, and so on). You get a summary with one row per language and its progress, then click a language to see every key. These layouts are understood, at any depth, so you can even pick a repo root:

```
locales/<lang>/<file>.json                e.g. locales/it-IT/common.json
locales/<group>/<lang>/<file>.json        e.g. locales/ES/ca-ES/common.json   (one base per country, brand...)
locales/<lang>.json                       e.g. locales/it.json
```

- A group (a country, for example) is compared on its own, against its own base language. Groups with only the base language say so instead of showing an empty table.
- A language that has no file for something the base has (a missing `cart.json`) is called out, and all of its keys count as missing.
- Narrow the detail to one file, filter by status, copy the to-translate list, or download the CSV/TSV for the selected language. **All issues** exports everything not yet translated, for every language, in one CSV. **Send to Build Sheet** hands the group straight to the next tab.
- `node_modules`, `.git`, `dist` and other build folders are skipped, and JSON that does not look like locale data (`package.json`...) is ignored.
- In Chrome and Edge the folder is remembered, so **Rescan** re-reads it after you edit the files without asking again. Other browsers use the normal folder picker, without Rescan.

![Compare Locales: scan a folder](docs/screenshots/03-compare-folder.png)

Every key is classified:

| Status | Meaning |
| --- | --- |
| Translated | Has a translation |
| Missing | Key does not exist in the target |
| Empty | Key exists but the value is blank |
| Same as EN | Identical to the base text (probably untranslated) |
| Placeholder mismatch | `{name}`, `{{name}}`, `%s`, `${name}` differ from the base |
| Extra | Key only exists in the target (probably stale) |

**Single files.** Prefer to compare just two files? Switch to *Single files*, choose the base file and one or more targets.

![Compare Locales: single files](docs/screenshots/04-compare-files.png)

### Build Sheet

Pick EN plus every language you have (files or a whole folder such as `locales/en/common.json`, `locales/it/common.json`). Language and source file are guessed from the path and can be edited. You get one sheet: a `key` column, one column per language, and a `source` column when there are several files per language. Existing translations are filled in and gaps stay blank. Optionally include only the keys that still need translating.

![Build Sheet](docs/screenshots/05-build-sheet.png)

### Import Sheet

Paste from Excel, or choose or drop a CSV/TSV file. Comma, semicolon and tab separated files are detected automatically, as are the common spreadsheet encodings (UTF-8, UTF-16, Windows-1252). You get one JSON file per language, with dotted keys rebuilt into nested JSON. A `source` column produces one file per source, e.g. `it/courier.json`.

**Merge into your existing files (optional).** Add your current `it.json`, `es.json`... and the new translations are written into them:

- keys that are not in the sheet are left exactly as they are, and nothing is ever deleted
- an empty cell never overwrites an existing value
- non-text values (numbers, booleans, arrays) are never replaced
- key order, indentation, line endings and the trailing newline are preserved
- a file with nothing to change is returned byte for byte

Each output shows what was added, changed or left alone, plus a preview of the final JSON. Download files one by one or everything as a ZIP.

![Import Sheet with merge](docs/screenshots/06-import-merge.png)

### Smaller things

- **Drag and drop** works on every upload area, including whole folders.
- **Your work is remembered.** What you have loaded is kept in this browser's `localStorage` so a refresh does not lose it. It stays on your machine; use **Clear saved work** in the header to wipe it.
- Downloaded CSVs start with a byte order mark so Excel shows accented characters (IT, ES, CY...) correctly.

## Getting started

Requires Node.js.

```sh
npm install
npm run dev      # http://localhost:5173
```

```sh
npm run build    # type-check + production build into dist/
npm run preview  # serve the production build
```

## Tech stack

[Qwik](https://qwik.dev) (client-side rendered) · [Vite](https://vite.dev) · [Tailwind CSS 4](https://tailwindcss.com) · TypeScript. There is no backend.

The logic lives in plain TypeScript modules under `src/editor/` (`compare.ts`, `scan.ts`, `folder.ts`, `sheet.ts`, `wide.ts`, `merge.ts`, `persist.ts`, `zip.ts`, `drop.ts`) and the UI in `src/editor/index.tsx`.
