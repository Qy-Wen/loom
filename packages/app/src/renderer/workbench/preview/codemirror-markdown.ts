import { closeCompletion, completionStatus } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, redo, redoDepth, selectAll, undo, undoDepth } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { openSearchPanel, search, searchKeymap, searchPanelOpen } from "@codemirror/search";
import { Annotation, Compartment, EditorState, type Extension, type Text } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers, panels } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { Asset } from "@loom/core";
import { liveCodeCopyTheme } from "./live-code-copy.ts";
import { initialLiveLibrary, liveBlockKeys, liveBlocks, liveClicks, liveDrag, liveEmbeds, liveHandlers, liveImages, liveMarkdown, liveMarkdownTheme, liveTables, setFocused, updateLibrary, type LiveHandlers, type LiveLibrary } from "./live-markdown.ts";
import { leaveCell, type TableHooks } from "./live-table.ts";
import { findEditorHeading, markdownHeadingScroll, scrollToEditorHeading } from "./editor-heading.ts";
import { mapEditorScrollForReload } from "./editor-location.ts";
import { MarkdownFindPanel, type MarkdownFindLabels } from "./markdown-find.ts";
import { markdownFindWidgets, searchSelection } from "./markdown-find-widgets.ts";
import { markdownFormatPlans } from "./markdown-format.ts";
import { markdownInlineSelection } from "./markdown-inline-selection.ts";
import { markdownInsert, openMarkdownInsert } from "./markdown-insert.ts";
import { markdownFileDrop, type MarkdownDropHost } from "./markdown-file-drop.ts";
import { applyMarkdownDefaultFold, markdownSectionFolding, restoreMarkdownFolds } from "./markdown-section-fold.ts";
import { editingEmbed, embedUnderPointer, revealEmbedSource } from "./live-embed.ts";
import { isImeComposing } from "../../components/ime-composition.ts";
import type { EditorClipboardAction, MarkdownContextAction, MarkdownContextState } from "../../../shared/ipc.ts";
import type { Messages } from "../../../shared/locale.ts";
import type { MarkdownDefaultFoldLevel, MarkdownTextSelection } from "../../../shared/markdown-file.ts";

export type MarkdownMode = "edit" | "read" | "source";
export type MarkdownEditorMode = MarkdownMode | "read-source";
const replaceText = Annotation.define<boolean>();

function sourceMode(mode: MarkdownEditorMode): boolean {
	return mode === "source" || mode === "read-source";
}

function readOnlyMode(mode: MarkdownEditorMode): boolean {
	return mode === "read" || mode === "read-source";
}

function markdownTextSelection(state: EditorState): MarkdownTextSelection | undefined {
	const { from, to, empty } = state.selection.main;
	if (empty || state.field(searchSelection)) return;
	const text = state.sliceDoc(from, to);
	if (text.trim()) return { text, startLine: state.doc.lineAt(from).number, endLine: state.doc.lineAt(to - 1).number };
}

/** What the editor says about itself to the component that owns it. */
export interface MarkdownEditorEvents {
	/** The text changed because of the user, not because the owner replaced it. */
	onChange(text: string): void;
	onDocumentChange(doc: Text): void;
	onBlur(): void;
	onSave(): void;
	onFindOpenChange(open: boolean): void;
	onAddToChat?: (selection: MarkdownTextSelection) => void;
	/** A link was opened. An empty target means a heading in this file. */
	onOpenAsset(assetId: string, anchor: string | undefined): void;
}

/** Localized labels for editor controls. */
export interface MarkdownEditorLabels {
	addRow: string;
	addColumn: string;
	moveRow: string;
	moveColumn: string;
	codeCopy: { label: string; copied: string; failed: string };
	searchPhrases: Record<string, string>;
	sectionPhrases: Messages["preview"]["sectionPhrases"];
	find: MarkdownFindLabels;
	insertCommands: Messages["preview"]["insertCommands"];
}

