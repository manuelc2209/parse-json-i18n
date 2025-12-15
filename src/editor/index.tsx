import {
  component$,
  useSignal,
  useStore,
  useVisibleTask$,
  $,
} from "@builder.io/qwik";
import {
  LuDownload,
  LuCopy,
  LuFileSpreadsheet,
  LuX,
  LuUpload,
  LuFolderOpen,
  LuRefreshCw,
} from "@qwikest/icons/lucide";
import {
  STATUS_LABELS,
  STATUS_ORDER,
  STATUS_STYLES,
  TODO_STATUSES,
  compareLocales,
  countByStatus,
  downloadText,
  filterRows,
  flattenObject,
  readJsonFiles,
  toCSV,
  toTSV,
} from "./compare";
import type { LoadedFile, StatusFilter } from "./compare";
import {
  autoBaseLanguage,
  buildFiles,
  decodeSheetBytes,
  languageStats,
  parseSheet,
} from "./sheet";
import {
  MERGE_NONE,
  applyMerge,
  autoMatch,
  filesForImport,
  readExistingFiles,
} from "./merge";
import type { ExistingFile } from "./merge";
import { downloadBytes, makeZip } from "./zip";
import { buildWideSheet, guessLanguageSource } from "./wide";
import { BTN_LABEL, BTN_PRIMARY, BTN_SECONDARY } from "./ui";
import type { BuildFile } from "./wide";
import { collectDroppedFiles, dragHasFiles } from "./drop";
import {
  clearPersisted,
  hasWork,
  loadPersisted,
  saveRaw,
  toPersisted,
} from "./persist";
import type { ScanState } from "./persist";
import {
  percentDone,
  pickSelection,
  readScanFiles,
  rowsForSource,
  runScan,
  scanLanguages,
} from "./scan";
import type { GroupResult, LanguageResult } from "./scan";
import {
  canPickDirectory,
  ensureRead,
  forgetHandle,
  pickDirectory,
  readDirectory,
  recallHandle,
  rememberHandle,
} from "./folder";

interface BuildState {
  files: BuildFile[];
  baseLang: string; // "" = auto-detect
  onlyNeedsWork: boolean;
  includeSame: boolean;
}

interface ImportState {
  text: string;
  fileName: string;
  baseLang: string; // "" = auto-detect
  excluded: string[];
  skipEmpty: boolean;
  preview: string;
  /** Existing target files to merge into (kept as raw text). */
  existing: ExistingFile[];
  /** output file name -> existing path, MERGE_NONE, or "" / unset = auto. */
  mergeMap: Record<string, string>;
}

interface CompareState {
  base: LoadedFile | null;
  targets: LoadedFile[];
  selected: number;
  filter: StatusFilter;
}

interface FileData {
  name: string;
  content: Record<string, any>;
}

interface TranslationRow {
  key: string;
  value: string;
  source: string;
}

