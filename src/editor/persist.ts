import type { LoadedFile, StatusFilter } from "./compare";
import { STATUS_ORDER } from "./compare";
import type { ExistingFile } from "./merge";
import type { ScanFile } from "./scan";
import type { BuildFile } from "./wide";

/**
 * "Remember my work": everything the user has loaded is mirrored to
 * localStorage (this browser only, nothing is uploaded). Saved data is
 * treated as untrusted: it may be corrupt, truncated or from another
 * version, so it is validated field by field and anything invalid falls back
 * to an empty default instead of breaking the app.
 */

export const STORAGE_KEY = "i18n-translation-tool/v1";

export type TabName = "parser" | "files" | "compare" | "build" | "import";
const TABS: TabName[] = ["parser", "files", "compare", "build", "import"];

export type CompareMode = "folder" | "files";

export interface ScanState {
  mode: CompareMode;
  /** Name of the folder the files came from (display only). */
  folderName: string;
  files: ScanFile[];
  baseLang: string; // "" = auto-detect
  /** Selected row of the summary: group id + language. */
  group: string;
  language: string;
  source: string; // "" = all files
  filter: StatusFilter;
}

export interface Persisted {
  tab: TabName;
  parser: { inputText: string; results: { key: string; value: string }[] };
  multi: { files: { name: string; content: Record<string, unknown> }[] };
  scan: ScanState;
  compare: {
    base: LoadedFile | null;
    targets: LoadedFile[];
    selected: number;
    filter: StatusFilter;
  };
  build: {
    files: BuildFile[];
    baseLang: string;
    onlyNeedsWork: boolean;
    includeSame: boolean;
  };
  import: {
    text: string;
    fileName: string;
    baseLang: string;
    excluded: string[];
    skipEmpty: boolean;
    preview: string;
    existing: ExistingFile[];
    mergeMap: Record<string, string>;
  };
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const bool = (v: unknown, fallback: boolean): boolean =>
  typeof v === "boolean" ? v : fallback;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown): string[] => list(v).filter((x): x is string => typeof x === "string");

/** Only string values survive; "__proto__" is dropped so it can't touch the prototype. */
function stringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isObj(v)) {
    for (const [k, val] of Object.entries(v)) {
      if (typeof val === "string" && k !== "__proto__") out[k] = val;
    }
  }
  return out;
}

function loadedFile(v: unknown): LoadedFile | null {
  if (!isObj(v) || typeof v.name !== "string") return null;
  const file: LoadedFile = { name: v.name, flat: stringMap(v.flat) };
  if (typeof v.path === "string") file.path = v.path;
  return file;
}

function buildFile(v: unknown): BuildFile | null {
  if (!isObj(v) || typeof v.path !== "string") return null;
  return { path: v.path, language: str(v.language), source: str(v.source), flat: stringMap(v.flat) };
}

function scanFile(v: unknown): ScanFile | null {
  if (!isObj(v) || typeof v.path !== "string" || typeof v.language !== "string") return null;
  if (v.language === "") return null;
  return {
    path: v.path,
    group: str(v.group),
    language: v.language,
    source: str(v.source),
    flat: stringMap(v.flat),
  };
}

function existingFile(v: unknown): ExistingFile | null {
  if (!isObj(v) || typeof v.path !== "string" || typeof v.text !== "string") return null;
  return { path: v.path, language: str(v.language), source: str(v.source), text: v.text };
}

const compact = <T>(items: (T | null)[]): T[] => items.filter((x): x is T => x !== null);

