// editor-cm.js — the manuscript source editor.
// CodeMirror 6 from the vendored bundle (app/vendor/editor/cm.js — built by
// scripts/vendor-editor, one copy of @codemirror/state and @lezer/highlight).
// One EditorView; one EditorState per open buffer, so undo is per file.
import {
  EditorState, EditorView, keymap, lineNumbers, highlightActiveLine,
  highlightActiveLineGutter, drawSelection, dropCursor, highlightSpecialChars,
  syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, foldGutter,
  foldKeymap, history, historyKeymap, defaultKeymap, indentWithTab,
  closeBrackets, closeBracketsKeymap, searchKeymap, highlightSelectionMatches,
  tags, typst,
} from "../vendor/editor/cm.js";

const HL = HighlightStyle.define([
  { tag: tags.meta, color: "var(--muted)" },              // = headings, // comments
  { tag: tags.keyword, color: "var(--accent)" },
  { tag: tags.controlKeyword, color: "var(--accent)" },
  { tag: tags.operatorKeyword, color: "var(--accent)" },
  { tag: tags.processingInstruction, color: "var(--accent)" },
  { tag: tags.string, color: "#0f766e" },
  { tag: tags.number, color: "#b45309" },
  { tag: tags.bool, color: "#b45309" },
  { tag: tags.comment, color: "var(--muted)", fontStyle: "italic" },
  { tag: tags.heading, color: "var(--ink)", fontWeight: "700" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.link, color: "var(--accent)" },
  { tag: tags.url, color: "var(--accent)" },
  { tag: tags.monospace, fontFamily: "var(--mono)" },
  { tag: tags.punctuation, color: "var(--muted)" },
]);

const chrome = EditorView.theme({
  "&": { backgroundColor: "var(--card)", color: "var(--ink)", fontSize: "0.86rem", height: "100%" },
  ".cm-content": { fontFamily: "var(--mono)", caretColor: "var(--accent)", padding: "0.75rem 0" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.65", overflow: "auto" },
  ".cm-gutters": { backgroundColor: "var(--card)", color: "var(--muted)", border: "none" },
  ".cm-activeLine": { backgroundColor: "rgba(124,58,237,0.06)" },
  ".cm-activeLineGutter": { backgroundColor: "rgba(124,58,237,0.10)", color: "var(--ink)" },
  "&.cm-focused": { outline: "none" },
  ".cm-selectionBackground": { backgroundColor: "rgba(124,58,237,0.18)" },
  "&.cm-focused .cm-selectionBackground": { backgroundColor: "rgba(124,58,237,0.22)" },
});

export function createEditor({ parent, onChange, onSave }) {
  const states = new Map();
  let current = null;
  const extensions = () => [
    lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(),
    drawSelection(), dropCursor(), highlightSpecialChars(), history(),
    indentOnInput(), bracketMatching(), closeBrackets(), foldGutter(),
    highlightSelectionMatches(), syntaxHighlighting(HL), chrome, typst(),
    EditorView.lineWrapping,
    keymap.of([
      { key: "Mod-s", preventDefault: true, run: () => { onSave?.(); return true; } },
      ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap,
      ...historyKeymap, ...foldKeymap, indentWithTab,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && current) onChange?.(current, u.state.doc.toString());
    }),
  ];

  const view = new EditorView({ parent, state: EditorState.create({ doc: "", extensions: extensions() }) });

  const keep = () => { if (current) states.set(current, view.state); };

  return {
    view,
    open(path, text) {
      if (current !== path) keep();
      let st = states.get(path);
      if (!st) { st = EditorState.create({ doc: text ?? "", extensions: extensions() }); states.set(path, st); }
      current = path;
      view.setState(st);
    },
    // External change to a buffer (reload, rename, cache restore).
    setText(path, text) {
      const st = EditorState.create({ doc: text ?? "", extensions: extensions() });
      states.set(path, st);
      if (current === path) view.setState(st);
    },
    drop(path) { states.delete(path); if (current === path) current = null; },
    gotoLine(line) {
      const total = view.state.doc.lines;
      const n = Math.min(Math.max(1, Number(line) || 1), total);
      const ln = view.state.doc.line(n);
      view.dispatch({ selection: { anchor: ln.from }, effects: EditorView.scrollIntoView(ln.from, { y: "center" }) });
      view.focus();
    },
    focus() { view.focus(); },
  };
}