export default component$(() => {
  const activeTab = useSignal<
    "parser" | "files" | "compare" | "build" | "import"
  >("parser");
  const build = useStore<BuildState>({
    files: [],
    baseLang: "",
    onlyNeedsWork: false,
    includeSame: true,
  });
  const toast = useSignal("");
  const notify = $((message: string) => {
    toast.value = message;
    setTimeout(() => {
      if (toast.value === message) toast.value = "";
    }, 2600);
  });
  const importState = useStore<ImportState>({
    text: "",
    fileName: "",
    baseLang: "",
    excluded: [],
    skipEmpty: true,
    preview: "",
    existing: [],
    mergeMap: {},
  });
  const compare = useStore<CompareState>({
    base: null,
    targets: [],
    selected: 0,
    filter: "all",
  });
  const scan = useStore<ScanState>({
    mode: "folder",
    folderName: "",
    files: [],
    baseLang: "",
    group: "",
    language: "",
    source: "",
    filter: "all",
  });
  // Browser supports remembering a folder, and one is remembered.
  const pickerSupported = useSignal(false);
  const canRescan = useSignal(false);
  const scanBusy = useSignal(false);
  const inputText = useSignal("");
  const results = useStore<{ key: string; value: string }[]>([]);
  const uploadedFiles = useStore<FileData[]>([]);
  const combinedResults = useStore<TranslationRow[]>([]);
  // Which drop zone a file drag is currently over ("" = none).
  const dragZone = useSignal("");
  const parseInput = $(() => {
    const lines = inputText.value.split("\n").filter((line) => line.trim());
    const parsed: { key: string; value: string }[] = [];

    lines.forEach((line) => {
      const trimmed = line.trim();
      let cleaned = trimmed.replace(/^["']|["'],?$/g, "");
      if (cleaned.includes(":")) {
        const colonIndex = cleaned.indexOf(":");
        let key = cleaned.substring(0, colonIndex).trim();
        let value = cleaned.substring(colonIndex + 1).trim();

        key = key.replace(/^["']|["']$/g, "");
        value = value.replace(/^["']|["']$/g, "");

        parsed.push({ key, value });
      }
    });

    results.splice(0, results.length, ...parsed);
  });

  const downloadCSVParser = $(() => {
    const csvContent = toCSV(
      ["key", "en-GB"],
      results.map((r) => [r.key, r.value])
    );

    const blob = new Blob([csvContent], { type: "text/csv" });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "translations.csv";
    a.click();
    window.URL.revokeObjectURL(url);
  });

  const copyToClipboardParser = $(async () => {
    const text = results.map((r) => `${r.key}\t${r.value}`).join("\n");
    await navigator.clipboard.writeText(text);
    notify("Copied! Paste straight into Excel (Ctrl+V)");
  });

  const downloadTSVParser = $(() => {
    const tsvContent = toTSV(
      ["key", "en-GB"],
      results.map((r) => [r.key, r.value])
    );

    const blob = new Blob([tsvContent], {
      type: "text/tab-separated-values",
    });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "translations.tsv";
    a.click();
    window.URL.revokeObjectURL(url);
  });

  const copyValuesOnlyParser = $(async () => {
    const text = results.map((r) => r.value).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      notify("Translations copied! Paste into your new language column");
    } catch (err) {
      notify("Failed to copy. Please try again.");
      console.error("Copy failed:", err);
    }
  });

  const processFiles = $(() => {
    const allTranslations: TranslationRow[] = [];

    uploadedFiles.forEach((file) => {
      const flattened = flattenObject(file.content);
      Object.entries(flattened).forEach(([key, value]) => {
        allTranslations.push({
          key,
          value,
          source: file.name,
        });
      });
    });

    combinedResults.splice(0, combinedResults.length, ...allTranslations);
  });

  // File pickers and drag-and-drop both end up here.
  const addMultiFiles = $(async (files: File[]) => {
    for (const file of files) {
      if (!file.name.endsWith(".json")) continue;
      try {
        const content = JSON.parse(await file.text());
        uploadedFiles.push({ name: file.name, content });
      } catch (err) {
        alert(`Failed to parse ${file.name}: ${err}`);
      }
    }
    await processFiles();
  });

  const handleFileInput = $(async (e: Event) => {
    const input = e.target as HTMLInputElement;
    await addMultiFiles(Array.from(input.files ?? []));
    input.value = "";
  });

  const removeFile = $((index: number) => {
    uploadedFiles.splice(index, 1);
    processFiles();
  });

  const clearAll = $(() => {
    uploadedFiles.splice(0, uploadedFiles.length);
    combinedResults.splice(0, combinedResults.length);
  });

  const downloadCSVFiles = $(() => {
    const csvContent = toCSV(
      ["key", "en-GB", "source"],
      combinedResults.map((r) => [r.key, r.value, r.source])
    );

    const blob = new Blob([csvContent], { type: "text/csv" });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "combined-translations.csv";
    a.click();
    window.URL.revokeObjectURL(url);
  });

  const copyToClipboardFiles = $(async () => {
    const text = combinedResults
      .map((r) => `${r.key}\t${r.value}\t${r.source}`)
      .join("\n");
    await navigator.clipboard.writeText(text);
    notify("Copied! Paste straight into Excel (Ctrl+V)");
  });

  const downloadTSVFiles = $(() => {
    const tsvContent = toTSV(
      ["key", "en-GB", "source"],
      combinedResults.map((r) => [r.key, r.value, r.source])
    );

    const blob = new Blob([tsvContent], {
      type: "text/tab-separated-values",
    });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "combined-translations.tsv";
    a.click();
    window.URL.revokeObjectURL(url);
  });

  const copyValuesOnlyFiles = $(async () => {
    const text = combinedResults.map((r) => r.value).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      notify("Translations copied! Paste into your new language column");
    } catch (err) {
      notify("Failed to copy. Please try again.");
      console.error("Copy failed:", err);
    }
  });

  const addCompareBase = $(async (files: File[]) => {
    const { loaded, errors } = await readJsonFiles(files);
    if (errors.length) alert(`Failed to parse:\n${errors.join("\n")}`);
    if (loaded.length) {
      compare.base = loaded[0];
      compare.filter = "all";
    }
  });

  const loadCompareBase = $(async (e: Event) => {
    const input = e.target as HTMLInputElement;
    await addCompareBase(Array.from(input.files ?? []));
    input.value = "";
  });

  const addCompareTargets = $(async (files: File[]) => {
    const { loaded, errors } = await readJsonFiles(files);
    if (errors.length) alert(`Failed to parse:\n${errors.join("\n")}`);
    loaded.forEach((file) => {
      const existing = compare.targets.findIndex((t) => t.name === file.name);
      if (existing >= 0) compare.targets[existing] = file;
      else compare.targets.push(file);
    });
  });

  const loadCompareTargets = $(async (e: Event) => {
    const input = e.target as HTMLInputElement;
    await addCompareTargets(Array.from(input.files ?? []));
    input.value = "";
  });

  const removeCompareTarget = $((index: number) => {
    compare.targets.splice(index, 1);
    compare.selected = Math.max(
      0,
      Math.min(compare.selected, compare.targets.length - 1)
    );
  });

  const clearCompare = $(() => {
    compare.base = null;
    compare.targets.splice(0, compare.targets.length);
    compare.selected = 0;
    compare.filter = "all";
  });

  const exportCompare = $((format: "csv" | "tsv") => {
    const target = compare.targets[compare.selected];
    if (!compare.base || !target) return;
    const rows = filterRows(
      compareLocales(compare.base.flat, target.flat),
      compare.filter
    ).map((r) => [r.key, r.base, r.target, STATUS_LABELS[r.status]]);
    const headers = ["key", compare.base.name, target.name, "status"];
    const stem = target.name.replace(/\.json$/, "");
    if (format === "csv") {
      downloadText(`compare-${stem}.csv`, toCSV(headers, rows), "text/csv");
    } else {
      downloadText(
        `compare-${stem}.tsv`,
        toTSV(headers, rows),
        "text/tab-separated-values"
      );
    }
  });

  const copyToTranslate = $(async () => {
    const target = compare.targets[compare.selected];
    if (!compare.base || !target) return;
    const text = compareLocales(compare.base.flat, target.flat)
      .filter((r) => TODO_STATUSES.includes(r.status))
      .map((r) => `${r.key}\t${r.base.replace(/[\t\r\n]+/g, " ")}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      notify("Copied key + EN text for every row that needs translating");
    } catch (err) {
      notify("Failed to copy. Please try again.");
      console.error("Copy failed:", err);
    }
  });

  // ---- Folder scan ---------------------------------------------------------
  const applyScan = $(
    async (files: File[], verb: "Scanned" | "Rescanned", keepSelection: boolean) => {
      const read = await readScanFiles(files);
      if (read.files.length === 0) {
        notify(
          read.errors.length
            ? `Could not read ${read.errors[0]}`
            : "No locale files found. Pick the folder that holds your language folders (en/, it/...) or files like en.json."
        );
        return false;
      }
      scan.files = read.files;
      scan.mode = "folder";
      scan.folderName = read.files[0].path.split(/[\\/]/)[0];
      if (!scanLanguages(read.files).includes(scan.baseLang)) scan.baseLang = "";
      if (!keepSelection) {
        scan.group = "";
        scan.language = "";
        scan.source = "";
        scan.filter = "all";
      }
      const languages = scanLanguages(read.files).length;
      const notes = [
        read.errors.length ? `${read.errors.length} unreadable` : "",
        read.skipped ? `${read.skipped} unrelated .json skipped` : "",
      ].filter(Boolean);
      notify(
        `${verb} ${read.files.length} files in ${languages} languages${
          notes.length ? ` (${notes.join(", ")})` : ""
        }`
      );
      if (read.errors.length) console.warn("Unreadable files:", read.errors);
      return true;
    }
  );

  const addScanFiles = $(async (files: File[]) => {
    scanBusy.value = true;
    try {
      await applyScan(files, "Scanned", false);
    } finally {
      scanBusy.value = false;
    }
  });

  const loadScanInput = $(async (e: Event) => {
    const input = e.target as HTMLInputElement;
    await addScanFiles(Array.from(input.files ?? []));
    input.value = "";
  });

  const chooseScanFolder = $(async () => {
    if (scanBusy.value) return;
    const handle = await pickDirectory();
    if (!handle) return;
    scanBusy.value = true;
    try {
      const files = await readDirectory(handle);
      if (await applyScan(files, "Scanned", false)) {
        await rememberHandle(handle);
        canRescan.value = true;
      }
    } catch (err) {
      notify(`Could not read the folder: ${err instanceof Error ? err.message : err}`);
    } finally {
      scanBusy.value = false;
    }
  });

  const rescanFolder = $(async () => {
    if (scanBusy.value) return;
    const handle = await recallHandle();
    if (!handle) {
      canRescan.value = false;
      notify("The remembered folder is gone. Choose it again.");
      return;
    }
    scanBusy.value = true;
    try {
      if (!(await ensureRead(handle))) {
        notify("Reading the folder was not allowed, so it was not rescanned.");
        return;
      }
      await applyScan(await readDirectory(handle), "Rescanned", true);
    } catch (err) {
      notify(
        `Could not read the folder (moved or deleted?): ${err instanceof Error ? err.message : err}`
      );
    } finally {
      scanBusy.value = false;
    }
  });

  const clearScan = $(async () => {
    scan.files = [];
    scan.folderName = "";
    scan.baseLang = "";
    scan.group = "";
    scan.language = "";
    scan.source = "";
    scan.filter = "all";
    canRescan.value = false;
    await forgetHandle();
  });

  const exportScan = $((format: "csv" | "tsv") => {
    const sel = pickSelection(runScan(scan.files, scan.baseLang), scan.group, scan.language);
    if (!sel) return;
    const rows = filterRows(rowsForSource(sel.lang, scan.source), scan.filter).map((r) => [
      r.source,
      r.key,
      r.base,
      r.target,
      STATUS_LABELS[r.status],
    ]);
    const headers = ["file", "key", sel.group.base, sel.lang.language, "status"];
    const stem = `compare-${sel.group.label ? `${sel.group.label}-` : ""}${sel.lang.language}`;
    if (format === "csv") downloadText(`${stem}.csv`, toCSV(headers, rows), "text/csv");
    else downloadText(`${stem}.tsv`, toTSV(headers, rows), "text/tab-separated-values");
  });

  // Everything that still needs attention, across every group and language.
  const exportScanIssues = $(() => {
    const rows: string[][] = [];
    for (const g of runScan(scan.files, scan.baseLang)) {
      for (const l of g.languages) {
        for (const r of l.rows) {
          if (r.status === "ok") continue;
          rows.push([g.label, l.language, r.source, r.key, r.base, r.target, STATUS_LABELS[r.status]]);
        }
      }
    }
    downloadText(
      "compare-all-issues.csv",
      toCSV(["group", "language", "file", "key", "base", "translation", "status"], rows),
      "text/csv"
    );
  });

  const copyScanToTranslate = $(async () => {
    const sel = pickSelection(runScan(scan.files, scan.baseLang), scan.group, scan.language);
    if (!sel) return;
    const withFile = sel.group.baseFiles > 1 && scan.source === "";
    const text = rowsForSource(sel.lang, scan.source)
      .filter((r) => TODO_STATUSES.includes(r.status))
      .map((r) => {
        const base = r.base.replace(/[\t\r\n]+/g, " ");
        return withFile ? `${r.source}\t${r.key}\t${base}` : `${r.key}\t${base}`;
      })
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      notify("Copied every row that needs translating");
    } catch (err) {
      notify("Failed to copy. Please try again.");
      console.error("Copy failed:", err);
    }
  });

  // Hands the selected group's files to the Build Sheet tab.
  const sendScanToBuild = $(() => {
    const sel = pickSelection(runScan(scan.files, scan.baseLang), scan.group, scan.language);
    if (!sel) return;
    build.files = scan.files
      .filter((f) => f.group === sel.group.id)
      .map((f) => ({ path: f.path, language: f.language, source: f.source, flat: { ...f.flat } }));
    build.baseLang = sel.group.base;
    activeTab.value = "build";
    notify(`Sent ${build.files.length} files to Build Sheet`);
  });

  const addBuildFiles = $(async (files: File[]) => {
    const { loaded, errors } = await readJsonFiles(files);
    if (errors.length) alert(`Failed to parse:\n${errors.join("\n")}`);
    loaded.forEach((file) => {
      const path = file.path ?? file.name;
      const guess = guessLanguageSource(path);
      const entry: BuildFile = { path, ...guess, flat: file.flat };
      const existing = build.files.findIndex((f) => f.path === path);
      if (existing >= 0) build.files[existing] = entry;
      else build.files.push(entry);
    });
  });

  const loadBuildFiles = $(async (e: Event) => {
    const input = e.target as HTMLInputElement;
    await addBuildFiles(Array.from(input.files ?? []));
    input.value = "";
  });

  const removeBuildFile = $((index: number) => {
    build.files.splice(index, 1);
  });

  const clearBuild = $(() => {
    build.files.splice(0, build.files.length);
    build.baseLang = "";
  });

  const exportBuild = $(async (format: "csv" | "tsv" | "copy") => {
    const sheet = buildWideSheet(build.files, build.baseLang, {
      onlyNeedsWork: build.onlyNeedsWork,
      includeSame: build.includeSame,
    });
    if (sheet.rows.length === 0) return;
    const stem = build.onlyNeedsWork
      ? "translation-sheet-needs-work"
      : "translation-sheet";
    if (format === "csv") {
      downloadText(`${stem}.csv`, toCSV(sheet.headers, sheet.rows), "text/csv");
    } else if (format === "tsv") {
      downloadText(
        `${stem}.tsv`,
        toTSV(sheet.headers, sheet.rows),
        "text/tab-separated-values"
      );
    } else {
      try {
        await navigator.clipboard.writeText(toTSV(sheet.headers, sheet.rows));
        notify("Copied! Paste straight into Excel (Ctrl+V)");
      } catch (err) {
        notify("Failed to copy. Please try again.");
        console.error("Copy failed:", err);
      }
    }
  });

  const addSheetFile = $(async (file: File) => {
    importState.text = decodeSheetBytes(await file.arrayBuffer());
    importState.fileName = file.name;
    importState.baseLang = "";
    importState.excluded = [];
    importState.preview = "";
    importState.mergeMap = {};
  });

  const loadSheetFile = $(async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) await addSheetFile(file);
    input.value = "";
  });

  const clearSheet = $(() => {
    importState.text = "";
    importState.fileName = "";
    importState.baseLang = "";
    importState.excluded = [];
    importState.preview = "";
    importState.mergeMap = {};
  });

  const addExistingFiles = $(async (files: File[]) => {
    const { loaded, errors } = await readExistingFiles(files);
    if (errors.length) alert(`Failed to read:\n${errors.join("\n")}`);
    loaded.forEach((file) => {
      const at = importState.existing.findIndex((f) => f.path === file.path);
      if (at >= 0) importState.existing[at] = file;
      else importState.existing.push(file);
    });
  });

  const loadExistingFiles = $(async (e: Event) => {
    const input = e.target as HTMLInputElement;
    await addExistingFiles(Array.from(input.files ?? []));
    input.value = "";
  });

  const removeExistingFile = $((index: number) => {
    const removed = importState.existing[index]?.path;
    importState.existing.splice(index, 1);
    // Forget manual choices that pointed at the removed file.
    const kept: Record<string, string> = {};
    for (const [name, choice] of Object.entries(importState.mergeMap)) {
      if (choice !== removed) kept[name] = choice;
    }
    importState.mergeMap = kept;
  });

  const clearExisting = $(() => {
    importState.existing.splice(0, importState.existing.length);
    importState.mergeMap = {};
  });

  const downloadImportZip = $(() => {
    const files = filesForImport(
      importState.text,
      importState.excluded,
      importState.skipEmpty,
      importState.existing,
      importState.mergeMap
    );
    if (files.length === 0) return;
    downloadBytes(
      "translations.zip",
      makeZip(files.map((f) => ({ name: f.name, content: f.json }))),
      "application/zip"
    );
  });

  const downloadImportFile = $((name: string) => {
    const file = filesForImport(
      importState.text,
      importState.excluded,
      importState.skipEmpty,
      importState.existing,
      importState.mergeMap
    ).find((f) => f.name === name);
    if (file) {
      downloadText(
        file.name.split("/").pop() ?? file.name,
        file.json,
        "application/json"
      );
    }
  });

  // ---- Drag and drop -------------------------------------------------------
  // Native listeners on purpose: Qwik runs $ handlers asynchronously, by which
  // time the browser has locked the drop's file list, and it can't cancel the
  // event in time to allow the drop. Files are read synchronously here, then
  // handed to the same functions the file pickers use.
  useVisibleTask$(
    ({ cleanup }) => {
      const zoneOf = (e: DragEvent) =>
        e.target instanceof Element
          ? e.target.closest<HTMLElement>("[data-dropzone]")
          : null;

      const onOver = (e: DragEvent) => {
        if (!dragHasFiles(e.dataTransfer)) return;
        e.preventDefault(); // never let the browser open a dropped file
        const zone = zoneOf(e);
        if (e.dataTransfer) e.dataTransfer.dropEffect = zone ? "copy" : "none";
        dragZone.value = zone?.dataset.dropzone ?? "";
      };

      const onLeave = (e: DragEvent) => {
        if (!e.relatedTarget) dragZone.value = ""; // left the window
      };

      const route = async (zone: string, files: File[]) => {
        if (files.length === 0) return;
        const jsonZones = [
          "multi",
          "compare-folder",
          "compare-base",
          "compare-targets",
          "build",
          "import-existing",
        ];
        if (
          jsonZones.includes(zone) &&
          !files.some((f) => f.name.endsWith(".json"))
        ) {
          notify("Only .json files can be dropped here");
          return;
        }
        switch (zone) {
          case "multi":
            return addMultiFiles(files);
          case "compare-folder":
            return addScanFiles(files);
          case "compare-base":
            return addCompareBase(files);
          case "compare-targets":
            return addCompareTargets(files);
          case "build":
            return addBuildFiles(files);
          case "import-existing":
            return addExistingFiles(files);
          case "import-sheet": {
            const sheet = files.find((f) => /\.(csv|tsv|txt)$/i.test(f.name));
            if (sheet) return addSheetFile(sheet);
            notify("Drop a .csv, .tsv or .txt sheet here");
          }
        }
      };

      const onDrop = (e: DragEvent) => {
        if (!dragHasFiles(e.dataTransfer) || !e.dataTransfer) return;
        e.preventDefault();
        const zone = zoneOf(e)?.dataset.dropzone ?? "";
        dragZone.value = "";
        if (!zone) return;
        // collectDroppedFiles reads the live event synchronously before going async.
        collectDroppedFiles(e.dataTransfer).then((files) => route(zone, files));
      };

      window.addEventListener("dragover", onOver);
      window.addEventListener("dragleave", onLeave);
      window.addEventListener("drop", onDrop);
      cleanup(() => {
        window.removeEventListener("dragover", onOver);
        window.removeEventListener("dragleave", onLeave);
        window.removeEventListener("drop", onDrop);
      });
    },
    { strategy: "document-ready" }
  );

  // ---- Remember my work ----------------------------------------------------
  const restored = useSignal(false);
  const saveWarned = useSignal(false);

  useVisibleTask$(
    () => {
      pickerSupported.value = canPickDirectory();
      if (canPickDirectory()) {
        recallHandle().then((handle) => {
          canRescan.value = handle !== null;
        });
      }
      const saved = loadPersisted();
      if (saved) {
        activeTab.value = saved.tab;
        inputText.value = saved.parser.inputText;
        results.splice(0, results.length, ...saved.parser.results);
        uploadedFiles.splice(0, uploadedFiles.length, ...saved.multi.files);
        combinedResults.splice(
          0,
          combinedResults.length,
          ...saved.multi.files.flatMap((f) =>
            Object.entries(flattenObject(f.content)).map(([key, value]) => ({
              key,
              value,
              source: f.name,
            }))
          )
        );
        scan.mode = saved.scan.mode;
        scan.folderName = saved.scan.folderName;
        scan.files = saved.scan.files;
        scan.baseLang = saved.scan.baseLang;
        scan.group = saved.scan.group;
        scan.language = saved.scan.language;
        scan.source = saved.scan.source;
        scan.filter = saved.scan.filter;
        compare.base = saved.compare.base;
        compare.targets = saved.compare.targets;
        compare.selected = saved.compare.selected;
        compare.filter = saved.compare.filter;
        build.files = saved.build.files;
        build.baseLang = saved.build.baseLang;
        build.onlyNeedsWork = saved.build.onlyNeedsWork;
        build.includeSame = saved.build.includeSame;
        importState.text = saved.import.text;
        importState.fileName = saved.import.fileName;
        importState.baseLang = saved.import.baseLang;
        importState.excluded = saved.import.excluded;
        importState.skipEmpty = saved.import.skipEmpty;
        importState.preview = saved.import.preview;
        importState.existing = saved.import.existing;
        importState.mergeMap = saved.import.mergeMap;
        if (hasWork(saved)) notify("Restored your previous session");
      }
      restored.value = true;
    },
    { strategy: "document-ready" }
  );

  useVisibleTask$(
    ({ track, cleanup }) => {
      if (!track(() => restored.value)) return; // don't overwrite before restoring
      // Reading every field here is what subscribes this task to changes.
      const snapshot = track(() =>
        JSON.stringify(
          toPersisted({
            tab: activeTab.value,
            inputText: inputText.value,
            results,
            uploaded: uploadedFiles,
            scan,
            compare,
            build,
            importState,
          })
        )
      );
      const timer = setTimeout(() => {
        if (!hasWork(JSON.parse(snapshot))) {
          clearPersisted();
        } else if (!saveRaw(snapshot) && !saveWarned.value) {
          saveWarned.value = true;
          notify(
            "Your files are too large to remember in this browser, so they won't survive a refresh."
          );
        }
      }, 300);
      cleanup(() => clearTimeout(timer));
    },
    { strategy: "document-ready" }
  );

  const resetAll = $(() => {
    inputText.value = "";
    results.splice(0, results.length);
    uploadedFiles.splice(0, uploadedFiles.length);
    combinedResults.splice(0, combinedResults.length);
    scan.files = [];
    scan.folderName = "";
    scan.baseLang = "";
    scan.group = "";
    scan.language = "";
    scan.source = "";
    scan.filter = "all";
    canRescan.value = false;
    forgetHandle();
    compare.base = null;
    compare.targets = [];
    compare.selected = 0;
    compare.filter = "all";
    build.files = [];
    build.baseLang = "";
    build.onlyNeedsWork = false;
    build.includeSame = true;
    importState.text = "";
    importState.fileName = "";
    importState.baseLang = "";
    importState.excluded = [];
    importState.skipEmpty = true;
    importState.preview = "";
    importState.existing = [];
    importState.mergeMap = {};
    saveWarned.value = false;
    clearPersisted();
    notify("Cleared everything, including saved work");
  });

  const anyWork = hasWork(
    toPersisted({
      tab: activeTab.value,
      inputText: inputText.value,
      results,
      uploaded: uploadedFiles,
      scan,
      compare,
      build,
      importState,
    })
  );

  const scanActive =
    activeTab.value === "compare" && scan.mode === "folder" && scan.files.length > 0;
  const scanGroups: GroupResult[] = scanActive ? runScan(scan.files, scan.baseLang) : [];
  const scanSel = pickSelection(scanGroups, scan.group, scan.language);
  const scanSourceRows = scanSel ? rowsForSource(scanSel.lang, scan.source) : [];
  const scanCounts = countByStatus(scanSourceRows);
  const scanVisible = filterRows(scanSourceRows, scan.filter);
  const scanAllLanguages = scanActive ? scanLanguages(scan.files) : [];
  const scanIssueTotal = scanGroups.reduce(
    (n, g) =>
      n + g.languages.reduce((m, l) => m + l.rows.filter((r) => r.status !== "ok").length, 0),
    0
  );
  const scanSources = scanSel
    ? [...new Set(scanSel.lang.rows.map((r) => r.source))]
    : [];

  const buildSheet =
    activeTab.value === "build" && build.files.length > 0
      ? buildWideSheet(build.files, build.baseLang, {
          onlyNeedsWork: build.onlyNeedsWork,
          includeSame: build.includeSame,
        })
      : null;

  const importActive = activeTab.value === "import";
  const importSheet = importActive ? parseSheet(importState.text) : null;
  const importBase = importSheet
    ? importSheet.languages.includes(importState.baseLang)
      ? importState.baseLang
      : autoBaseLanguage(importSheet.languages)
    : "";
  const importFiles = importSheet
    ? applyMerge(
        buildFiles(
          importSheet,
          importSheet.languages.filter((l) => !importState.excluded.includes(l)),
          { skipEmpty: importState.skipEmpty }
        ),
        importState.existing,
        importState.mergeMap
      )
    : [];
  const hasExisting = importState.existing.length > 0;
  const importPreview =
    importFiles.find((f) => f.name === importState.preview) ?? importFiles[0];

  const compareTarget = compare.targets[compare.selected];
  const compareAllRows =
    compare.base && compareTarget
      ? compareLocales(compare.base.flat, compareTarget.flat)
      : [];
  const compareCounts = countByStatus(compareAllRows);
  const compareVisibleRows = filterRows(compareAllRows, compare.filter);

  return (
    <div class="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100 p-3 sm:p-6">
      <div class="max-w-7xl mx-auto">
        <div class="bg-white rounded-xl shadow-xl p-4 sm:p-8">
          <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 mb-6">
            <div>
              <h1 class="text-3xl font-bold text-gray-800 mb-2">
                i18n Translation Tool
              </h1>
              <p class="text-gray-600">
                Parse JSON strings, combine translation files, or compare a
                language against EN
              </p>
            </div>
            {anyWork && (
              <button
                onClick$={resetAll}
                title="Your files are remembered in this browser only (nothing is uploaded). This clears them."
                class="text-sm text-gray-500 hover:text-red-600 underline decoration-dotted underline-offset-4"
              >
                Clear saved work
              </button>
            )}
          </div>

          {/* Tabs */}
          <div class="flex gap-1 mb-6 border-b border-gray-200 overflow-x-auto [scrollbar-width:thin]">
            <button
              onClick$={(_, el) => {
                activeTab.value = "parser";
                el.scrollIntoView({ inline: "center", block: "nearest" });
              }}
              class={`px-5 py-3 font-medium whitespace-nowrap transition-colors border-b-2 ${
                activeTab.value === "parser"
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-gray-600 hover:text-gray-800 hover:border-gray-300"
              }`}
            >
              String Parser
            </button>
            <button
              onClick$={(_, el) => {
                activeTab.value = "files";
                el.scrollIntoView({ inline: "center", block: "nearest" });
              }}
              class={`px-5 py-3 font-medium whitespace-nowrap transition-colors border-b-2 ${
                activeTab.value === "files"
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-gray-600 hover:text-gray-800 hover:border-gray-300"
              }`}
            >
              Multi-File Upload
            </button>
            <button
              onClick$={(_, el) => {
                activeTab.value = "compare";
                el.scrollIntoView({ inline: "center", block: "nearest" });
              }}
              class={`px-5 py-3 font-medium whitespace-nowrap transition-colors border-b-2 ${
                activeTab.value === "compare"
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-gray-600 hover:text-gray-800 hover:border-gray-300"
              }`}
            >
              Compare Locales
            </button>
            <button
              onClick$={(_, el) => {
                activeTab.value = "build";
                el.scrollIntoView({ inline: "center", block: "nearest" });
              }}
              class={`px-5 py-3 font-medium whitespace-nowrap transition-colors border-b-2 ${
                activeTab.value === "build"
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-gray-600 hover:text-gray-800 hover:border-gray-300"
              }`}
            >
              Build Sheet
            </button>
            <button
              onClick$={(_, el) => {
                activeTab.value = "import";
                el.scrollIntoView({ inline: "center", block: "nearest" });
              }}
              class={`px-5 py-3 font-medium whitespace-nowrap transition-colors border-b-2 ${
                activeTab.value === "import"
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-gray-600 hover:text-gray-800 hover:border-gray-300"
              }`}
            >
              Import Sheet
            </button>
          </div>

          {/* STRING PARSER TAB */}
          {activeTab.value === "parser" && (
            <>
              <div class="grid lg:grid-cols-2 gap-6 mb-6">
                <div>
                  <label class="block text-sm font-medium text-gray-700 mb-2">
                    Input JSON Strings
                  </label>
                  <textarea
                    value={inputText.value}
                    onInput$={(e) =>
                      (inputText.value = (
                        e.target as HTMLTextAreaElement
                      ).value)
                    }
                    class="w-full h-96 p-4 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono text-sm"
                    placeholder='Paste your JSON strings here, e.g.:
"key1": "value1",
"key2": "value2"'
                  />
                </div>

                <div>
                  <label class="block text-sm font-medium text-gray-700 mb-2">
                    Parsed Results ({results.length} items)
                  </label>
                  <div class="h-96 overflow-y-auto border border-gray-300 rounded-lg bg-gray-50">
                    {results.length === 0 ? (
                      <div class="flex items-center justify-center h-full text-gray-400">
                        Results will appear here...
                      </div>
                    ) : (
                      <table class="w-full text-sm">
                        <thead class="bg-gray-200 sticky top-0">
                          <tr>
                            <th class="px-4 py-2 text-left font-semibold">
                              Key
                            </th>
                            <th class="px-4 py-2 text-left font-semibold">
                              en-GB
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {results.map((r, idx) => (
                            <tr
                              key={idx}
                              class={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}
                            >
                              <td class="px-4 py-2 border-t border-gray-200 font-mono text-xs">
                                {r.key}
                              </td>
                              <td class="px-4 py-2 border-t border-gray-200 text-xs">
                                {r.value}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              </div>

              <div class="flex flex-wrap gap-4">
                <button
                  onClick$={parseInput}
                  class={BTN_PRIMARY}
                >
                  <LuFileSpreadsheet class="w-5 h-5" /> Parse Strings
                </button>

                {results.length > 0 && (
                  <>
                    <button
                      onClick$={copyToClipboardParser}
                      class={BTN_SECONDARY}
                    >
                      <LuCopy class="w-5 h-5" /> Copy for Excel
                    </button>

                    <button
                      onClick$={copyValuesOnlyParser}
                      class={BTN_SECONDARY}
                    >
                      <LuCopy class="w-5 h-5" /> Copy Translations Only
                    </button>

                    <button
                      onClick$={downloadCSVParser}
                      class={BTN_SECONDARY}
                    >
                      <LuDownload class="w-5 h-5" /> Download CSV
                    </button>

                    <button
                      onClick$={downloadTSVParser}
                      class={BTN_SECONDARY}
                    >
                      <LuDownload class="w-5 h-5" /> Download TSV
                    </button>
                  </>
                )}
              </div>
            </>
          )}

          {/* MULTI-FILE UPLOAD TAB */}
          {activeTab.value === "files" && (
            <>
              {/* Drag & Drop Zone */}
              <div
                data-dropzone="multi"
                class={`border-2 border-dashed rounded-lg p-8 mb-6 transition-colors ${
                  dragZone.value === "multi"
                    ? "border-blue-500 bg-blue-50"
                    : "border-gray-300 bg-gray-50"
                }`}
              >
                <div class="flex flex-col items-center justify-center text-center">
                  <LuUpload class="w-12 h-12 text-gray-400 mb-4" />
                  <p class="text-lg font-medium text-gray-700 mb-2">
                    Drop JSON files here
                  </p>
                  <p class="text-sm text-gray-500 mb-4">
                    or click to browse (courier.json, driver.json, etc.)
                  </p>
                  <label class={BTN_LABEL}>
                    Choose Files
                    <input
                      type="file"
                      multiple
                      accept=".json"
                      class="sr-only"
                      onChange$={handleFileInput}
                    />
                  </label>
                </div>
              </div>

              {/* Uploaded Files */}
              {uploadedFiles.length > 0 && (
                <div class="mb-6">
                  <div class="flex items-center justify-between mb-3">
                    <h2 class="text-lg font-semibold text-gray-800">
                      Uploaded Files ({uploadedFiles.length})
                    </h2>
                    <button
                      onClick$={clearAll}
                      class="text-sm text-red-600 hover:text-red-700 font-medium"
                    >
                      Clear All
                    </button>
                  </div>
                  <div class="flex flex-wrap gap-2">
                    {uploadedFiles.map((file, idx) => (
                      <div
                        key={idx}
                        class="flex items-center gap-2 px-4 py-2 bg-blue-100 text-blue-800 rounded-full"
                      >
                        <span class="text-sm font-medium">{file.name}</span>
                        <button
                          onClick$={() => removeFile(idx)}
                          class="hover:bg-blue-200 rounded-full p-1 transition-colors"
                        >
                          <LuX class="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Results Table */}
              <div class="mb-6">
                <label class="block text-sm font-medium text-gray-700 mb-2">
                  Combined Results ({combinedResults.length} translations)
                </label>
                <div class="h-96 overflow-y-auto border border-gray-300 rounded-lg bg-gray-50">
                  {combinedResults.length === 0 ? (
                    <div class="flex items-center justify-center h-full text-gray-400">
                      Upload JSON files to see combined translations...
                    </div>
                  ) : (
                    <table class="w-full text-sm">
                      <thead class="bg-gray-200 sticky top-0">
                        <tr>
                          <th class="px-4 py-2 text-left font-semibold">Key</th>
                          <th class="px-4 py-2 text-left font-semibold">
                            en-GB
                          </th>
                          <th class="px-4 py-2 text-left font-semibold">
                            Source
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {combinedResults.map((r, idx) => (
                          <tr
                            key={idx}
                            class={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}
                          >
                            <td class="px-4 py-2 border-t border-gray-200 font-mono text-xs">
                              {r.key}
                            </td>
                            <td class="px-4 py-2 border-t border-gray-200 text-xs">
                              {r.value}
                            </td>
                            <td class="px-4 py-2 border-t border-gray-200 text-xs text-gray-500">
                              {r.source}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              {combinedResults.length > 0 && (
                <div class="flex flex-wrap gap-4">
                  <button
                    onClick$={copyToClipboardFiles}
                    class={BTN_SECONDARY}
                  >
                    <LuCopy class="w-5 h-5" /> Copy for Excel
                  </button>

                  <button
                    onClick$={copyValuesOnlyFiles}
                    class={BTN_SECONDARY}
                  >
                    <LuCopy class="w-5 h-5" /> Copy Translations Only
                  </button>

                  <button
                    onClick$={downloadCSVFiles}
                    class={BTN_SECONDARY}
                  >
                    <LuDownload class="w-5 h-5" /> Download CSV
                  </button>

                  <button
                    onClick$={downloadTSVFiles}
                    class={BTN_SECONDARY}
                  >
                    <LuDownload class="w-5 h-5" /> Download TSV
                  </button>
                </div>
              )}
            </>
          )}

          {/* COMPARE LOCALES TAB */}
          {activeTab.value === "compare" && (
            <>
              <div
                class="inline-flex rounded-lg border border-gray-300 bg-gray-100 p-1 mb-6 text-sm font-medium"
                role="group"
                aria-label="Comparison mode"
              >
                <button
                  onClick$={() => (scan.mode = "folder")}
                  aria-pressed={scan.mode === "folder"}
                  class={`rounded-md px-4 py-1.5 transition-colors ${
                    scan.mode === "folder"
                      ? "bg-white text-blue-700 shadow-sm"
                      : "text-gray-600 hover:text-gray-800"
                  }`}
                >
                  Scan a folder
                </button>
                <button
                  onClick$={() => (scan.mode = "files")}
                  aria-pressed={scan.mode === "files"}
                  class={`rounded-md px-4 py-1.5 transition-colors ${
                    scan.mode === "files"
                      ? "bg-white text-blue-700 shadow-sm"
                      : "text-gray-600 hover:text-gray-800"
                  }`}
                >
                  Single files
                </button>
              </div>

              {scan.mode === "folder" && (
                <>
                  <div
                    data-dropzone="compare-folder"
                    class={`border-2 border-dashed rounded-lg p-6 mb-6 transition-colors ${
                      dragZone.value === "compare-folder"
                        ? "border-blue-500 bg-blue-50"
                        : "border-gray-300 bg-gray-50"
                    }`}
                  >
                    <p class="text-sm font-medium text-gray-700 mb-1">
                      Pick your locales folder
                    </p>
                    <p class="text-xs text-gray-500 mb-3">
                      Every language folder inside is compared against the base
                      language automatically (en/common.json vs it/common.json,
                      and so on). Works with locales/&lt;lang&gt;/&lt;file&gt;.json,
                      locales/&lt;country&gt;/&lt;lang&gt;/&lt;file&gt;.json and
                      locales/&lt;lang&gt;.json. node_modules is skipped. Files are
                      read in your browser and never uploaded.
                    </p>
                    <div class="flex flex-wrap items-center gap-3">
                      {pickerSupported.value ? (
                        <button
                          onClick$={chooseScanFolder}
                          disabled={scanBusy.value}
                          class={`${BTN_PRIMARY} !px-4 !py-2 disabled:opacity-60`}
                        >
                          <LuFolderOpen class="w-4 h-4" /> Choose folder
                        </button>
                      ) : (
                        <label class={BTN_LABEL}>
                          Choose folder
                          <input
                            type="file"
                            class="sr-only"
                            onChange$={loadScanInput}
                            {...{ webkitdirectory: true }}
                          />
                        </label>
                      )}
                      {canRescan.value && (
                        <button
                          onClick$={rescanFolder}
                          disabled={scanBusy.value}
                          class={`${BTN_SECONDARY} !px-4 !py-2 disabled:opacity-60`}
                          title="Read the same folder again after you edit the files"
                        >
                          <LuRefreshCw class="w-4 h-4" /> Rescan
                        </button>
                      )}
                      {scan.folderName && (
                        <span class="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-medium">
                          {scan.folderName} ({scan.files.length} files)
                        </span>
                      )}
                      {scan.files.length > 0 && (
                        <button
                          onClick$={clearScan}
                          class="text-sm text-red-600 hover:text-red-700 font-medium"
                        >
                          Clear All
                        </button>
                      )}
                      {scanBusy.value && (
                        <span class="text-sm text-gray-500">Reading...</span>
                      )}
                    </div>
                    {!pickerSupported.value && (
                      <p class="text-xs text-gray-500 mt-3">
                        This browser can't remember a folder, so there is no
                        Rescan button; choose it again after editing. Chrome and
                        Edge can rescan.
                      </p>
                    )}
                  </div>

                  {scan.files.length === 0 ? (
                    <div class="flex items-center justify-center h-40 border border-gray-300 rounded-lg bg-gray-50 text-gray-400 text-center px-4">
                      Choose or drop a locales folder to compare every language...
                    </div>
                  ) : (
                    <>
                      <div class="flex flex-wrap items-center gap-x-6 gap-y-2 mb-4 text-sm text-gray-600">
                        <label class="flex items-center gap-2">
                          Base language
                          <select
                            class="border border-gray-300 rounded-md bg-white px-2 py-1 text-sm"
                            value={scan.baseLang}
                            onChange$={(_, el) => (scan.baseLang = el.value)}
                          >
                            <option value="" selected={scan.baseLang === ""}>
                              Auto
                            </option>
                            {scanAllLanguages.map((l) => (
                              <option key={l} value={l} selected={scan.baseLang === l}>
                                {l}
                              </option>
                            ))}
                          </select>
                        </label>
                        <span>
                          {scanGroups.length > 1
                            ? `${scanGroups.length} groups, `
                            : ""}
                          {scanAllLanguages.length} languages
                        </span>
                      </div>

                      <div class="mb-6 overflow-x-auto border border-gray-300 rounded-lg">
                        <table class="w-full text-sm">
                          <thead class="bg-gray-200">
                            <tr>
                              {scanGroups.length > 1 && (
                                <th class="px-4 py-2 text-left font-semibold">
                                  Group
                                </th>
                              )}
                              <th class="px-4 py-2 text-left font-semibold">
                                Language
                              </th>
                              <th class="px-4 py-2 text-left font-semibold min-w-40">
                                Translated
                              </th>
                              {STATUS_ORDER.filter((s) => s !== "ok").map((s) => (
                                <th
                                  key={s}
                                  class="px-3 py-2 text-left font-semibold whitespace-nowrap"
                                >
                                  {STATUS_LABELS[s]}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {scanGroups.map((g: GroupResult) =>
                              g.languages.length === 0 ? (
                                <tr key={`${g.id}:none`} class="bg-white">
                                  {scanGroups.length > 1 && (
                                    <td class="px-4 py-2 border-t border-gray-200 font-medium">
                                      {g.label}
                                    </td>
                                  )}
                                  <td
                                    colSpan={7}
                                    class="px-4 py-2 border-t border-gray-200 text-gray-400"
                                  >
                                    Only {g.base} here ({g.baseKeys} keys in{" "}
                                    {g.baseFiles} files), nothing to compare.
                                  </td>
                                </tr>
                              ) : (
                                g.languages.map((l: LanguageResult) => {
                                  const selected =
                                    scanSel?.group.id === g.id &&
                                    scanSel.lang.language === l.language;
                                  const pct = percentDone(l);
                                  return (
                                    <tr
                                      key={`${g.id}:${l.language}`}
                                      class={`cursor-pointer ${
                                        selected
                                          ? "bg-blue-50 outline-2 -outline-offset-2 outline-blue-400"
                                          : "bg-white hover:bg-gray-50"
                                      }`}
                                      onClick$={() => {
                                        scan.group = g.id;
                                        scan.language = l.language;
                                        scan.source = "";
                                        scan.filter = "all";
                                      }}
                                    >
                                      {scanGroups.length > 1 && (
                                        <td class="px-4 py-2 border-t border-gray-200 font-medium">
                                          {g.label}
                                        </td>
                                      )}
                                      <td class="px-4 py-2 border-t border-gray-200 font-mono text-xs">
                                        <button
                                          class="font-mono"
                                          aria-pressed={selected}
                                          onClick$={() => {
                                            scan.group = g.id;
                                            scan.language = l.language;
                                            scan.source = "";
                                            scan.filter = "all";
                                          }}
                                        >
                                          {l.language}
                                        </button>
                                      </td>
                                      <td class="px-4 py-2 border-t border-gray-200">
                                        <div class="flex items-center gap-2">
                                          <div class="h-2 w-24 rounded-full bg-gray-200 overflow-hidden">
                                            <div
                                              class={`h-full ${
                                                pct >= 90
                                                  ? "bg-green-500"
                                                  : pct >= 50
                                                    ? "bg-amber-500"
                                                    : "bg-red-500"
                                              }`}
                                              style={{ width: `${pct}%` }}
                                            />
                                          </div>
                                          <span class="text-xs text-gray-700 tabular-nums">
                                            {pct}%
                                          </span>
                                        </div>
                                      </td>
                                      {STATUS_ORDER.filter((s) => s !== "ok").map((s) => (
                                        <td
                                          key={s}
                                          class="px-3 py-2 border-t border-gray-200 text-xs"
                                        >
                                          {l.counts[s] > 0 ? (
                                            <span
                                              class={`px-2 py-0.5 rounded-full font-medium ${STATUS_STYLES[s]}`}
                                            >
                                              {l.counts[s]}
                                            </span>
                                          ) : (
                                            <span class="text-gray-300">0</span>
                                          )}
                                        </td>
                                      ))}
                                    </tr>
                                  );
                                })
                              )
                            )}
                          </tbody>
                        </table>
                      </div>

                      {scanSel && (
                        <>
                          <div class="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
                            <h3 class="text-lg font-semibold text-gray-800">
                              {scanSel.group.label ? `${scanSel.group.label} · ` : ""}
                              {scanSel.lang.language}{" "}
                              <span class="text-gray-500 font-normal">
                                vs {scanSel.group.base}
                              </span>
                            </h3>
                            {scanSel.lang.missingFiles.length > 0 && (
                              <span class="text-sm text-red-700">
                                No file for: {scanSel.lang.missingFiles.join(", ")}
                              </span>
                            )}
                            {scanSel.lang.extraFiles.length > 0 && (
                              <span class="text-sm text-gray-600">
                                Not in {scanSel.group.base}:{" "}
                                {scanSel.lang.extraFiles.join(", ")}
                              </span>
                            )}
                            {scanSources.length > 1 && (
                              <label class="ml-auto flex items-center gap-2 text-sm text-gray-600">
                                File
                                <select
                                  class="border border-gray-300 rounded-md bg-white px-2 py-1 text-sm"
                                  value={scan.source}
                                  onChange$={(_, el) => (scan.source = el.value)}
                                >
                                  <option value="" selected={scan.source === ""}>
                                    All files
                                  </option>
                                  {scanSources.map((s) => (
                                    <option key={s} value={s} selected={scan.source === s}>
                                      {s}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                          </div>

                          <div class="flex flex-wrap gap-2 mb-4">
                            <button
                              onClick$={() => (scan.filter = "all")}
                              class={`px-3 py-1 rounded-full text-sm font-medium border ${
                                scan.filter === "all"
                                  ? "bg-gray-800 text-white border-gray-800"
                                  : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
                              }`}
                            >
                              All ({scanSourceRows.length})
                            </button>
                            {STATUS_ORDER.map((status) => (
                              <button
                                key={status}
                                onClick$={() => (scan.filter = status)}
                                class={`px-3 py-1 rounded-full text-sm font-medium border ${
                                  scan.filter === status
                                    ? "bg-gray-800 text-white border-gray-800"
                                    : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
                                }`}
                              >
                                {STATUS_LABELS[status]} ({scanCounts[status]})
                              </button>
                            ))}
                          </div>

                          <div class="h-96 overflow-y-auto border border-gray-300 rounded-lg bg-gray-50 mb-6">
                            {scanVisible.length === 0 ? (
                              <div class="flex items-center justify-center h-full text-gray-400">
                                No rows match this filter.
                              </div>
                            ) : (
                              <table class="w-full text-sm">
                                <thead class="bg-gray-200 sticky top-0">
                                  <tr>
                                    {scanSources.length > 1 && (
                                      <th class="px-4 py-2 text-left font-semibold">
                                        File
                                      </th>
                                    )}
                                    <th class="px-4 py-2 text-left font-semibold">
                                      Key
                                    </th>
                                    <th class="px-4 py-2 text-left font-semibold">
                                      {scanSel.group.base}
                                    </th>
                                    <th class="px-4 py-2 text-left font-semibold">
                                      {scanSel.lang.language}
                                    </th>
                                    <th class="px-4 py-2 text-left font-semibold">
                                      Status
                                    </th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {scanVisible.map((r, idx) => (
                                    <tr
                                      key={`${r.source}:${r.status}:${r.key}`}
                                      class={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}
                                    >
                                      {scanSources.length > 1 && (
                                        <td class="px-4 py-2 border-t border-gray-200 text-xs text-gray-500">
                                          {r.source}
                                        </td>
                                      )}
                                      <td class="px-4 py-2 border-t border-gray-200 font-mono text-xs">
                                        {r.key}
                                      </td>
                                      <td class="px-4 py-2 border-t border-gray-200 text-xs">
                                        {r.base}
                                      </td>
                                      <td class="px-4 py-2 border-t border-gray-200 text-xs">
                                        {r.target}
                                      </td>
                                      <td class="px-4 py-2 border-t border-gray-200 text-xs whitespace-nowrap">
                                        <span
                                          class={`px-2 py-0.5 rounded-full font-medium ${STATUS_STYLES[r.status]}`}
                                        >
                                          {STATUS_LABELS[r.status]}
                                        </span>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </div>

                          <div class="flex flex-wrap gap-4">
                            <button onClick$={copyScanToTranslate} class={BTN_SECONDARY}>
                              <LuCopy class="w-5 h-5" /> Copy To-Translate List
                            </button>
                            <button
                              onClick$={() => exportScan("csv")}
                              class={BTN_SECONDARY}
                            >
                              <LuDownload class="w-5 h-5" /> Download CSV
                            </button>
                            <button
                              onClick$={() => exportScan("tsv")}
                              class={BTN_SECONDARY}
                            >
                              <LuDownload class="w-5 h-5" /> Download TSV
                            </button>
                            <button
                              onClick$={exportScanIssues}
                              class={BTN_SECONDARY}
                              title="Every row that is not translated, for all languages in the scan"
                            >
                              <LuDownload class="w-5 h-5" /> All issues, every
                              language ({scanIssueTotal})
                            </button>
                            <button onClick$={sendScanToBuild} class={BTN_SECONDARY}>
                              <LuFileSpreadsheet class="w-5 h-5" /> Send to Build
                              Sheet
                            </button>
                          </div>
                        </>
                      )}
                    </>
                  )}
                </>
              )}

              {scan.mode === "files" && (
              <>
              <div class="grid md:grid-cols-2 gap-6 mb-6">
                <div
                  data-dropzone="compare-base"
                  class={`border-2 border-dashed rounded-lg p-6 transition-colors ${
                    dragZone.value === "compare-base"
                      ? "border-blue-500 bg-blue-50"
                      : "border-gray-300 bg-gray-50"
                  }`}
                >
                  <p class="text-sm font-medium text-gray-700 mb-1">
                    1. Base file (EN)
                  </p>
                  <p class="text-xs text-gray-500 mb-3">
                    The source of truth every other file is compared against.
                    Choose it or drop it here.
                  </p>
                  <div class="flex flex-wrap items-center gap-3">
                    <label class={BTN_LABEL}>
                      Choose base file
                      <input
                        type="file"
                        accept=".json"
                        class="sr-only"
                        onChange$={loadCompareBase}
                      />
                    </label>
                    {compare.base && (
                      <span class="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-medium">
                        {compare.base.name} (
                        {Object.keys(compare.base.flat).length} keys)
                      </span>
                    )}
                  </div>
                </div>

                <div
                  data-dropzone="compare-targets"
                  class={`border-2 border-dashed rounded-lg p-6 transition-colors ${
                    dragZone.value === "compare-targets"
                      ? "border-blue-500 bg-blue-50"
                      : "border-gray-300 bg-gray-50"
                  }`}
                >
                  <p class="text-sm font-medium text-gray-700 mb-1">
                    2. Target language file(s)
                  </p>
                  <p class="text-xs text-gray-500 mb-3">
                    Add one or more, e.g. it.json, fr.json. Re-adding a file
                    with the same name replaces it.
                  </p>
                  <div class="flex flex-wrap items-center gap-3">
                    <label class={BTN_LABEL}>
                      Add target files
                      <input
                        type="file"
                        multiple
                        accept=".json"
                        class="sr-only"
                        onChange$={loadCompareTargets}
                      />
                    </label>
                    {compare.targets.map((file, idx) => (
                      <div
                        key={file.name}
                        class={`flex items-center gap-1 pl-3 pr-1 py-1 rounded-full text-sm font-medium border ${
                          idx === compare.selected
                            ? "bg-blue-600 text-white border-blue-600"
                            : "bg-white text-blue-800 border-blue-200"
                        }`}
                      >
                        <button onClick$={() => (compare.selected = idx)}>
                          {file.name}
                        </button>
                        <button
                          aria-label={`Remove ${file.name}`}
                          onClick$={() => removeCompareTarget(idx)}
                          class="rounded-full p-1 hover:bg-black/10"
                        >
                          <LuX class="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {(compare.base || compare.targets.length > 0) && (
                <div class="mb-4 text-right">
                  <button
                    onClick$={clearCompare}
                    class="text-sm text-red-600 hover:text-red-700 font-medium"
                  >
                    Clear All
                  </button>
                </div>
              )}

              {!compare.base || !compareTarget ? (
                <div class="flex items-center justify-center h-48 border border-gray-300 rounded-lg bg-gray-50 text-gray-400 text-center px-4">
                  Choose a base file and at least one target file to compare...
                </div>
              ) : (
                <>
                  <div class="flex flex-wrap gap-2 mb-4">
                    <button
                      onClick$={() => (compare.filter = "all")}
                      class={`px-3 py-1 rounded-full text-sm font-medium border ${
                        compare.filter === "all"
                          ? "bg-gray-800 text-white border-gray-800"
                          : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
                      }`}
                    >
                      All ({compareAllRows.length})
                    </button>
                    {STATUS_ORDER.map((status) => (
                      <button
                        key={status}
                        onClick$={() => (compare.filter = status)}
                        class={`px-3 py-1 rounded-full text-sm font-medium border ${
                          compare.filter === status
                            ? "bg-gray-800 text-white border-gray-800"
                            : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
                        }`}
                      >
                        {STATUS_LABELS[status]} ({compareCounts[status]})
                      </button>
                    ))}
                  </div>

                  <div class="h-96 overflow-y-auto border border-gray-300 rounded-lg bg-gray-50 mb-6">
                    {compareVisibleRows.length === 0 ? (
                      <div class="flex items-center justify-center h-full text-gray-400">
                        No rows match this filter.
                      </div>
                    ) : (
                      <table class="w-full text-sm">
                        <thead class="bg-gray-200 sticky top-0">
                          <tr>
                            <th class="px-4 py-2 text-left font-semibold">
                              Key
                            </th>
                            <th class="px-4 py-2 text-left font-semibold">
                              {compare.base.name}
                            </th>
                            <th class="px-4 py-2 text-left font-semibold">
                              {compareTarget.name}
                            </th>
                            <th class="px-4 py-2 text-left font-semibold">
                              Status
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {compareVisibleRows.map((r, idx) => (
                            <tr
                              key={`${r.status}:${r.key}`}
                              class={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}
                            >
                              <td class="px-4 py-2 border-t border-gray-200 font-mono text-xs">
                                {r.key}
                              </td>
                              <td class="px-4 py-2 border-t border-gray-200 text-xs">
                                {r.base}
                              </td>
                              <td class="px-4 py-2 border-t border-gray-200 text-xs">
                                {r.target}
                              </td>
                              <td class="px-4 py-2 border-t border-gray-200 text-xs whitespace-nowrap">
                                <span
                                  class={`px-2 py-0.5 rounded-full font-medium ${STATUS_STYLES[r.status]}`}
                                >
                                  {STATUS_LABELS[r.status]}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>

                  <div class="flex flex-wrap gap-4">
                    <button
                      onClick$={copyToTranslate}
                      class={BTN_SECONDARY}
                    >
                      <LuCopy class="w-5 h-5" /> Copy To-Translate List
                    </button>

                    <button
                      onClick$={() => exportCompare("csv")}
                      class={BTN_SECONDARY}
                    >
                      <LuDownload class="w-5 h-5" /> Download CSV
                    </button>

                    <button
                      onClick$={() => exportCompare("tsv")}
                      class={BTN_SECONDARY}
                    >
                      <LuDownload class="w-5 h-5" /> Download TSV
                    </button>
                  </div>
                </>
              )}
              </>
              )}
            </>
          )}

          {/* BUILD SHEET TAB */}
          {activeTab.value === "build" && (
            <>
              <div class="grid lg:grid-cols-2 gap-6 mb-6">
                <div
                  data-dropzone="build"
                  class={`border-2 border-dashed rounded-lg p-6 transition-colors ${
                    dragZone.value === "build"
                      ? "border-blue-500 bg-blue-50"
                      : "border-gray-300 bg-gray-50"
                  }`}
                >
                  <p class="text-sm font-medium text-gray-700 mb-1">
                    Add your JSON files: EN plus every language you have
                  </p>
                  <p class="text-xs text-gray-500 mb-3">
                    Pick or drop files (en.json, it.json...) or a whole folder
                    (en/courier.json, it/courier.json...). Language and source
                    are guessed from the name and can be edited below.
                  </p>
                  <div class="flex flex-wrap items-center gap-3">
                    <label class={BTN_LABEL}>
                      Choose files
                      <input
                        type="file"
                        multiple
                        accept=".json"
                        class="sr-only"
                        onChange$={loadBuildFiles}
                      />
                    </label>
                    <label class={BTN_LABEL}>
                      Choose folder
                      <input
                        type="file"
                        class="sr-only"
                        onChange$={loadBuildFiles}
                        {...{ webkitdirectory: true }}
                      />
                    </label>
                    {build.files.length > 0 && (
                      <button
                        onClick$={clearBuild}
                        class="text-sm text-red-600 hover:text-red-700 font-medium"
                      >
                        Clear All
                      </button>
                    )}
                  </div>
                </div>

                <div class="text-sm text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-4">
                  <p class="font-medium text-gray-800 mb-2">What you get</p>
                  <ul class="list-disc pl-5 space-y-1">
                    <li>
                      One sheet: <code>key</code>, one column per language, and
                      a <code>source</code> column when you have several files
                      per language.
                    </li>
                    <li>
                      Existing translations are filled in; gaps stay blank for
                      translators.
                    </li>
                    <li>
                      Send it out, then bring the answer back with the{" "}
                      <strong>Import Sheet</strong> tab.
                    </li>
                  </ul>
                </div>
              </div>

              {build.files.length > 0 && (
                <div class="mb-6 overflow-x-auto border border-gray-300 rounded-lg">
                  <table class="w-full text-sm">
                    <thead class="bg-gray-200">
                      <tr>
                        <th class="px-4 py-2 text-left font-semibold">File</th>
                        <th class="px-4 py-2 text-left font-semibold">
                          Language
                        </th>
                        <th class="px-4 py-2 text-left font-semibold">
                          Source
                        </th>
                        <th class="px-4 py-2 text-left font-semibold">Keys</th>
                        <th class="px-4 py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {build.files.map((f, idx) => (
                        <tr
                          key={f.path}
                          class={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}
                        >
                          <td class="px-4 py-2 border-t border-gray-200 font-mono text-xs">
                            {f.path}
                          </td>
                          <td class="px-4 py-2 border-t border-gray-200">
                            <input
                              type="text"
                              aria-label={`Language of ${f.path}`}
                              value={f.language}
                              onInput$={(e) =>
                                (build.files[idx].language = (
                                  e.target as HTMLInputElement
                                ).value)
                              }
                              class="w-32 px-2 py-1 border border-gray-300 rounded text-xs"
                            />
                          </td>
                          <td class="px-4 py-2 border-t border-gray-200">
                            <input
                              type="text"
                              aria-label={`Source of ${f.path}`}
                              value={f.source}
                              placeholder="(none)"
                              onInput$={(e) =>
                                (build.files[idx].source = (
                                  e.target as HTMLInputElement
                                ).value)
                              }
                              class="w-40 px-2 py-1 border border-gray-300 rounded text-xs"
                            />
                          </td>
                          <td class="px-4 py-2 border-t border-gray-200 text-xs">
                            {Object.keys(f.flat).length}
                          </td>
                          <td class="px-4 py-2 border-t border-gray-200 text-right">
                            <button
                              aria-label={`Remove ${f.path}`}
                              onClick$={() => removeBuildFile(idx)}
                              class="p-1 rounded hover:bg-gray-200"
                            >
                              <LuX class="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {buildSheet && buildSheet.warnings.length > 0 && (
                <div class="mb-6 border border-amber-300 bg-amber-50 text-amber-900 rounded-lg p-4 text-sm space-y-1">
                  {buildSheet.warnings.map((w) => (
                    <p key={w}>{w}</p>
                  ))}
                </div>
              )}

              {buildSheet && buildSheet.languages.length > 0 ? (
                <>
                  <div class="flex flex-wrap items-center gap-x-6 gap-y-3 mb-4 text-sm text-gray-700">
                    <label class="flex items-center gap-2">
                      Base language
                      <select
                        aria-label="Base language"
                        onChange$={(_, el) => (build.baseLang = el.value)}
                        class="px-2 py-1 border border-gray-300 rounded"
                      >
                        {buildSheet.languages.map((l) => (
                          <option key={l} value={l} selected={l === buildSheet.base}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label class="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={build.onlyNeedsWork}
                        onChange$={(_, el) => (build.onlyNeedsWork = el.checked)}
                      />
                      Only keys that need translating
                    </label>
                    {build.onlyNeedsWork && (
                      <label class="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={build.includeSame}
                          onChange$={(_, el) => (build.includeSame = el.checked)}
                        />
                        Count text identical to base as untranslated
                      </label>
                    )}
                  </div>

                  <p class="text-sm text-gray-600 mb-2">
                    {buildSheet.rows.length} rows × {buildSheet.languages.length}{" "}
                    languages · {buildSheet.needsWork} of{" "}
                    {buildSheet.totalKeys} keys need translating
                  </p>
                  {build.onlyNeedsWork && (
                    <p class="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2 mb-2">
                      This is a partial sheet for translators. Importing it
                      generates JSON containing only these keys, so keep your
                      full files and copy the new translations across.
                    </p>
                  )}

                  <div class="max-h-96 overflow-auto border border-gray-300 rounded-lg bg-gray-50 mb-6">
                    {buildSheet.rows.length === 0 ? (
                      <div class="flex items-center justify-center h-32 text-gray-400">
                        Nothing needs translating.
                      </div>
                    ) : (
                      <table class="w-full text-sm">
                        <thead class="bg-gray-200 sticky top-0">
                          <tr>
                            {buildSheet.headers.map((h) => (
                              <th
                                key={h}
                                class="px-4 py-2 text-left font-semibold whitespace-nowrap"
                              >
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {buildSheet.rows.slice(0, 100).map((row, idx) => (
                            <tr
                              key={`${idx}:${row[0]}`}
                              class={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}
                            >
                              {row.map((cell, c) => (
                                <td
                                  key={c}
                                  class={`px-4 py-2 border-t border-gray-200 text-xs ${
                                    c === 0 ? "font-mono" : ""
                                  }`}
                                >
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                  {buildSheet.rows.length > 100 && (
                    <p class="text-xs text-gray-500 -mt-4 mb-6">
                      Showing the first 100 rows; exports contain all{" "}
                      {buildSheet.rows.length}.
                    </p>
                  )}

                  {buildSheet.rows.length > 0 && (
                    <div class="flex flex-wrap gap-4">
                      <button
                        onClick$={() => exportBuild("copy")}
                        class={BTN_SECONDARY}
                      >
                        <LuCopy class="w-5 h-5" /> Copy for Excel
                      </button>
                      <button
                        onClick$={() => exportBuild("csv")}
                        class={BTN_PRIMARY}
                      >
                        <LuDownload class="w-5 h-5" /> Download CSV
                      </button>
                      <button
                        onClick$={() => exportBuild("tsv")}
                        class={BTN_SECONDARY}
                      >
                        <LuDownload class="w-5 h-5" /> Download TSV
                      </button>
                    </div>
                  )}
                </>
              ) : (
                !buildSheet && (
                  <div class="flex items-center justify-center h-32 border border-gray-300 rounded-lg bg-gray-50 text-gray-400 text-center px-4">
                    Add JSON files to build a multi-language sheet...
                  </div>
                )
              )}
            </>
          )}

          {/* IMPORT SHEET TAB */}
          {activeTab.value === "import" && importSheet && (
            <>
              <div class="grid lg:grid-cols-2 gap-6 mb-6">
                <div
                  data-dropzone="import-sheet"
                  class={`rounded-lg transition-colors ${
                    dragZone.value === "import-sheet"
                      ? "ring-2 ring-blue-500 ring-offset-4 bg-blue-50"
                      : ""
                  }`}
                >
                  <label class="block text-sm font-medium text-gray-700 mb-2">
                    Paste from Excel, or choose or drop a CSV / TSV file
                  </label>
                  <textarea
                    value={importState.text}
                    onInput$={(e) => {
                      importState.text = (e.target as HTMLTextAreaElement).value;
                      importState.fileName = "";
                    }}
                    class="w-full h-56 p-4 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono text-xs whitespace-pre"
                    placeholder={
                      "key\ten-GB\tit-IT\tes-ES\tcy-GB\nhome.title\tWelcome\tBenvenuto\tBienvenido\tCroeso"
                    }
                  />
                  <div class="flex flex-wrap items-center gap-3 mt-3">
                    <label class={BTN_LABEL}>
                      Choose file
                      <input
                        type="file"
                        accept=".csv,.tsv,.txt"
                        class="sr-only"
                        onChange$={loadSheetFile}
                      />
                    </label>
                    {importState.fileName && (
                      <span class="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-medium">
                        {importState.fileName}
                      </span>
                    )}
                    {importState.text && (
                      <button
                        onClick$={clearSheet}
                        class="text-sm text-red-600 hover:text-red-700 font-medium"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                <div class="text-sm text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-4">
                  <p class="font-medium text-gray-800 mb-2">How it works</p>
                  <ul class="list-disc pl-5 space-y-1">
                    <li>
                      First column is the <code>key</code> (dotted keys become
                      nested JSON).
                    </li>
                    <li>
                      Every other column header is a language, whatever you
                      call it: <code>it-IT</code>, <code>es</code>,{" "}
                      <code>cy</code>, <code>Welsh</code>... To add a language,
                      add a column in Excel and re-import.
                    </li>
                    <li>
                      An optional <code>source</code> column (from the
                      Multi-File export) creates one file per source, e.g.{" "}
                      <code>it-IT/courier.json</code>.
                    </li>
                    <li>
                      Comma, semicolon and tab separated files are detected
                      automatically.
                    </li>
                  </ul>
                </div>
              </div>

              {importSheet.warnings.length > 0 && (
                <div class="mb-6 border border-amber-300 bg-amber-50 text-amber-900 rounded-lg p-4 text-sm space-y-1">
                  {importSheet.warnings.map((w) => (
                    <p key={w}>{w}</p>
                  ))}
                </div>
              )}

              {importSheet.languages.length === 0 ? (
                <div class="flex items-center justify-center h-32 border border-gray-300 rounded-lg bg-gray-50 text-gray-400 text-center px-4">
                  Paste or choose a spreadsheet to see its languages...
                </div>
              ) : (
                <>
                  <div class="mb-6">
                    <h2 class="text-lg font-semibold text-gray-800 mb-2">
                      Languages found ({importSheet.languages.length}) ·{" "}
                      {importSheet.rows.length} rows
                    </h2>
                    <div class="overflow-x-auto border border-gray-300 rounded-lg">
                      <table class="w-full text-sm">
                        <thead class="bg-gray-200">
                          <tr>
                            <th class="px-4 py-2 text-left font-semibold">
                              Export
                            </th>
                            <th class="px-4 py-2 text-left font-semibold">
                              Language
                            </th>
                            <th class="px-4 py-2 text-left font-semibold">
                              Base
                            </th>
                            <th class="px-4 py-2 text-left font-semibold">
                              Translated
                            </th>
                            <th class="px-4 py-2 text-left font-semibold">
                              Empty
                            </th>
                            <th class="px-4 py-2 text-left font-semibold">
                              Same as base
                            </th>
                            <th class="px-4 py-2 text-left font-semibold">
                              Placeholder issues
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {importSheet.languages.map((lang, idx) => {
                            const stats = languageStats(
                              importSheet,
                              importBase,
                              lang
                            );
                            return (
                              <tr
                                key={lang}
                                class={idx % 2 === 0 ? "bg-white" : "bg-gray-50"}
                              >
                                <td class="px-4 py-2 border-t border-gray-200">
                                  <input
                                    type="checkbox"
                                    aria-label={`Export ${lang}`}
                                    checked={!importState.excluded.includes(lang)}
                                    onChange$={(_, el) => {
                                      importState.excluded = el.checked
                                        ? importState.excluded.filter(
                                            (l) => l !== lang
                                          )
                                        : [...importState.excluded, lang];
                                    }}
                                  />
                                </td>
                                <td class="px-4 py-2 border-t border-gray-200 font-mono text-xs">
                                  {lang}
                                </td>
                                <td class="px-4 py-2 border-t border-gray-200">
                                  <input
                                    type="radio"
                                    name="import-base"
                                    aria-label={`Use ${lang} as base`}
                                    checked={lang === importBase}
                                    onChange$={() => (importState.baseLang = lang)}
                                  />
                                </td>
                                {stats ? (
                                  <>
                                    <td class="px-4 py-2 border-t border-gray-200 text-green-700">
                                      {stats.ok}
                                    </td>
                                    <td class="px-4 py-2 border-t border-gray-200 text-orange-700">
                                      {stats.empty}
                                    </td>
                                    <td class="px-4 py-2 border-t border-gray-200 text-amber-700">
                                      {stats.same}
                                    </td>
                                    <td class="px-4 py-2 border-t border-gray-200 text-purple-700">
                                      {stats.placeholder}
                                    </td>
                                  </>
                                ) : (
                                  <td
                                    colSpan={4}
                                    class="px-4 py-2 border-t border-gray-200 text-gray-400 text-xs"
                                  >
                                    base language
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <label class="flex items-center gap-2 mt-3 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={importState.skipEmpty}
                        onChange$={(_, el) => (importState.skipEmpty = el.checked)}
                      />
                      Leave out keys with an empty translation (so the app can
                      fall back to the base language)
                    </label>
                  </div>

                  <div
                    data-dropzone="import-existing"
                    class={`mb-6 border-2 border-dashed rounded-lg p-4 transition-colors ${
                      dragZone.value === "import-existing"
                        ? "border-blue-500 bg-blue-50"
                        : "border-gray-300 bg-gray-50"
                    }`}
                  >
                    <p class="text-sm font-medium text-gray-700 mb-1">
                      Merge into your existing files (optional)
                    </p>
                    <p class="text-xs text-gray-500 mb-3">
                      Add or drop your current <code>it.json</code>,{" "}
                      <code>es.json</code>... (or a folder). New and changed translations are
                      written into them. Keys that aren't in the sheet are left
                      exactly as they are, empty cells never overwrite anything,
                      and nothing is deleted. Files are matched by language and
                      source; you can change a match in the table below.
                    </p>
                    <div class="flex flex-wrap items-center gap-3">
                      <label class={BTN_LABEL}>
                        Choose files
                        <input
                          type="file"
                          multiple
                          accept=".json"
                          class="sr-only"
                          onChange$={loadExistingFiles}
                        />
                      </label>
                      <label class={BTN_LABEL}>
                        Choose folder
                        <input
                          type="file"
                          class="sr-only"
                          onChange$={loadExistingFiles}
                          {...{ webkitdirectory: true }}
                        />
                      </label>
                      {importState.existing.map((file, idx) => (
                        <div
                          key={file.path}
                          class="flex items-center gap-1 pl-3 pr-1 py-1 rounded-full bg-blue-100 text-blue-800 text-sm"
                        >
                          <span class="font-mono text-xs">{file.path}</span>
                          <button
                            aria-label={`Remove ${file.path}`}
                            onClick$={() => removeExistingFile(idx)}
                            class="rounded-full p-1 hover:bg-blue-200"
                          >
                            <LuX class="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                      {hasExisting && (
                        <button
                          onClick$={clearExisting}
                          class="text-sm text-red-600 hover:text-red-700 font-medium"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  <div class="mb-6">
                    <div class="flex items-center justify-between mb-2">
                      <h2 class="text-lg font-semibold text-gray-800">
                        JSON files to generate ({importFiles.length})
                      </h2>
                    </div>
                    {importFiles.length === 0 ? (
                      <p class="text-sm text-gray-500">
                        Tick at least one language to export.
                      </p>
                    ) : (
                      <div class="grid lg:grid-cols-2 gap-6">
                        <div class="max-h-96 overflow-y-auto border border-gray-300 rounded-lg">
                          <table class="w-full text-sm">
                            <thead class="bg-gray-200 sticky top-0">
                              <tr>
                                <th class="px-4 py-2 text-left font-semibold">
                                  File
                                </th>
                                {hasExisting && (
                                  <th class="px-4 py-2 text-left font-semibold">
                                    Merge into
                                  </th>
                                )}
                                <th class="px-4 py-2 text-left font-semibold">
                                  {hasExisting ? "Changes" : "Keys"}
                                </th>
                                <th class="px-4 py-2 text-left font-semibold">
                                  Issues
                                </th>
                                <th class="px-4 py-2" />
                              </tr>
                            </thead>
                            <tbody>
                              {importFiles.map((f, idx) => (
                                <tr
                                  key={f.name}
                                  class={`${
                                    idx % 2 === 0 ? "bg-white" : "bg-gray-50"
                                  } ${
                                    importPreview?.name === f.name
                                      ? "outline outline-2 outline-blue-400 -outline-offset-2"
                                      : ""
                                  }`}
                                >
                                  <td class="px-4 py-2 border-t border-gray-200">
                                    <button
                                      onClick$={() =>
                                        (importState.preview = f.name)
                                      }
                                      class="font-mono text-xs text-blue-700 hover:underline text-left"
                                    >
                                      {f.name}
                                    </button>
                                  </td>
                                  {hasExisting && (
                                    <td class="px-4 py-2 border-t border-gray-200">
                                      <select
                                        aria-label={`Merge ${f.name} into`}
                                        onChange$={(_, el) =>
                                          (importState.mergeMap[f.name] =
                                            el.value)
                                        }
                                        class="max-w-[13rem] px-2 py-1 border border-gray-300 rounded text-xs bg-white"
                                      >
                                        <option
                                          value=""
                                          selected={
                                            !importState.mergeMap[f.name]
                                          }
                                        >
                                          {`Auto: ${
                                            autoMatch(f, importState.existing)
                                              ?.path ?? "new file"
                                          }`}
                                        </option>
                                        <option
                                          value={MERGE_NONE}
                                          selected={
                                            importState.mergeMap[f.name] ===
                                            MERGE_NONE
                                          }
                                        >
                                          New file (don't merge)
                                        </option>
                                        {importState.existing.map((e) => (
                                          <option
                                            key={e.path}
                                            value={e.path}
                                            selected={
                                              importState.mergeMap[f.name] ===
                                              e.path
                                            }
                                          >
                                            {e.path}
                                          </option>
                                        ))}
                                      </select>
                                    </td>
                                  )}
                                  <td class="px-4 py-2 border-t border-gray-200 text-xs whitespace-nowrap">
                                    {hasExisting ? (
                                      f.merge ? (
                                        <>
                                          <span class="text-green-700 font-medium">
                                            +{f.merge.added.length}
                                          </span>{" "}
                                          <span class="text-amber-700 font-medium">
                                            ~{f.merge.changed.length}
                                          </span>
                                        </>
                                      ) : (
                                        <span class="text-gray-400">new</span>
                                      )
                                    ) : (
                                      f.keys
                                    )}
                                  </td>
                                  <td
                                    class="px-4 py-2 border-t border-gray-200 text-xs text-red-700"
                                    title={f.issues.join("\n")}
                                  >
                                    {f.issues.length || ""}
                                  </td>
                                  <td class="px-4 py-2 border-t border-gray-200 text-right">
                                    <button
                                      aria-label={`Download ${f.name}`}
                                      onClick$={() => downloadImportFile(f.name)}
                                      class="p-1 rounded hover:bg-gray-200"
                                    >
                                      <LuDownload class="w-4 h-4" />
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        <div>
                          {importPreview && (
                            <>
                              <p class="text-xs text-gray-500 mb-1 font-mono">
                                {importPreview.name}
                              </p>
                              {importPreview.merge && (
                                <div class="mb-2 text-xs text-gray-700 space-y-1">
                                  <p>
                                    Merged into{" "}
                                    <span class="font-mono">
                                      {importPreview.merge.into}
                                    </span>
                                    :{" "}
                                    <strong class="text-green-700">
                                      +{importPreview.merge.added.length} added
                                    </strong>
                                    ,{" "}
                                    <strong class="text-amber-700">
                                      ~{importPreview.merge.changed.length}{" "}
                                      changed
                                    </strong>
                                    , {importPreview.merge.unchanged} already
                                    up to date, {importPreview.merge.untouched}{" "}
                                    kept as they were
                                  </p>
                                  {importPreview.merge.note && (
                                    <p class="text-amber-800">
                                      {importPreview.merge.note}
                                    </p>
                                  )}
                                  {importPreview.merge.added.length > 0 && (
                                    <details>
                                      <summary class="cursor-pointer text-green-700">
                                        Added keys
                                      </summary>
                                      <ul class="list-disc pl-5 font-mono">
                                        {importPreview.merge.added
                                          .slice(0, 50)
                                          .map((k) => (
                                            <li key={k}>{k}</li>
                                          ))}
                                      </ul>
                                    </details>
                                  )}
                                  {importPreview.merge.changed.length > 0 && (
                                    <details open>
                                      <summary class="cursor-pointer text-amber-700">
                                        Changed values
                                      </summary>
                                      <ul class="list-disc pl-5">
                                        {importPreview.merge.changed
                                          .slice(0, 50)
                                          .map((c) => (
                                            <li key={c.key}>
                                              <span class="font-mono">
                                                {c.key}
                                              </span>
                                              : <del>{c.from}</del> → {c.to}
                                            </li>
                                          ))}
                                      </ul>
                                    </details>
                                  )}
                                </div>
                              )}
                              {importPreview.issues.length > 0 && (
                                <ul class="mb-2 text-xs text-red-700 list-disc pl-5">
                                  {importPreview.issues.map((issue) => (
                                    <li key={issue}>{issue}</li>
                                  ))}
                                </ul>
                              )}
                              <pre class="max-h-80 overflow-auto border border-gray-300 rounded-lg bg-gray-50 p-4 text-xs">
                                {importPreview.json.length > 6000
                                  ? importPreview.json.slice(0, 6000) +
                                    "\n… (preview truncated)"
                                  : importPreview.json}
                              </pre>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {importFiles.length > 0 && (
                    <div class="flex flex-wrap gap-4">
                      <button
                        onClick$={downloadImportZip}
                        class={BTN_PRIMARY}
                      >
                        <LuDownload class="w-5 h-5" /> Download all as ZIP
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
      <div
        role="status"
        aria-live="polite"
        class={`pointer-events-none fixed bottom-6 right-6 z-50 max-w-sm rounded-lg bg-gray-900 px-4 py-3 text-sm text-white shadow-lg ${
          toast.value ? "" : "hidden"
        }`}
      >
        {toast.value}
      </div>
    </div>
  );
});