/** Validates raw localStorage text. Returns null when there is nothing usable. */
export function parsePersisted(raw: string | null): Persisted | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(data)) return null;

  const parser = isObj(data.parser) ? data.parser : {};
  const multi = isObj(data.multi) ? data.multi : {};
  const compare = isObj(data.compare) ? data.compare : {};
  const scan = isObj(data.scan) ? data.scan : {};
  const build = isObj(data.build) ? data.build : {};
  const imp = isObj(data.import) ? data.import : {};

  const targets = compact(list(compare.targets).map(loadedFile));
  const filters: string[] = ["all", ...STATUS_ORDER];
  const selected = typeof compare.selected === "number" ? Math.trunc(compare.selected) : 0;

  const mergeMap: Record<string, string> = {};
  if (isObj(imp.mergeMap)) {
    for (const [k, val] of Object.entries(imp.mergeMap)) {
      if (typeof val === "string" && k !== "__proto__") mergeMap[k] = val;
    }
  }

  return {
    tab: TABS.includes(data.tab as TabName) ? (data.tab as TabName) : "parser",
    parser: {
      inputText: str(parser.inputText),
      results: compact(
        list(parser.results).map((r) =>
          isObj(r) && typeof r.key === "string" && typeof r.value === "string"
            ? { key: r.key, value: r.value }
            : null
        )
      ),
    },
    multi: {
      files: compact(
        list(multi.files).map((f) =>
          isObj(f) && typeof f.name === "string" && isObj(f.content)
            ? { name: f.name, content: f.content }
            : null
        )
      ),
    },
    scan: {
      mode: scan.mode === "files" ? "files" : "folder",
      folderName: str(scan.folderName),
      files: compact(list(scan.files).map(scanFile)),
      baseLang: str(scan.baseLang),
      group: str(scan.group),
      language: str(scan.language),
      source: str(scan.source),
      filter: (filters.includes(scan.filter as string) ? scan.filter : "all") as StatusFilter,
    },
    compare: {
      base: loadedFile(compare.base),
      targets,
      selected: targets.length === 0 ? 0 : Math.min(Math.max(selected, 0), targets.length - 1),
      filter: (filters.includes(compare.filter as string) ? compare.filter : "all") as StatusFilter,
    },
    build: {
      files: compact(list(build.files).map(buildFile)),
      baseLang: str(build.baseLang),
      onlyNeedsWork: bool(build.onlyNeedsWork, false),
      includeSame: bool(build.includeSame, true),
    },
    import: {
      text: str(imp.text),
      fileName: str(imp.fileName),
      baseLang: str(imp.baseLang),
      excluded: strings(imp.excluded),
      skipEmpty: bool(imp.skipEmpty, true),
      preview: str(imp.preview),
      existing: compact(list(imp.existing).map(existingFile)),
      mergeMap,
    },
  };
}

/** True when there is anything worth offering to clear. */
export function hasWork(p: Persisted): boolean {
  return (
    p.parser.inputText !== "" ||
    p.parser.results.length > 0 ||
    p.multi.files.length > 0 ||
    p.scan.files.length > 0 ||
    p.compare.base !== null ||
    p.compare.targets.length > 0 ||
    p.build.files.length > 0 ||
    p.import.text !== "" ||
    p.import.existing.length > 0
  );
}

export interface PersistInput {
  tab: TabName;
  inputText: string;
  results: Persisted["parser"]["results"];
  uploaded: Persisted["multi"]["files"];
  scan: Persisted["scan"];
  compare: Persisted["compare"];
  build: Persisted["build"];
  importState: Persisted["import"];
}

/** Assembles the snapshot from the live stores. */
export function toPersisted(i: PersistInput): Persisted {
  return {
    tab: i.tab,
    parser: { inputText: i.inputText, results: i.results },
    multi: { files: i.uploaded },
    scan: i.scan,
    compare: i.compare,
    build: i.build,
    import: i.importState,
  };
}

/** Writes already-serialised text. Returns false if the browser refused
 *  (quota exceeded, storage disabled in private mode). */
export function saveRaw(raw: string): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
    return true;
  } catch {
    return false;
  }
}

export function savePersisted(p: Persisted): boolean {
  return saveRaw(JSON.stringify(p));
}

export function loadPersisted(): Persisted | null {
  try {
    return parsePersisted(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

export function clearPersisted(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nothing to clear */
  }
}