/** What the editor asks the window for. */
export interface MarkdownEditorHost extends MarkdownDropHost {
	getDefaultFoldLevel(): MarkdownDefaultFoldLevel;
	chooseTableAction: TableHooks["chooseAction"];
	chooseTextAction(state: MarkdownContextState): Promise<MarkdownContextAction | null>;
	clipboard(action: EditorClipboardAction): Promise<void>;
	pickAsset(onPick: (file: Asset) => void): void;
}

/** Colors come from the app's design tokens, so the editor follows the theme with no extra work. */
const theme = EditorView.theme({
	"&": {
		height: "100%",
		color: "var(--lm-text-body)",
		backgroundColor: "var(--lm-surface-raised)",
		fontSize: "15px",
		"--markdown-selection-bg": "color-mix(in srgb, var(--lm-text-accent) 25%, var(--lm-surface-raised))",
	},
	"&.cm-focused": { outline: "none" },
	// The side gutter belongs to the scroller, not the content: a selection is drawn out to the content box's edges
	// less the line's padding, so padding on the content would put the highlight that far outside the text.
	".cm-scroller": { fontFamily: '"Segoe UI", system-ui, sans-serif', lineHeight: "1.65", padding: "28px 32px 64px" },
	// A wide embed must not set the document's minimum width when the workbench shrinks.
	".cm-content": { minWidth: 0, maxWidth: "700px", margin: "0 auto", padding: "0", caretColor: "var(--lm-text-primary)" },
	".cm-line": { padding: 0 },
	"&.cm-markdown-source .cm-scroller": { fontFamily: "var(--lm-font-mono)" },
	".cm-gutters": {
		backgroundColor: "var(--lm-surface-raised)", color: "var(--lm-text-muted)", border: "none", marginInlineEnd: "24px",
	},
	"&.cm-markdown-read .cm-content": { caretColor: "transparent" },
	// Hide the layer, not individual cursors: CodeMirror's focused-cursor rule has higher specificity.
	"&.cm-markdown-read .cm-cursorLayer": { display: "none" },
	"&.cm-markdown-read .cm-live-checkbox": { cursor: "default" },
	"&.cm-markdown-read [data-href]": { cursor: "pointer" },
	"&.cm-markdown-read .cm-live-math, &.cm-markdown-read .cm-live-mermaid": { cursor: "default" },
	".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--lm-text-primary)" },
	"&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
		backgroundColor: "var(--markdown-selection-bg)",
	},
	".cm-panels": {
		color: "var(--lm-text-body)",
		backgroundColor: "var(--lm-surface-raised)",
		borderColor: "var(--lm-border-default)",
		fontFamily: "var(--lm-font-sans)",
	},
	".cm-panels-bottom": { borderTop: "1px solid var(--lm-border-default)" },
	".cm-panels-top": { borderBottom: "1px solid var(--lm-border-default)" },
	".cm-searchMatch .cm-live-code": { backgroundColor: "transparent" },
	".cm-searchMatch, .cm-content .cm-live-find-match": {
		backgroundColor: "var(--lm-surface-warning)",
		borderRadius: "var(--lm-radius-line)",
	},
	".cm-searchMatch.cm-searchMatch-selected, .cm-content .cm-live-find-match.cm-live-find-current": {
		backgroundColor: "color-mix(in srgb, var(--lm-warning) 38%, var(--lm-surface-raised))",
		outline: "1px solid var(--lm-warning)",
	},
	".cm-live-find-current": {
		outlineOffset: "-1px",
	},
});

/**
 * Colors for what live rendering leaves visible as syntax: the symbols of the element under the cursor,
 * addresses, quote and list markers. The look of rendered text comes from `live-markdown.ts`.
 */
const highlight = HighlightStyle.define([
	{ tag: [tags.url, tags.link], color: "var(--markdown-link-color, var(--lm-text-secondary))" },
	{ tag: tags.quote, color: "var(--lm-text-secondary)" },
	{ tag: [tags.processingInstruction, tags.contentSeparator, tags.meta], color: "var(--lm-text-muted)" },
]);

