import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { markdownLanguage } from "@codemirror/lang-markdown";
import type { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdownHeadingText } from "./markdown.ts";

export const markdownHeadingMargin = 20;

/** Anchor headings by the line box, whose top can differ from the caret inside the rendered heading. */
export const markdownHeadingScroll = EditorView.scrollHandler.of((view, range, { y, yMargin }) => {
	if (y !== "start") return false;
	const { scrollDOM } = view;
	const headingTop = view.documentTop + view.lineBlockAt(range.head).top;
	scrollDOM.scrollTop += (headingTop - scrollDOM.getBoundingClientRect().top - yMargin) / view.scaleY;
	return true;
});

export function scrollToEditorHeading(view: EditorView, position: number): void {
	view.dispatch({
		selection: { anchor: position },
		effects: EditorView.scrollIntoView(position, { y: "start", yMargin: markdownHeadingMargin }),
	});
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
