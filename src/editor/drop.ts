/**
 * Collects files from a drop event, including whole folders.
 *
 * Qwik runs `$` handlers asynchronously, and by then the browser has locked
 * the DataTransfer, so this must be called from a native listener while the
 * event is still being dispatched. Everything that needs the live event
 * (items, entries, files) is read synchronously at the top; only after that
 * does it go async to walk directories.
 */

// The File System Access entry API is only partly typed in lib.dom.
interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (ok: (f: File) => void, fail: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (e: FsEntry[]) => void, fail: (e: unknown) => void) => void };
}

type DtLike = {
  items?: ArrayLike<{ kind: string; webkitGetAsEntry?: () => FsEntry | null }>;
  files?: ArrayLike<File>;
};

export function withPath(file: File, path: string): File {
  // File.webkitRelativePath is read-only; shadow it so folder-relative paths
  // (en/courier.json) reach the language/source guesser like a folder picker's.
  Object.defineProperty(file, "webkitRelativePath", { value: path, configurable: true });
  return file;
}

function readFileEntry(entry: FsEntry): Promise<File | null> {
  return new Promise((resolve) => {
    if (!entry.file) return resolve(null);
    entry.file(
      (f) => resolve(withPath(f, entry.fullPath.replace(/^\/+/, ""))),
      () => resolve(null)
    );
  });
}

async function walk(entry: FsEntry, out: File[]): Promise<void> {
  if (entry.isFile) {
    const file = await readFileEntry(entry);
    if (file) out.push(file);
    return;
  }
  if (!entry.isDirectory || !entry.createReader) return;
  const reader = entry.createReader();
  // readEntries returns results in batches (about 100); keep going until empty.
  for (;;) {
    const batch = await new Promise<FsEntry[]>((resolve) =>
      reader.readEntries(resolve, () => resolve([]))
    );
    if (batch.length === 0) break;
    for (const child of batch) await walk(child, out);
  }
}

export async function collectDroppedFiles(dt: DtLike): Promise<File[]> {
  // Synchronous part: grab everything from the live event.
  const entries: FsEntry[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  const plainFiles = Array.from(dt.files ?? []);

  // Browsers without the entry API (or synthetic events): plain files only.
  if (entries.length === 0) return plainFiles;

  const out: File[] = [];
  for (const entry of entries) await walk(entry, out);
  // If walking found nothing (e.g. entries unreadable), don't lose plain files.
  return out.length > 0 ? out : plainFiles;
}

/** True when the drag carries files (as opposed to dragged text or links). */
export function dragHasFiles(dt: DataTransfer | null): boolean {
  return !!dt && Array.from(dt.types ?? []).includes("Files");
}
