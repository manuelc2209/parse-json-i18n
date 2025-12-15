import { compareLocales, flattenObject } from "./compare";
import type { CompareRow, Status } from "./compare";
import { autoBaseLanguage } from "./sheet";

/**
 * Folder scan for the Compare Locales tab: point it at a locales folder and
 * every language is compared against the base automatically.
 *
 * Understood layouts (any depth, the folder you pick can be the repo root):
 *   locales/<lang>/<file>.json              e.g. locales/it-IT/common.json
 *   locales/<group>/<lang>/<file>.json      e.g. locales/ES/ca-ES/common.json
 *   locales/<lang>.json                     e.g. locales/it.json
 * A "group" (a country, a brand...) is whatever sits above the language
 * folder. Each group is compared on its own, against its own base language.
 */

export interface ScanFile {
  /** Folder-relative path as the browser reported it. */
  path: string;
  /** Path of the folder holding the language folders ("" for none). */
  group: string;
  language: string;
  /** File within the language folder ("common.json"); "" when the file *is* the language. */
  source: string;
  flat: Record<string, string>;
}

/** Directories that are never locale data, however deep the picked folder is. */
export const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".output",
  "playwright-report",
  "test-results",
]);

const LOCALE_RE = /^[a-z]{2}(?:[-_][a-z0-9]{2,4})?$/i;
const LOCALE3_RE = /^[a-z]{3}[-_][a-z0-9]{2,4}$/i;

let languageNames: Intl.DisplayNames | null | undefined;

/** True for names that look like a locale ("en", "pt-PT", "zh_Hant"), and
 *  not like an ordinary folder ("src", "ui", "data"). */
export function isLocaleName(name: string): boolean {
  if (!(LOCALE_RE.test(name) || LOCALE3_RE.test(name))) return false;
  const primary = name.split(/[-_]/)[0].toLowerCase();
  if (primary.length !== 2) return true; // 3-letter codes only match with a region
  if (languageNames === undefined) {
    try {
      languageNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
    } catch {
      languageNames = null;
    }
  }
  if (!languageNames) return true;
  try {
    return languageNames.of(primary) !== undefined;
  } catch {
    return true;
  }
}

export interface PathInfo {
  group: string;
  language: string;
  source: string;
}

/** Works out where a file sits in a locales tree; null if it isn't locale data. */
export function classifyPath(path: string): PathInfo | null {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const file = parts[parts.length - 1];
  if (!file || !/\.json$/i.test(file)) return null;
  const dirs = parts.slice(0, -1);
  if (dirs.some((d) => IGNORED_DIRS.has(d))) return null;

  // Nearest language folder above the file wins (so "ES/en-GB" is language en-GB).
  for (let i = dirs.length - 1; i >= 0; i--) {
    if (isLocaleName(dirs[i])) {
      return {
        group: dirs.slice(0, i).join("/"),
        language: dirs[i],
        source: parts.slice(i + 1).join("/"),
      };
    }
  }
  const stem = file.replace(/\.json$/i, "");
  if (isLocaleName(stem)) return { group: dirs.join("/"), language: stem, source: "" };
  return null;
}

export interface ScanRead {
  files: ScanFile[];
  errors: string[];
  /** JSON files ignored because they don't look like locale data. */
  skipped: number;
}

