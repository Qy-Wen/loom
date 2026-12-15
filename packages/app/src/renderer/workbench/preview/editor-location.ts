import { foldedRanges, unfoldEffect } from "@codemirror/language";
import type { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SourceLineRange } from "@loom/core";

export interface EditorLocation {
	selection: { anchor: number; head: number };
	scroll: ReturnType<EditorView["scrollSnapshot"]>;
}

export function captureEditorLocation(view: EditorView): EditorLocation {
	// Finish any pending viewport measurement after a fresh scroll.
	view.lineBlockAtHeight(view.scrollDOM.scrollTop - view.documentPadding.top);
	const { anchor, head } = view.state.selection.main;
	return { selection: { anchor, head }, scroll: view.scrollSnapshot() };
}

export function restoreEditorLocation(view: EditorView, { selection, scroll }: EditorLocation): void {
	const length = view.state.doc.length;
	view.dispatch({
		selection: { anchor: Math.min(selection.anchor, length), head: Math.min(selection.head, length) },
		effects: scroll,
	});
}

export function selectSourceLines(view: EditorView, { startLine, endLine }: SourceLineRange): void {
	const { state } = view;
	if (startLine > state.doc.lines) return;
	const from = state.doc.line(startLine).from;
	const to = state.doc.line(Math.min(endLine, state.doc.lines)).to;
	const effects: StateEffect<unknown>[] = [EditorView.scrollIntoView(from, { y: "center" })];
	foldedRanges(state).between(from, to, (from, to) => { effects.push(unfoldEffect.of({ from, to })); });
	view.dispatch({ selection: { anchor: to, head: from }, effects });
	view.focus();
}
