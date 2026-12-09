import { codeFolding, foldedRanges, foldEffect, syntaxTree, unfoldEffect } from "@codemirror/language";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, type Range, type StateEffect, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { MarkdownDefaultFoldLevel } from "../../../shared/markdown-file.ts";
import { editorHeading, editorHeadingLevel, fullMarkdownTree } from "./editor-heading.ts";

interface FoldRange { from: number; to: number }
type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;

function enclosingHeading(node: SyntaxNode | null): SyntaxNode | null {
	while (node && editorHeadingLevel(node.name) === null) node = node.parent;
	return node;
}

function foldAt(state: EditorState, position: number): FoldRange | undefined {
	let fold: FoldRange | undefined;
	foldedRanges(state).between(position, position, (from, to) => {
		if (from === position) fold = { from, to };
	});
	return fold;
}

function sectionEnd(doc: Text, heading: SyntaxNode, level: number): number {
	let last = heading;
	for (let next = heading.nextSibling; next; next = next.nextSibling) {
		const nextLevel = editorHeadingLevel(next.name);
		if (nextLevel !== null && nextLevel <= level) break;
		last = next;
	}
	return doc.lineAt(last.to).to;
}

function toggleSection(view: EditorView, position: number) {
	const { state } = view;
	// The end of a section can be well beyond CodeMirror's parsed viewport.
	const heading = enclosingHeading(fullMarkdownTree(state).resolveInner(position, 1));
	if (!heading || heading.from !== position) return;
	const from = state.doc.lineAt(heading.to).to;
	const folded = foldAt(state, from);
	if (folded) {
		// Anchor the unfold to the heading so the body opens below it.
		const scroll = EditorView.scrollIntoView(position, { yMargin: 0, xMargin: 0 });
		view.dispatch({ effects: [unfoldEffect.of(folded), scroll] });
		return;
	}
	const to = sectionEnd(state.doc, heading, editorHeadingLevel(heading.name)!);
	if (to <= from) return;
	const { head } = state.selection.main;
	const selection = head > from && head <= to ? { anchor: heading.from } : undefined;
	view.dispatch({ selection, effects: foldEffect.of({ from, to }) });
}

export function applyMarkdownDefaultFold(view: EditorView, level: MarkdownDefaultFoldLevel): void {
	const { state } = view;
	const effects: StateEffect<FoldRange>[] = [];
	foldedRanges(state).between(0, state.doc.length, (from, to) => { effects.push(unfoldEffect.of({ from, to })); });
	const { head } = state.selection.main;
	let anchor: number | undefined;
	if (level) fullMarkdownTree(state).iterate({ enter(node) {
		if (editorHeadingLevel(node.name) !== level) return;
		const from = state.doc.lineAt(node.to).to;
		const to = sectionEnd(state.doc, node.node, level);
		if (to <= from) return false;
		effects.push(foldEffect.of({ from, to }));
		if (head > from && head <= to) anchor ??= node.from;
		return false;
	} });
	if (effects.length) view.dispatch({
		effects,
		selection: anchor === undefined ? undefined : { anchor },
		scrollIntoView: anchor !== undefined,
	});
}

function sectionHeadings(doc: Text, tree: ReturnType<typeof syntaxTree>) {
	const parents: { id: string; level: number }[] = [];
	const occurrences = new Map<string, number>();
	const headings = new Map<string, { node: SyntaxNode; level: number }>();
	tree.iterate({ enter(node) {
		const heading = editorHeading(doc, node);
		if (!heading) return;
		while (parents.length && parents[parents.length - 1].level >= heading.level) parents.pop();
		const key = `${parents.at(-1)?.id ?? ""}/${JSON.stringify([heading.level, heading.label])}`;
		const occurrence = (occurrences.get(key) ?? 0) + 1;
		occurrences.set(key, occurrence);
		const id = `${key}:${occurrence}`;
		parents.push({ id, level: heading.level });
		headings.set(id, { node: node.node, level: heading.level });
		return false;
	} });
	return headings;
}

/** A disk reload replaces the whole buffer, so carry folds by heading rather than by offsets. */
export function restoreMarkdownFolds(state: EditorState, doc: Text, defaultLevel: MarkdownDefaultFoldLevel): StateEffect<FoldRange>[] {
	const folds = foldedRanges(state);
	if (folds.size === 0 && defaultLevel === 0) return [];
	const foldedStarts = new Set<number>();
	folds.between(0, state.doc.length, (from) => { foldedStarts.add(from); });
	const previous = new Map<string, boolean>();
	for (const [id, { node, level }] of sectionHeadings(state.doc, fullMarkdownTree(state))) {
		const from = state.doc.lineAt(node.to).to;
		if (foldedStarts.has(from)) previous.set(id, true);
		else if (level === defaultLevel && sectionEnd(state.doc, node, level) > from) previous.set(id, false);
	}
	const effects: StateEffect<FoldRange>[] = [];
	for (const [id, { node, level }] of sectionHeadings(doc, markdownLanguage.parser.parse(doc.toString()))) {
		if (!(previous.get(id) ?? level === defaultLevel)) continue;
		const from = doc.lineAt(node.to).to;
		const to = sectionEnd(doc, node, level);
		if (to > from) effects.push(foldEffect.of({ from, to }));
	}
	return effects;
}

class SectionButton extends WidgetType {
	constructor(readonly label: string, readonly expanded: boolean) { super(); }