export interface MarkdownEditor {
	view: EditorView;
	/** Tell the editor which library its references are checked against. */
	setLibrary(library: LiveLibrary): void;
	setLabel(label: string): void;
	/** Replace the whole text without reporting it as a user edit. */
	setText(text: string): void;
	/** Switch in place, preserving the document, history, selection and scroll position. */
	setMode(mode: MarkdownEditorMode): void;
	find(): void;
	insert(): void;
	scrollToHeading(anchor: string): void;
	focus(): void;
	destroy(): void;
}

export function createMarkdownEditor(parent: HTMLElement, findContainer: HTMLElement, text: string, events: MarkdownEditorEvents, label: string, library: LiveLibrary, labels: MarkdownEditorLabels, host: MarkdownEditorHost, initialMode: MarkdownEditorMode = "edit"): MarkdownEditor {
	let replacing = false;
	let mode = initialMode;
	const rendering = new Compartment();
	const access = new Compartment();
	const accessible = new Compartment();
	const rendered: Extension = [liveEmbeds, liveDrag, liveMarkdown, liveImages, liveBlocks, liveBlockKeys, liveMarkdownTheme, liveCodeCopyTheme, liveClicks, markdownInlineSelection];
	const chooseEmbedAction = (readOnly: boolean, removeEmbed = false) => host.chooseTextAction({
		embed: true,
		removeEmbed,
		readOnly,
		canUndo: false,
		canRedo: false,
		canCopy: false,
		formats: {},
	});
	const modeAccess = (next: MarkdownEditorMode): Extension => {
		const readOnly = readOnlyMode(next);
		return [
			EditorState.readOnly.of(readOnly),
			EditorView.editable.of(!readOnly),
			EditorView.contentAttributes.of({ "aria-readonly": String(readOnly), tabindex: "0" }),
			EditorView.editorAttributes.of({ class: next === "read-source" ? "cm-markdown-read cm-markdown-source" : `cm-markdown-${next}` }),
			sourceMode(next) ? lineNumbers() : [],
		];
	};
	// The tables call back into the editor they are drawn in, which does not exist until the extensions are built.
	let view: EditorView;
	const extensions: Extension[] = [
		history(),
		// No caret at the end of a selection: next to a drawn table it is as tall as the table.
		drawSelection({ drawRangeCursor: false }),
		EditorView.lineWrapping,
		markdown({ base: markdownLanguage }),
		markdownHeadingScroll,
		markdownSectionFolding,
		syntaxHighlighting(highlight),
		initialLiveLibrary(library),
		liveHandlers({ openAsset: events.onOpenAsset } satisfies LiveHandlers),
		liveTables({
			openAsset: events.onOpenAsset,
			addToChat: events.onAddToChat,
			save: events.onSave,
			chooseAction: host.chooseTableAction,
			chooseEmbedAction,
			clipboard: host.clipboard,
			labels,
		}),
		rendering.of(sourceMode(mode) ? [] : rendered),
		access.of(modeAccess(mode)),
		// readOnly protects commands; this also protects widget and clipboard transactions. External reloads are allowed.
		EditorState.transactionFilter.of((transaction) => transaction.docChanged && transaction.startState.readOnly && !transaction.annotation(replaceText) ? [] : transaction),
		search({ createPanel: (editor) => new MarkdownFindPanel(editor, labels.find) }),
		searchSelection,
		markdownFindWidgets,
		panels({ topContainer: findContainer }),
		markdownInsert(labels.insertCommands, host.pickAsset),
		markdownFileDrop(host),
		EditorState.phrases.of({
			...labels.searchPhrases,
			...labels.sectionPhrases,
			"Copy code": labels.codeCopy.label,
			"Copied": labels.codeCopy.copied,
			"Copy failed": labels.codeCopy.failed,
		}),
		theme,
		accessible.of(EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "false" })),
		keymap.of([
			{ key: "Mod-s", preventDefault: true, run: () => { events.onSave(); return true; } },
			indentWithTab,
			...searchKeymap,
			...historyKeymap,
			...defaultKeymap,
		]),
		EditorView.updateListener.of((update) => {
			if (update.docChanged && !replacing) events.onChange(update.state.doc.toString());
			if (update.docChanged) events.onDocumentChange(update.state.doc);
			const findOpen = searchPanelOpen(update.state);
			if (findOpen !== searchPanelOpen(update.startState)) events.onFindOpenChange(findOpen);
		}),
		EditorView.domEventHandlers({
			blur: () => { events.onBlur(); },
			mousedown(event, editor) {
				if (event.button !== 2) return false;
				if (event.target instanceof Element && event.target.closest(".cm-wiki-embed")) return false;
				const position = editor.posAtCoords({ x: event.clientX, y: event.clientY });
				if (position !== null && !editor.state.selection.ranges.some((range) => position >= range.from && position <= range.to)) {
					editor.dispatch({ selection: { anchor: position } });
				}
				editor.focus();
				return true; // Keep a right click inside the selection from collapsing it in Chromium.
			},
		}),
	];
	view = new EditorView({ parent, state: EditorState.create({ doc: text, extensions }) });
	view.scrollDOM.classList.add("thin-scroll");
	applyMarkdownDefaultFold(view, host.getDefaultFoldLevel());
	const measureViewport = () => view.lineBlockAtHeight(view.scrollDOM.scrollTop - view.documentPadding.top);
	const body = parent.ownerDocument.body;
	let viewportWidth: number | undefined;
	const resize = new ResizeObserver(([entry]) => {
		const { width } = entry.contentRect;
		if (width === viewportWidth) return;
		viewportWidth = width;
		if (!body.classList.contains("resizing-columns")) return;
		// Apply CodeMirror's scroll correction before painting the newly wrapped lines.
		view.requestMeasure();
		measureViewport();
	});
	resize.observe(view.scrollDOM);
	function editEmbedSource(embed: NonNullable<ReturnType<typeof embedUnderPointer>>): void {
		const prefix = view.state.doc.sliceString(embed.from, embed.from + 3) === "![[" ? 3 : 2;
		view.dispatch({ selection: { anchor: embed.from + prefix }, effects: revealEmbedSource.of(embed) });
		view.focus();
	}
	function openEmbedMenu(embed: NonNullable<ReturnType<typeof embedUnderPointer>>): void {
		const { state } = view;
		void chooseEmbedAction(state.readOnly, true).then((action) => {
			if (!view.dom.isConnected || view.state.doc !== state.doc) return;
			if (action === "open_embed") {
				events.onOpenAsset(embed.assetId, embed.anchor);
				return;
			}
			if (view.state.readOnly || view.state.field(editingEmbed, false) === undefined) return;
			if (action === "edit_embed") {
				editEmbedSource(embed);
				return;
			} else if (action === "remove_embed") {
				view.dispatch({
					changes: { from: embed.from, to: embed.to },
					selection: { anchor: embed.from },
					annotations: isolateHistory.of("full"),
					userEvent: "delete.embed",
					scrollIntoView: true,
				});
			} else return;
			view.focus();
		}).catch(() => undefined);
	}
	view.contentDOM.addEventListener("mousedown", (event) => {
		if (!event.altKey || event.button !== 0 || view.state.readOnly || !(event.target instanceof Element)) return;
		const embed = embedUnderPointer(view, event.target);
		if (!embed) return;
		event.preventDefault();
		editEmbedSource(embed);
	});
	view.contentDOM.addEventListener("keydown", (event) => {
		// Let the IME confirm its candidate before CodeMirror handles Enter as a menu selection.
		if (event.key === "Enter" && isImeComposing(event) && completionStatus(view.state)) event.stopImmediatePropagation();
		if (isImeComposing(event)) return;
		if (event.key === "Escape" && view.state.field(editingEmbed, false)) {
			event.preventDefault();
			event.stopImmediatePropagation();
			view.dispatch({ effects: revealEmbedSource.of(null) });
		}
		if (event.key === "F10" && event.shiftKey && event.target instanceof Element) {
			const embed = embedUnderPointer(view, event.target);
			if (embed) {
				event.preventDefault();
				event.stopImmediatePropagation();
				openEmbedMenu(embed);
			}
		}
	}, true);
	// Listen on the outer DOM too, so rendered images/formulas can open the same menu as plain text.
	view.dom.addEventListener("contextmenu", (event) => {
		const target = event.target as HTMLElement | null;
		if (!target || !view.contentDOM.contains(target) || target.closest(".cm-live-table")) return;
		event.preventDefault();
		const embed = embedUnderPointer(view, target);
		if (embed) {
			openEmbedMenu(embed);
			return;
		}
		view.focus();
		const state = view.state;
		const plans = markdownFormatPlans(state);
		const selection = events.onAddToChat && markdownTextSelection(state);
		void host.chooseTextAction({
			canAddToChat: !!selection,
			readOnly: state.readOnly, canUndo: undoDepth(state) > 0, canRedo: redoDepth(state) > 0,
			canCopy: state.selection.ranges.some((range) => !range.empty || !!state.doc.lineAt(range.head).text),
			formats: Object.fromEntries([...plans].map(([format, plan]) => [format, plan.checked])),
		}).then(async (action) => {
			if (!action || !view.dom.isConnected) return;
			if (action === "add_to_chat") {
				if (selection) events.onAddToChat?.(selection);
				return;
			}
			if (view.state.readOnly && action !== "copy" && action !== "select_all") return;
			view.focus();
			if (action === "undo") undo(view);
			else if (action === "redo") redo(view);
			else if (action === "select_all") selectAll(view);
			else if (action === "cut" || action === "copy" || action === "paste") await host.clipboard(action);
			else if (action !== "open_embed" && action !== "edit_embed" && action !== "remove_embed" && view.state.doc === state.doc && view.state.selection.eq(state.selection)) {
				const edit = plans.get(action)?.transaction();
				if (edit) view.dispatch({ ...edit, annotations: isolateHistory.of("full"), userEvent: "input.format", scrollIntoView: true });
			}
		});
	});
	return {
		view,
		setLibrary(next) {
			if (next.assets === library.assets && next.fromRelativePath === library.fromRelativePath) return;
			library = next;
			view.dispatch({ effects: updateLibrary(next) });
		},
		setLabel(next) {
			if (next === label) return;
			label = next;
			view.dispatch({ effects: accessible.reconfigure(EditorView.contentAttributes.of({ "aria-label": next, spellcheck: "false" })) });
		},
		setText(next) {
			const { state } = view;
			const previous = state.doc.toString();
			if (previous === next) return;
			const doc = state.toText(next);
			if (state.doc.eq(doc)) return;
			const effects = restoreMarkdownFolds(state, doc, host.getDefaultFoldLevel());
			const scroll = view.scrollDOM.scrollTop > 0 ? mapEditorScrollForReload(view, previous, doc.toString()) : undefined;
			replacing = true;
			try {
				view.dispatch({
					changes: { from: 0, to: state.doc.length, insert: doc },
					annotations: replaceText.of(true),
					effects: scroll ? [...effects, scroll] : effects,
				});
				if (scroll) measureViewport();
			} finally {
				replacing = false;
			}
		},
		setMode(next) {
			if (next === mode) return;
			// Finish pending viewport measurements before saving the scroll anchor after a fresh scroll.
			measureViewport();
			// A widget above the viewport can change height when its source is shown or hidden.
			const scroll = view.scrollSnapshot();
			closeCompletion(view);
			const hadCellFocus = leaveCell(view);
			const effects = [access.reconfigure(modeAccess(next))];
			if (sourceMode(next) !== sourceMode(mode)) effects.push(rendering.reconfigure(sourceMode(next) ? [] : rendered));
			mode = next;
			view.dispatch({ effects: [...effects, scroll] });
			if (hadCellFocus && !readOnlyMode(mode)) view.focus();
			if (!sourceMode(mode)) view.dispatch({ effects: setFocused.of(view.hasFocus) });
			// Restore the anchor before the new layout can paint at the old scroll offset.
			measureViewport();
		},
		find: () => { openSearchPanel(view); },
		insert: () => {
			leaveCell(view);
			openMarkdownInsert(view);
		},
		scrollToHeading(anchor) {
			const position = findEditorHeading(view.state, anchor);
			if (position !== null) scrollToEditorHeading(view, position);
		},
		focus: () => view.focus(),
		destroy: () => {
			resize.disconnect();
			view.destroy();
		},
	};
}
