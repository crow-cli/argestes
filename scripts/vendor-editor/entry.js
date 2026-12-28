// editor entry — the CodeMirror 6 surface for argestes, bundled once and
// vendored under app/vendor/editor (no runtime CDN, single module instances).
export {
  EditorState, Compartment, StateEffect, StateField, Text,
} from "@codemirror/state";
export {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  drawSelection, highlightSpecialChars, dropCursor, rectangularSelection,
  crosshairCursor, placeholder,
} from "@codemirror/view";
export {
  syntaxHighlighting, HighlightStyle, defaultHighlightStyle, indentOnInput,
  bracketMatching, foldGutter, foldKeymap, indentUnit, LanguageDescription,
} from "@codemirror/language";
export {
  history, historyKeymap, defaultKeymap, indentWithTab, isolateHistory,
} from "@codemirror/commands";
export { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap } from "@codemirror/autocomplete";
export { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
export { tags } from "@lezer/highlight";
export { typst } from "codemirror-typst";
