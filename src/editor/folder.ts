import { withPath } from "./drop";
import { IGNORED_DIRS } from "./scan";

/**
 * Folder access through the File System Access API (Chrome, Edge). Unlike a
 * plain folder input it hands back a handle, so the tool can re-read the same
 * folder after you edit files ("Rescan") without asking again, and skip
 * node_modules and friends instead of listing them. Where the API is missing
 * (Firefox, Safari) callers fall back to the ordinary folder input.
 */

type Permission = "granted" | "denied" | "prompt";

export interface DirHandle {
  kind: "directory";
  name: string;
  values(): AsyncIterable<DirHandle | FileHandle>;
  queryPermission?(opts: { mode: "read" }): Promise<Permission>;
  requestPermission?(opts: { mode: "read" }): Promise<Permission>;
}

interface FileHandle {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
}

type PickerWindow = Window & {
  showDirectoryPicker?: (opts?: { id?: string; mode?: "read" }) => Promise<DirHandle>;
};

export function canPickDirectory(): boolean {
  return typeof (window as PickerWindow).showDirectoryPicker === "function";
}

/** Opens the browser's folder picker. null if the user cancelled. */
export async function pickDirectory(): Promise<DirHandle | null> {
  try {
    const pick = (window as PickerWindow).showDirectoryPicker;
    if (!pick) return null;
    return await pick.call(window, { id: "i18n-locales", mode: "read" });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return null;
    throw err;
  }
}

/** Asks for read access again if the browser forgot it. Must run from a click. */
export async function ensureRead(handle: DirHandle): Promise<boolean> {
  const opts = { mode: "read" } as const;
  if ((await handle.queryPermission?.(opts)) === "granted") return true;
  return (await handle.requestPermission?.(opts)) === "granted";
}

/** Reads every .json file under the handle, as folder-relative File objects. */
export async function readDirectory(handle: DirHandle): Promise<File[]> {
  const out: File[] = [];
  const walk = async (dir: DirHandle, prefix: string) => {
    for await (const entry of dir.values()) {
      if (entry.kind === "directory") {
        if (!IGNORED_DIRS.has(entry.name)) await walk(entry, `${prefix}${entry.name}/`);
      } else if (/\.json$/i.test(entry.name)) {
        out.push(withPath(await entry.getFile(), `${prefix}${entry.name}`));
      }
    }
  };
  await walk(handle, `${handle.name}/`);
  return out;
}

// ---- Remembering the handle across visits (IndexedDB can store handles) ----

const DB = "i18n-translation-tool";
const STORE = "handles";
const KEY = "locales-folder";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function rememberHandle(handle: DirHandle): Promise<void> {
  try {
    await withStore("readwrite", (s) => s.put(handle, KEY));
  } catch {
    /* private mode or unsupported: Rescan just won't survive a reload */
  }
}

export async function recallHandle(): Promise<DirHandle | null> {
  try {
    const found = await withStore<unknown>("readonly", (s) => s.get(KEY));
    return found && typeof found === "object" && (found as DirHandle).kind === "directory"
      ? (found as DirHandle)
      : null;
  } catch {
    return null;
  }
}

export async function forgetHandle(): Promise<void> {
  try {
    await withStore("readwrite", (s) => s.delete(KEY));
  } catch {
    /* nothing to forget */
  }
}