	eq(other: SectionButton): boolean {
		return this.label === other.label && this.expanded === other.expanded;
	}

	updateDOM(dom: HTMLElement): boolean {
		dom.setAttribute("aria-label", this.label);
		dom.setAttribute("aria-expanded", String(this.expanded));
		return true;
	}

	toDOM(view: EditorView): HTMLElement {
		const button = view.dom.ownerDocument.createElement("button");
		button.type = "button";
		button.className = "cm-markdown-section-toggle";
		button.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 4 4 4-4 4" /></svg>';
		this.updateDOM(button);
		button.addEventListener("mousedown", (event) => { if (event.button === 0) event.preventDefault(); });
		button.addEventListener("click", () => toggleSection(view, view.posAtDOM(button)));
		return button;
	}
}

function sectionButtons(view: EditorView): DecorationSet {
	const { state } = view;
	const tree = syntaxTree(state);
	const controls: Range<Decoration>[] = [];
	for (const range of view.visibleRanges) {
		tree.iterate({ from: range.from, to: range.to, enter(node) {
			const level = editorHeadingLevel(node.name);
			if (level === null || node.from < range.from || node.from >= range.to) return;
			const folded = foldAt(state, state.doc.lineAt(node.to).to);
			const next = node.node.nextSibling;
			const nextLevel = next && editorHeadingLevel(next.name);
			const incompleteSection = node.node.parent?.to === tree.length && tree.length < state.doc.length;
			const hasBody = next ? nextLevel === null || nextLevel > level : incompleteSection;
			if (!folded && !hasBody) return false;
			const heading = editorHeading(state.doc, node)!;
			const label = heading.label ? state.phrase("Section contents of $", heading.label) : state.phrase("Section contents");
			controls.push(Decoration.widget({ widget: new SectionButton(label, !folded), side: -1 }).range(node.from));
			return false;
		} });
	}
	return Decoration.set(controls, true);
}

const foldButtons = ViewPlugin.fromClass(class {
	decorations: DecorationSet;
	constructor(view: EditorView) { this.decorations = sectionButtons(view); }
	update({ view, startState, state, docChanged, viewportChanged }: ViewUpdate) {
		if (docChanged || viewportChanged || syntaxTree(startState) !== syntaxTree(state) || foldedRanges(startState) !== foldedRanges(state)) {
			this.decorations = sectionButtons(view);
		}
	}
}, { decorations: (plugin) => plugin.decorations });

// A match can end exactly where a fold ends, so revealing only the selection head can leave it hidden.
const revealSearchMatches = EditorState.transactionExtender.of((transaction) => {
	if (!transaction.selection || !transaction.isUserEvent("select.search")) return null;
	const effects: StateEffect<FoldRange>[] = [];
	for (const range of transaction.selection.ranges) {
		foldedRanges(transaction.startState).between(range.from, range.to, (from, to) => {
			if (from < range.to && to > range.from) effects.push(unfoldEffect.of({ from, to }));
		});
	}
	return effects.length ? { effects } : null;
});

// The heading button is the only control for a fold. Reveal the section if its heading is edited.
const revealEditedHeadings = EditorState.transactionExtender.of(({ docChanged, startState, changes }) => {
	if (!docChanged) return null;
	const tree = syntaxTree(startState);
	const effects: StateEffect<FoldRange>[] = [];
	foldedRanges(startState).between(0, startState.doc.length, (from, to) => {
		const line = startState.doc.lineAt(from);
		const heading = enclosingHeading(tree.resolveInner(line.from + line.text.trimEnd().length, -1));
		const start = heading ? startState.doc.lineAt(heading.from).from : line.from;
		if (!changes.touchesRange(start, from)) return;
		const unfold = unfoldEffect.of({ from, to }).map(changes);
		if (unfold) effects.push(unfold);
	});
	return effects.length ? { effects } : null;
});

export const markdownSectionFolding = [
	codeFolding({
		placeholderDOM(view) {
			const element = view.dom.ownerDocument.createElement("span");
			element.hidden = true;
			return element;
		},
	}),
	foldButtons, revealSearchMatches, revealEditedHeadings,
	EditorView.theme({
		".cm-line:has(.cm-markdown-section-toggle)": { position: "relative" },
		".cm-markdown-section-toggle": {
			position: "absolute", insetInlineEnd: "100%", insetBlockStart: "0", display: "grid", placeItems: "center",
			inlineSize: "24px", blockSize: "1lh", margin: 0, padding: 0, border: 0, borderRadius: "var(--lm-radius-sm)",
			font: "inherit", backgroundColor: "transparent", color: "var(--lm-text-secondary)", cursor: "pointer",
		},
		".cm-markdown-section-toggle > svg": { display: "block", inlineSize: "14px", blockSize: "14px", pointerEvents: "none" },
		".cm-markdown-section-toggle[aria-expanded=true] > svg": { rotate: "90deg" },
		"@media (hover: hover)": {
			".cm-line:not(:hover) .cm-markdown-section-toggle[aria-expanded=true]:not(:focus-visible) > svg": { opacity: "0" },
		},
		".cm-markdown-section-toggle:hover": { backgroundColor: "var(--lm-surface-hover)" },
		".cm-markdown-section-toggle:focus-visible": { outline: "2px solid var(--lm-focus-ring)", outlineOffset: "-2px" },
	}),
];
