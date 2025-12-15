import { compareLocales, countByStatus } from "./compare";
import type { Status } from "./compare";

/**
 * Round-trip import: turns a translated spreadsheet (CSV / TSV / pasted from
 * Excel) back into nested i18n JSON. Languages are not hard-coded: every
 * column header other than `key` and `source` becomes a language.
 */

export interface SheetRow {
  key: string;
  source: string;
  values: string[]; // aligned with Sheet.languages
}

export interface Sheet {
  languages: string[];
  hasSource: boolean;
  rows: SheetRow[];
  warnings: string[];
}

/** What merging into an existing file changed (see merge.ts). */
export interface MergeInfo {
  into: string;
  added: string[];
  changed: { key: string; from: string; to: string }[];
  unchanged: number;
  untouched: number;
  note?: string;
}

export interface OutFile {
  name: string;
  language: string;
  source: string; // "" when the sheet has no source column
  keys: number;
  json: string;
  /** The flat key/value pairs behind `json`, used for merging. */
  flat: Map<string, string>;
  issues: string[];
  merge?: MergeInfo;
}

export interface LanguageStats {
  ok: number;
  empty: number;
  same: number;
  placeholder: number;
}

type Tree = { [key: string]: string | Tree };

const MAX_LISTED = 8;

/** Excel can save as UTF-8, UTF-16 ("Unicode Text") or legacy Windows-1252
 *  ("CSV"). Pick the one that decodes cleanly so accents survive. */
export function decodeSheetBytes(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(buf);
  const utf8 = new TextDecoder("utf-8").decode(buf);
  return utf8.includes("�") ? new TextDecoder("windows-1252").decode(buf) : utf8;
}

function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const [tab, semi, comma] = [count("\t"), count(";"), count(",")];
  if (tab > 0 && tab >= semi && tab >= comma) return "\t";
  if (semi > comma) return ";"; // Excel in many European locales
  return ",";
}

export function parseDelimited(
  text: string,
  delimiter: string
): { rows: string[][]; unterminated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"' && field === "") {
      inQuotes = true;
    } else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return { rows, unterminated: inQuotes };
}

export function autoBaseLanguage(languages: string[]): string {
  return languages.find((l) => /^en([-_]|$)/i.test(l)) ?? languages[0] ?? "";
}

function summarise(label: string, items: string[]): string | null {
  if (items.length === 0) return null;
  const shown = items.slice(0, MAX_LISTED).join(", ");
  const more = items.length > MAX_LISTED ? ` and ${items.length - MAX_LISTED} more` : "";
  return `${label}: ${shown}${more}`;
}

export function parseSheet(input: string): Sheet {
  const empty: Sheet = { languages: [], hasSource: false, rows: [], warnings: [] };
  const text = input.replace(/^﻿/, "");
  if (!text.trim()) return empty;

  const { rows: raw, unterminated } = parseDelimited(text, detectDelimiter(text));
  const warnings: string[] = [];
  if (unterminated) {
    warnings.push(
      "A quoted cell was never closed, so the rest of the sheet may be merged into one cell. Check for a stray \" character."
    );
  }

  const header = (raw[0] ?? []).map((h) => h.trim());
  const keyCol = Math.max(0, header.findIndex((h) => h.toLowerCase() === "key"));
  const sourceCol = header.findIndex((h) => h.toLowerCase() === "source");

  const languages: string[] = [];
  const langCols: number[] = [];
  const seen = new Set<string>();
  const dupHeaders: string[] = [];
  header.forEach((name, idx) => {
    if (idx === keyCol || idx === sourceCol || name === "") return;
    let unique = name;
    for (let n = 2; seen.has(unique); n++) unique = `${name} (${n})`;
    if (unique !== name) dupHeaders.push(name);
    seen.add(unique);
    languages.push(unique);
    langCols.push(idx);
  });
  const w1 = summarise("Duplicate column headers were renamed", dupHeaders);
  if (w1) warnings.push(w1);
  if (languages.length === 0) {
    warnings.push(
      "No language columns found. The header row should look like: key, en-GB, it-IT, es"
    );
  }

  const rows: SheetRow[] = [];
  const seenKeys = new Set<string>();
  const dupKeys: string[] = [];
  let noKey = 0;

  for (const r of raw.slice(1)) {
    if (r.every((cell) => cell.trim() === "")) continue;
    const key = (r[keyCol] ?? "").trim();
    if (!key) {
      noKey++;
      continue;
    }
    const source = sourceCol >= 0 ? (r[sourceCol] ?? "").trim() : "";
    const id = `${source}\u0000${key}`;
    if (seenKeys.has(id)) dupKeys.push(source ? `${key} (${source})` : key);
    seenKeys.add(id);
    rows.push({ key, source, values: langCols.map((c) => r[c] ?? "") });
  }

  if (noKey > 0) warnings.push(`${noKey} row(s) with an empty key were skipped.`);
  const w2 = summarise("Duplicate keys (the last row wins)", dupKeys);
  if (w2) warnings.push(w2);

  return {
    languages,
    hasSource: sourceCol >= 0 && rows.some((r) => r.source !== ""),
    rows,
    warnings,
  };
}