/** Reads every file that sits in a locales layout; the rest is left unread. */
export async function readScanFiles(
  files: ArrayLike<File> | null | undefined
): Promise<ScanRead> {
  const out = new Map<string, ScanFile>();
  const errors: string[] = [];
  let skipped = 0;
  if (!files) return { files: [], errors, skipped };

  for (const file of Array.from(files)) {
    const path = file.webkitRelativePath || file.name;
    const info = classifyPath(path);
    if (!info) {
      if (/\.json$/i.test(file.name)) skipped++;
      continue;
    }
    try {
      const text = (await file.text()).replace(/^﻿/, "");
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("top level must be a JSON object");
      }
      out.set(path, { path, ...info, flat: flattenObject(parsed as Record<string, unknown>) });
    } catch (err) {
      errors.push(`${path}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return { files: [...out.values()], errors, skipped };
}

export interface ScanRow extends CompareRow {
  source: string;
}

export interface LanguageResult {
  language: string;
  rows: ScanRow[];
  counts: Record<Status, number>;
  /** Keys in the base language (the denominator for "translated"). */
  total: number;
  /** Base files this language has no file for at all. */
  missingFiles: string[];
  /** Files this language has that the base doesn't. */
  extraFiles: string[];
}

export interface GroupResult {
  id: string;
  /** Short, unique name for the group ("ES"); "" when there is only one group. */
  label: string;
  base: string;
  baseKeys: number;
  baseFiles: number;
  languages: LanguageResult[];
}

const emptyCounts = (): Record<Status, number> => ({
  ok: 0,
  missing: 0,
  extra: 0,
  same: 0,
  empty: 0,
  placeholder: 0,
});

/** Languages present anywhere in the scan, in first-seen order. */
export function scanLanguages(files: ScanFile[]): string[] {
  const seen: string[] = [];
  for (const f of files) if (!seen.includes(f.language)) seen.push(f.language);
  return seen;
}

/** Drops the leading folders every group shares, so "locales/ES" -> "ES". */
function groupLabels(ids: string[]): Map<string, string> {
  const labels = new Map<string, string>();
  if (ids.length <= 1) {
    ids.forEach((id) => labels.set(id, ""));
    return labels;
  }
  const split = ids.map((id) => (id ? id.split("/") : []));
  let shared = 0;
  while (
    split.every((s) => s.length > shared + 1) &&
    split.every((s) => s[shared] === split[0][shared])
  ) {
    shared++;
  }
  ids.forEach((id, i) => {
    labels.set(id, split[i].slice(shared).join("/") || "(root)");
  });
  return labels;
}

function compareSource(
  base: Record<string, string> | undefined,
  target: Record<string, string> | undefined,
  source: string
): ScanRow[] {
  if (base && target) return compareLocales(base, target).map((r) => ({ ...r, source }));
  if (base) {
    return Object.entries(base).map(([key, value]) => ({
      key,
      base: value,
      target: "",
      status: "missing" as const,
      source,
    }));
  }
  return Object.entries(target ?? {}).map(([key, value]) => ({
    key,
    base: "",
    target: value,
    status: "extra" as const,
    source,
  }));
}

/** Compares every language in every group against that group's base language. */
export function runScan(files: ScanFile[], baseLang: string): GroupResult[] {
  const byGroup = new Map<string, ScanFile[]>();
  for (const f of files) {
    const list = byGroup.get(f.group);
    if (list) list.push(f);
    else byGroup.set(f.group, [f]);
  }
  const ids = [...byGroup.keys()].sort((a, b) => a.localeCompare(b));
  const labels = groupLabels(ids);

  return ids.map((id) => {
    const groupFiles = byGroup.get(id) ?? [];
    const present = scanLanguages(groupFiles);
    const base = present.includes(baseLang) ? baseLang : autoBaseLanguage(present);

    // language -> source -> flat map
    const tree = new Map<string, Map<string, Record<string, string>>>();
    for (const f of groupFiles) {
      let sources = tree.get(f.language);
      if (!sources) tree.set(f.language, (sources = new Map()));
      sources.set(f.source, f.flat);
    }
    const baseSources = tree.get(base) ?? new Map<string, Record<string, string>>();
    const baseKeys = [...baseSources.values()].reduce((n, m) => n + Object.keys(m).length, 0);

    const languages: LanguageResult[] = present
      .filter((l) => l !== base)
      .sort((a, b) => a.localeCompare(b))
      .map((language) => {
        const targetSources = tree.get(language) ?? new Map<string, Record<string, string>>();
        const allSources = [...baseSources.keys()];
        for (const s of targetSources.keys()) if (!allSources.includes(s)) allSources.push(s);

        const rows: ScanRow[] = [];
        const missingFiles: string[] = [];
        const extraFiles: string[] = [];
        for (const source of allSources) {
          if (!targetSources.has(source)) missingFiles.push(source);
          if (!baseSources.has(source)) extraFiles.push(source);
          rows.push(...compareSource(baseSources.get(source), targetSources.get(source), source));
        }
        const counts = emptyCounts();
        for (const r of rows) counts[r.status]++;
        return { language, rows, counts, total: baseKeys, missingFiles, extraFiles };
      });

    return {
      id,
      label: labels.get(id) ?? "",
      base,
      baseKeys,
      baseFiles: baseSources.size,
      languages,
    };
  });
}

/** The summary row currently selected, falling back to the first language. */
export function pickSelection(
  groups: GroupResult[],
  groupId: string,
  language: string
): { group: GroupResult; lang: LanguageResult } | null {
  const exact = groups.find(
    (g) => g.id === groupId && g.languages.some((l) => l.language === language)
  );
  if (exact) {
    return { group: exact, lang: exact.languages.find((l) => l.language === language)! };
  }
  const first = groups.find((g) => g.languages.length > 0);
  return first ? { group: first, lang: first.languages[0] } : null;
}

/** Rows of one language, optionally narrowed to a single file. */
export function rowsForSource(lang: LanguageResult, source: string): ScanRow[] {
  return source === "" ? lang.rows : lang.rows.filter((r) => r.source === source);
}

/** Share of base keys that are properly translated, 0-100. */
export function percentDone(r: LanguageResult): number {
  return r.total === 0 ? 100 : Math.round((r.counts.ok / r.total) * 100);
}
