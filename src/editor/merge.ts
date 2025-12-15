import { buildFiles, parseSheet } from "./sheet";
import type { MergeInfo, OutFile } from "./sheet";
import { guessLanguageSource } from "./wide";

/**
 * Merge mode for the Import Sheet tab: instead of generating a brand-new JSON
 * file, update an existing one. Rules, chosen so real files stay safe:
 *  - keys only present in the existing file are never deleted
 *  - an empty sheet cell never overwrites an existing value
 *  - non-text values (numbers, booleans, arrays, null) are never replaced
 *  - key order, indentation, line endings and trailing newline are preserved
 *  - a file with nothing to change is returned byte-for-byte
 */

export interface ExistingFile {
  path: string;
  language: string;
  source: string;
  text: string;
}

/** `mergeMap` value meaning "don't merge this file, generate it fresh". */
export const MERGE_NONE = "__none__";

type Obj = Record<string, unknown>;
type Leaf = { parent: Obj; key: string };

const BOM = "﻿";

const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function collectLeaves(node: Obj, prefix: string, out: Map<string, Leaf>) {
  for (const key of Object.keys(node)) {
    const flatKey = prefix ? `${prefix}.${key}` : key;
    const child = node[key];
    if (isObj(child)) collectLeaves(child, flatKey, out);
    else if (!out.has(flatKey)) out.set(flatKey, { parent: node, key });
  }
}

/** Adds a new dotted key, creating parents. Returns a problem or null. */
function insertKey(root: Obj, key: string, value: string): string | null {
  const segs = key.split(".");
  if (segs.some((s) => s === "" || s === "__proto__")) {
    return `"${key}" is not a valid key`;
  }
  let node = root;
  for (let i = 0; i < segs.length - 1; i++) {
    const next = has(node, segs[i]) ? node[segs[i]] : undefined;
    if (next === undefined) {
      const created: Obj = {};
      node[segs[i]] = created;
      node = created;
    } else if (isObj(next)) {
      node = next;
    } else {
      return `"${key}" clashes with existing text at "${segs.slice(0, i + 1).join(".")}"`;
    }
  }
  const last = segs[segs.length - 1];
  if (has(node, last)) return `"${key}" clashes with an existing entry`;
  node[last] = value;
  return null;
}

