import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { markdownLanguage } from "@codemirror/lang-markdown";
import type { EditorState } from "@codemirror/state";
import { markdownHeadingText } from "./markdown.ts";

export function editorHeadingLevel(name: string): number | null {
	const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(name);
	return match ? Number(match[1]) : null;
}

/** Both heading styles use the same visible-text key as the HTML renderer. */
export function editorHeading(state: EditorState, node: { name: string; from: number; to: number }): { level: number; key: string; label: string } | null {
	const level = editorHeadingLevel(node.name);
	if (level === null) return null;
	let text = state.doc.sliceString(node.from, node.to);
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
		const heading = editorHeading(state, node);
		if (heading?.key === anchor) found = node.from;
	} });
	return found;
}
