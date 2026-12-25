import { foldedRanges, unfoldEffect } from "@codemirror/language";
import { MapMode, type ChangeSpec, type StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SourceLineRange } from "@loom/core";
import { diffLines } from "diff";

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

export function mapEditorScrollForReload(view: EditorView, previous: string, next: string): EditorLocation["scroll"] {
	const { scroll } = captureEditorLocation(view);
	const parts = diffLines(previous, next, { timeout: 40 });
	if (!parts) return scroll;
	const edits: ChangeSpec[] = [];
	let offset = 0;
	for (const part of parts) {
		if (part.added) {
			edits.push({ from: offset, insert: part.value });
			continue;
		}
		const end = offset + part.value.length;
		if (part.removed) edits.push({ from: offset, to: end });
		offset = end;
	}
	const changes = view.state.changes(edits).desc;
	// If the old anchor was deleted, keep the approximate position in the new document.
	if (changes.mapPos(scroll.value.range.head, -1, MapMode.TrackDel) === null) return scroll;
	return scroll.map(changes) ?? scroll;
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