function detectIndent(text: string): string | number {
  const m = text.match(/^([ \t]+)"/m);
  return m ? m[1] : 2;
}

export type MergeOutcome =
  | { ok: true; json: string; info: MergeInfo; issues: string[] }
  | { ok: false; error: string };

export function mergeJson(
  existingText: string,
  updates: Map<string, string>,
  into: string
): MergeOutcome {
  const hasBom = existingText.startsWith(BOM);
  const body = hasBom ? existingText.slice(1) : existingText;

  let root: unknown;
  try {
    root = JSON.parse(body);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (!isObj(root)) return { ok: false, error: "top level must be a JSON object" };

  // Rendering that mimics the file's own style, to keep diffs minimal.
  const crlf = body.includes("\r\n");
  const indent = detectIndent(body);
  const trailingNewline = /\n$/.test(body);
  const render = (value: unknown) => {
    let out = JSON.stringify(value, null, indent);
    if (crlf) out = out.replace(/\n/g, "\r\n");
    if (trailingNewline) out += crlf ? "\r\n" : "\n";
    return (hasBom ? BOM : "") + out;
  };
  const note =
    render(root) === existingText
      ? undefined
      : "This file's formatting (indentation, escapes or inline arrays) will be normalised, so the diff may include whitespace changes.";

  const leaves = new Map<string, Leaf>();
  collectLeaves(root, "", leaves);

  const added: string[] = [];
  const changed: { key: string; from: string; to: string }[] = [];
  const issues: string[] = [];
  let matched = 0;
  let unchanged = 0;

  for (const [key, value] of updates) {
    const leaf = leaves.get(key);
    if (leaf) {
      matched++;
      if (value.trim() === "") continue; // empty never overwrites
      const current = leaf.parent[leaf.key];
      if (typeof current === "string") {
        if (current === value) {
          unchanged++;
        } else {
          changed.push({ key, from: current, to: value });
          leaf.parent[leaf.key] = value;
        }
      } else if (String(current) === value) {
        unchanged++;
      } else {
        issues.push(`Kept the existing non-text value for "${key}"`);
      }
    } else {
      const problem = insertKey(root, key, value);
      if (problem) issues.push(problem);
      else added.push(key);
    }
  }

  const info: MergeInfo = {
    into,
    added,
    changed,
    unchanged,
    untouched: leaves.size - matched,
    note,
  };
  if (added.length === 0 && changed.length === 0) {
    return { ok: true, json: existingText, info: { ...info, note: undefined }, issues };
  }
  return { ok: true, json: render(root), info, issues };
}

const norm = (s: string) => s.trim().toLowerCase().replace(/_/g, "-");

/** Finds the existing file for an output: same source, same language (or the
 *  same base language, e.g. it vs it-IT, if that is unambiguous). */
export function autoMatch(
  out: { language: string; source: string },
  existing: ExistingFile[]
): ExistingFile | undefined {
  const source = out.source.trim().toLowerCase();
  const sameSource = existing.filter((e) => e.source.trim().toLowerCase() === source);
  const lang = norm(out.language);
  const exact = sameSource.find((e) => norm(e.language) === lang);
  if (exact) return exact;
  const primary = lang.split("-")[0];
  const loose = sameSource.filter((e) => norm(e.language).split("-")[0] === primary);
  return loose.length === 1 ? loose[0] : undefined;
}

/** The file an output would merge into, honouring a manual choice. */
export function mergeTarget(
  out: OutFile,
  existing: ExistingFile[],
  mergeMap: Record<string, string>
): ExistingFile | undefined {
  const choice = mergeMap[out.name];
  if (choice === MERGE_NONE) return undefined;
  if (typeof choice === "string" && choice !== "") {
    return existing.find((e) => e.path === choice);
  }
  return autoMatch(out, existing);
}

export function applyMerge(
  files: OutFile[],
  existing: ExistingFile[],
  mergeMap: Record<string, string>
): OutFile[] {
  if (existing.length === 0) return files;
  return files.map((file) => {
    const target = mergeTarget(file, existing, mergeMap);
    if (!target) return file;
    const result = mergeJson(target.text, file.flat, target.path);
    if (!result.ok) {
      return {
        ...file,
        issues: [...file.issues, `Could not merge into ${target.path}: ${result.error}`],
      };
    }
    return {
      ...file,
      json: result.json,
      issues: [...file.issues, ...result.issues],
      merge: result.info,
    };
  });
}

/** Parse + build + merge in one call, for download handlers. */
export function filesForImport(
  text: string,
  excluded: string[],
  skipEmpty: boolean,
  existing: ExistingFile[],
  mergeMap: Record<string, string>
): OutFile[] {
  const sheet = parseSheet(text);
  const files = buildFiles(
    sheet,
    sheet.languages.filter((l) => !excluded.includes(l)),
    { skipEmpty }
  );
  return applyMerge(files, existing, mergeMap);
}

/** Reads existing target-language JSON files (kept as raw text so their
 *  formatting and non-text values survive the merge). */
export async function readExistingFiles(
  files: ArrayLike<File> | null | undefined
): Promise<{ loaded: ExistingFile[]; errors: string[] }> {
  const loaded: ExistingFile[] = [];
  const errors: string[] = [];
  if (!files) return { loaded, errors };

  for (const file of Array.from(files)) {
    if (!file.name.endsWith(".json")) continue;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text.startsWith(BOM) ? text.slice(1) : text);
      if (!isObj(parsed)) throw new Error("top level must be a JSON object");
      const path = file.webkitRelativePath || file.name;
      loaded.push({ path, ...guessLanguageSource(path), text });
    } catch (err) {
      errors.push(`${file.name}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return { loaded, errors };
}