/** Rebuilds nested objects from dotted keys. Null-prototype nodes keep keys
 *  like "__proto__" harmless. */
export function unflatten(entries: Iterable<[string, string]>): {
  tree: Tree;
  conflicts: string[];
} {
  const tree: Tree = Object.create(null);
  const conflicts: string[] = [];

  for (const [key, value] of entries) {
    const parts = key.split(".");
    if (parts.some((p) => p === "")) {
      conflicts.push(`"${key}" is not a valid dotted key`);
      continue;
    }
    let node = tree;
    let ok = true;
    for (let i = 0; i < parts.length - 1; i++) {
      const next = node[parts[i]];
      if (next === undefined) {
        const created: Tree = Object.create(null);
        node[parts[i]] = created;
        node = created;
      } else if (typeof next === "string") {
        conflicts.push(
          `"${key}" clashes with "${parts.slice(0, i + 1).join(".")}", which is already a text value`
        );
        ok = false;
        break;
      } else {
        node = next;
      }
    }
    if (!ok) continue;
    const last = parts[parts.length - 1];
    if (typeof node[last] === "object") {
      conflicts.push(`"${key}" clashes with keys nested under it`);
    } else {
      node[last] = value;
    }
  }
  return { tree, conflicts };
}

function safeSegment(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "_";
}

function sourceFileName(source: string): string {
  const base = safeSegment(source || "translations");
  return base.toLowerCase().endsWith(".json") ? base : `${base}.json`;
}

/** One JSON file per selected language (and per source, if the sheet has a
 *  `source` column). Row order follows the sheet. */
export function buildFiles(
  sheet: Sheet,
  languages: string[],
  options: { skipEmpty: boolean }
): OutFile[] {
  const files: OutFile[] = [];

  for (const language of languages) {
    const li = sheet.languages.indexOf(language);
    if (li < 0) continue;

    const groups = new Map<string, Map<string, string>>();
    for (const row of sheet.rows) {
      const group = sheet.hasSource ? row.source : "";
      let map = groups.get(group);
      if (!map) groups.set(group, (map = new Map()));
      const value = row.values[li];
      if (options.skipEmpty && value.trim() === "") continue;
      map.set(row.key, value);
    }

    for (const [source, map] of groups) {
      const { tree, conflicts } = unflatten(map);
      const name = sheet.hasSource
        ? `${safeSegment(language)}/${sourceFileName(source)}`
        : `${safeSegment(language)}.json`;
      files.push({
        name,
        language,
        source: sheet.hasSource ? sourceFileName(source) : "",
        keys: map.size - conflicts.length,
        json: JSON.stringify(tree, null, 2) + "\n",
        flat: map,
        issues: conflicts,
      });
    }
  }
  return files;
}

/** How complete a language column is compared with the base column. */
export function languageStats(
  sheet: Sheet,
  base: string,
  language: string
): LanguageStats | null {
  const bi = sheet.languages.indexOf(base);
  const li = sheet.languages.indexOf(language);
  if (bi < 0 || li < 0 || bi === li) return null;

  // The \u0000 prefix keeps ids unique across sources and safe as map keys.
  const baseMap: Record<string, string> = {};
  const langMap: Record<string, string> = {};
  for (const row of sheet.rows) {
    const id = `${row.source}\u0000${row.key}`;
    baseMap[id] = row.values[bi];
    langMap[id] = row.values[li];
  }
  const counts = countByStatus(compareLocales(baseMap, langMap));
  const n = (s: Status) => counts[s];
  return {
    ok: n("ok"),
    empty: n("empty"),
    same: n("same"),
    placeholder: n("placeholder"),
  };
}
