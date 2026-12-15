import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { markdownLanguage } from "@codemirror/lang-markdown";
import type { EditorState, Text } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { markdownHeadingText } from "./markdown.ts";

export const markdownHeadingMargin = 20;

const headingAnchor = ViewPlugin.fromClass(class {
	private readonly view: EditorView;
	private target: { position: number; margin: number } | null = null;
	private readonly resize = new ResizeObserver(() => this.remeasure());

	constructor(view: EditorView) {
		this.view = view;
		const { scrollDOM } = view;
		scrollDOM.addEventListener("wheel", this.release, { passive: true });
		scrollDOM.addEventListener("pointerdown", this.release);
		scrollDOM.addEventListener("keydown", this.release);
	}

	jump(position: number, margin: number): void {
		this.target = { position, margin };
		this.resize.observe(this.view.contentDOM);
		this.align();
	}

	remeasure(): void {
		if (!this.target) return;
		this.view.lineBlockAtHeight(0);
		this.align();
	}

	update(update: ViewUpdate): void {
		if (update.docChanged || update.selectionSet) this.release();
	}

	destroy(): void {
		this.release();
		const { scrollDOM } = this.view;
		scrollDOM.removeEventListener("wheel", this.release);
		scrollDOM.removeEventListener("pointerdown", this.release);
		scrollDOM.removeEventListener("keydown", this.release);
	}

	private readonly release = () => {
		this.target = null;
		this.resize.disconnect();
	};

	private align(): void {
		if (!this.target) return;
		const { position, margin } = this.target;
		const { scrollDOM, documentTop, scaleY } = this.view;
		const { node } = this.view.domAtPos(position);
		const line = (node instanceof Element ? node : node.parentElement)?.closest(".cm-line");
		const headingTop = line?.getBoundingClientRect().top ?? documentTop + this.view.lineBlockAt(position).top;
		scrollDOM.scrollTop += (headingTop - scrollDOM.getBoundingClientRect().top - margin) / scaleY;
	}
});

/** Anchor headings by their line box and keep it in place while the document lays out. */
export const markdownHeadingScroll = [headingAnchor, EditorView.scrollHandler.of((view, range, { y, yMargin }) => {
	const anchor = view.plugin(headingAnchor);
	if (y !== "start" || !anchor) return false;
	anchor.jump(range.head, yMargin);
	return true;
})];

/** Settle an image layout update and its scroll correction in the same frame. */
export function remeasureEditorHeading(view: EditorView): void {
	view.plugin(headingAnchor)?.remeasure();
}

export function scrollToEditorHeading(view: EditorView, position: number): void {
	view.dispatch({
		selection: { anchor: position },
		effects: EditorView.scrollIntoView(position, { y: "start", yMargin: markdownHeadingMargin }),
	});
	// Flush the scroll request before the newly opened document paints at the top.
	view.lineBlockAtHeight(0);
}

export function editorHeadingLevel(name: string): number | null {
	const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(name);
	return match ? Number(match[1]) : null;
}

/** Both heading styles use the same visible-text key as the HTML renderer. */
export function editorHeading(doc: Text, node: { name: string; from: number; to: number }): { level: number; key: string; label: string } | null {
	const level = editorHeadingLevel(node.name);
	if (level === null) return null;
	let text = doc.sliceString(node.from, node.to);
	if (node.name.startsWith("ATX")) text = text.replace(/^#{1,6}\s*/, "").replace(/\s+#+\s*$/, "");
	else text = text.replace(/\n[ \t]*[=-]+[ \t]*$/, "");
	return { level, ...markdownHeadingText(text) };
}

export function fullMarkdownTree(state: EditorState) {
	return syntaxTree(state).length === state.doc.length ? syntaxTree(state)
		: ensureSyntaxTree(state, state.doc.length, 1000) ?? markdownLanguage.parser.parse(state.doc.toString());
}

/** A heading may be outside CodeMirror's parsed viewport. A jump must search the whole document, not the DOM. */
export function findEditorHeading(state: EditorState, anchor: string): number | null {
	let found: number | null = null;
	fullMarkdownTree(state).iterate({ enter(node) {
		if (found !== null) return false;
		const heading = editorHeading(state.doc, node);
		if (heading?.key === anchor) found = node.from;
	} });
	return found;
}
