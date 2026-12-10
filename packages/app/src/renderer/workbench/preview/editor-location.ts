import type { EditorView } from "@codemirror/view";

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
