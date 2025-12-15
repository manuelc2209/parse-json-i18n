/** Shared class names so every button in the app looks and behaves the same. */

const BTN =
  "inline-flex items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-sm font-medium shadow-sm transition-colors";

/** The one main action of a screen. */
export const BTN_PRIMARY = `${BTN} bg-blue-600 text-white hover:bg-blue-700`;

/** Everything else: exports, copy actions. */
export const BTN_SECONDARY = `${BTN} border border-gray-300 bg-white text-gray-700 hover:bg-gray-50`;

/** A <label> wrapping a hidden file input. focus-within gives keyboard users
 *  the same ring a real button would show. */
export const BTN_LABEL =
  "inline-flex cursor-pointer items-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-blue-700 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-blue-600";
