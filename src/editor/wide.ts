import { classify } from "./compare";
import { autoBaseLanguage } from "./sheet";

/**
 * Multi-language export: merges any number of JSON files (one per language,
 * and optionally per source such as courier.json) into a single sheet with
 * one column per language. The sheet only contains `key`, the languages and
 * an optional `source` column, so it can be fed straight back into the
 * Import Sheet tab.
 */

export interface BuildFile {
  path: string;
  language: string;
  source: string;
  flat: Record<string, string>;
}

export interface WideOptions {
  onlyNeedsWork: boolean;
  /** Count text identical to the base as untranslated (only with onlyNeedsWork). */
  includeSame: boolean;
}

export interface WideSheet {
  headers: string[];
  rows: string[][];
  languages: string[]; // base first
  base: string;
  hasSource: boolean;
  totalKeys: number; // keys before the "needs work" filter
  needsWork: number; // keys with something to translate
  warnings: string[];
}

const LOCALE_RE = /^[a-z]{2,3}([-_][a-z0-9]{2,4})?$/i;

/** Guesses language/source from a path: `en/courier.json` -> en + courier.json,
 *  `locales/it.json` -> it, anything else -> the file name without `.json`. */
export function guessLanguageSource(path: string): {
  language: string;
  source: string;
} {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const file = parts[parts.length - 1] ?? path;
  const stem = file.replace(/\.json$/i, "");
  const parent = parts.length >= 2 ? parts[parts.length - 2] : "";
  if (parent && LOCALE_RE.test(parent)) return { language: parent, source: file };
  return { language: stem, source: "" };
}

function isString(v: unknown): v is string {
  return typeof v === "string";
}

export function buildWideSheet(
  files: BuildFile[],
  baseLang: string,
  options: WideOptions
): WideSheet {
  const warnings: string[] = [];
  const lang = (f: BuildFile) => f.language.trim();
  const src = (f: BuildFile) => f.source.trim();

  const active = files.filter((f) => lang(f) !== "");
  if (active.length < files.length) {
    warnings.push(
      `${files.length - active.length} file(s) have no language set and were left out.`
    );
  }

  const present: string[] = [];
  active.forEach((f) => {
    if (!present.includes(lang(f))) present.push(lang(f));
  });
  const base = present.includes(baseLang) ? baseLang : autoBaseLanguage(present);
  const languages = base ? [base, ...present.filter((l) => l !== base)] : present;
  const hasSource = active.some((f) => src(f) !== "");

  // Base files first so the base language decides row order.
  const ordered = [
    ...active.filter((f) => lang(f) === base),
    ...active.filter((f) => lang(f) !== base),
  ];

  // source -> key -> language -> value (insertion order = output order)
  const data = new Map<string, Map<string, Map<string, string>>>();
  const seen = new Set<string>();
  const clashes: string[] = [];

  for (const f of ordered) {
    const slot = `${src(f)}\u0000${lang(f)}`;
    if (seen.has(slot)) {
      clashes.push(src(f) ? `${lang(f)} / ${src(f)}` : lang(f));
    }
    seen.add(slot);

    let keys = data.get(src(f));
    if (!keys) data.set(src(f), (keys = new Map()));
    for (const [key, value] of Object.entries(f.flat)) {
      if (!isString(value)) continue;
      let byLang = keys.get(key);
      if (!byLang) keys.set(key, (byLang = new Map()));
      byLang.set(lang(f), value);
    }
  }
  if (clashes.length > 0) {
    warnings.push(
      `More than one file for the same language${hasSource ? " and source" : ""} (${clashes.join(", ")}); the later file wins.`
    );
  }
  if (languages.length < 2 && files.length > 0) {
    warnings.push("Add at least one more language to get a useful sheet.");
  }

  const rows: string[][] = [];
  let totalKeys = 0;
  let needsWork = 0;

  for (const [source, keys] of data) {
    for (const [key, byLang] of keys) {
      totalKeys++;
      const baseValue = byLang.get(base);
      const todo =
        baseValue !== undefined &&
        baseValue.trim() !== "" &&
        languages.some((l) => {
          if (l === base) return false;
          const status = classify(baseValue, byLang.get(l) ?? "");
          return status === "same" ? options.includeSame : status !== "ok";
        });
      if (todo) needsWork++;
      if (options.onlyNeedsWork && !todo) continue;

      const cells = languages.map((l) => byLang.get(l) ?? "");
      rows.push(hasSource ? [key, ...cells, source] : [key, ...cells]);
    }
  }

  return {
    headers: hasSource ? ["key", ...languages, "source"] : ["key", ...languages],
    rows,
    languages,
    base,
    hasSource,
    totalKeys,
    needsWork,
    warnings,
  };
}
