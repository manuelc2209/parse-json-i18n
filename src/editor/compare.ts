export interface LoadedFile {
  name: string;
  /** Folder-relative path when the file came from a folder picker. */
  path?: string;
  flat: Record<string, string>;
}

export type Status = "ok" | "missing" | "extra" | "same" | "empty" | "placeholder";

export interface CompareRow {
  key: string;
  base: string;
  target: string;
  status: Status;
}

export type StatusFilter = "all" | Status;

export const STATUS_ORDER: Status[] = [
  "missing",
  "empty",
  "same",
  "placeholder",
  "extra",
  "ok",
];

export const STATUS_LABELS: Record<Status, string> = {
  ok: "Translated",
  missing: "Missing",
  extra: "Extra",
  same: "Same as EN",
  empty: "Empty",
  placeholder: "Placeholder mismatch",
};

export const STATUS_STYLES: Record<Status, string> = {
  ok: "bg-green-100 text-green-800",
  missing: "bg-red-100 text-red-800",
  extra: "bg-gray-200 text-gray-700",
  same: "bg-amber-100 text-amber-800",
  empty: "bg-orange-100 text-orange-800",
  placeholder: "bg-purple-100 text-purple-800",
};

/** Statuses that still need a translator's attention. */
export const TODO_STATUSES: Status[] = ["missing", "empty", "same"];

export function flattenObject(
  obj: Record<string, any>,
  prefix = ""
): Record<string, string> {
  const flattened: Record<string, string> = {};

  Object.keys(obj).forEach((key) => {
    const value = obj[key];
    const newKey = prefix ? `${prefix}.${key}` : key;

    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      Object.assign(flattened, flattenObject(value, newKey));
    } else {
      flattened[newKey] = String(value);
    }
  });

  return flattened;
}

/** Reads `.json` files from a file input; non-JSON files are skipped. */
export async function readJsonFiles(
  files: ArrayLike<File> | null | undefined
): Promise<{ loaded: LoadedFile[]; errors: string[] }> {
  const loaded: LoadedFile[] = [];
  const errors: string[] = [];
  if (!files) return { loaded, errors };

  for (const file of Array.from(files)) {
    if (!file.name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(await file.text());
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("top level must be a JSON object");
      }
      loaded.push({
        name: file.name,
        path: file.webkitRelativePath || file.name,
        flat: flattenObject(parsed),
      });
    } catch (err) {
      errors.push(`${file.name}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return { loaded, errors };
}

// {name}, {{name}}, %s, %1$s, ${name}. ICU blocks like {n, plural, ...} are
// deliberately not matched: their inner text is legitimately translated.
const PLACEHOLDER_RE =
  /\{\{\s*[\w.]+\s*\}\}|\{\s*[\w.]+\s*\}|%(?:\d+\$)?[sdif@]|\$\{[^}]*\}/g;

function placeholderSignature(text: string): string {
  return (text.match(PLACEHOLDER_RE) ?? [])
    .map((p) => p.replace(/\s+/g, ""))
    .sort()
    .join("|");
}

export function classify(base: string, target: string): Status {
  if (target.trim() === "") return base.trim() === "" ? "ok" : "empty";
  if (placeholderSignature(base) !== placeholderSignature(target)) {
    return "placeholder";
  }
  // Only flag identical text if it contains letters ("123", "-" are fine).
  if (base === target && /\p{L}/u.test(base)) return "same";
  return "ok";
}

/** Compares a target locale against the base: base keys first, extras last. */
export function compareLocales(
  base: Record<string, string>,
  target: Record<string, string>
): CompareRow[] {
  const rows: CompareRow[] = [];

  // Presence is "the value is a string", not Object.hasOwn: the maps may be
  // Qwik store proxies (which report every key as own), and plain objects
  // inherit names like "constructor". Flattened values are always strings.
  const has = (map: Record<string, string>, key: string) =>
    typeof map[key] === "string";

  for (const [key, baseValue] of Object.entries(base)) {
    if (!has(target, key)) {
      rows.push({ key, base: baseValue, target: "", status: "missing" });
    } else {
      const targetValue = target[key];
      rows.push({
        key,
        base: baseValue,
        target: targetValue,
        status: classify(baseValue, targetValue),
      });
    }
  }

  for (const [key, targetValue] of Object.entries(target)) {
    if (!has(base, key)) {
      rows.push({ key, base: "", target: targetValue, status: "extra" });
    }
  }

  return rows;
}

export function countByStatus(rows: CompareRow[]): Record<Status, number> {
  const counts: Record<Status, number> = {
    ok: 0,
    missing: 0,
    extra: 0,
    same: 0,
    empty: 0,
    placeholder: 0,
  };
  rows.forEach((r) => counts[r.status]++);
  return counts;
}

export function filterRows<T extends CompareRow>(rows: T[], filter: StatusFilter): T[] {
  return filter === "all" ? rows : rows.filter((r) => r.status === filter);
}

export function toCSV(headers: string[], rows: string[][]): string {
  const esc = (cell: string) => `"${cell.replace(/"/g, '""')}"`;
  // BOM so Excel reads accented characters (IT, FR, ...) as UTF-8.
  return (
    "﻿" + [headers, ...rows].map((r) => r.map(esc).join(",")).join("\n")
  );
}

export function toTSV(headers: string[], rows: string[][]): string {
  // Quote only cells that need it (Excel's own rule) so multi-line strings
  // survive a round trip through a spreadsheet.
  const esc = (cell: string) =>
    /[\t\r\n"]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
  return [headers, ...rows].map((r) => r.map(esc).join("\t")).join("\n");
}

export function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.URL.revokeObjectURL(url);
}
