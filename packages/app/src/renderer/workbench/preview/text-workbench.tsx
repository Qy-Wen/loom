import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { search, searchKeymap } from "@codemirror/search";
import { Annotation, EditorState, Transaction, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { Asset, SourceLineRange } from "@loom/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TEXT_FILE_EDIT_LIMIT_BYTES } from "../../../shared/text-file.ts";
import { assetPreviewUrl, extensionOf } from "../../assets/asset-utils.ts";
import { useLocale } from "../../locale.tsx";
import { DocumentModeButton } from "./document-mode-button.tsx";
import type { DocumentTabPositions, TextTabPosition } from "./document-tab-position.ts";
import { captureEditorLocation, restoreEditorLocation, selectSourceLines, type EditorLocation } from "./editor-location.ts";
import { FavoriteButton } from "./favorite-button.tsx";
import { HtmlPagePreview } from "./html-page-preview.tsx";
import { formatJson, unescapeJson, type JsonFormatResult } from "./json-format.ts";
import type { TextFileSave } from "./text-file-save.ts";
import { TextPreview } from "./text-preview.tsx";
import { useTextDocument, type WorkbenchDocuments } from "../documents.ts";
import type { RegisterDocumentHistory } from "../asset-history.ts";
const replaceSource = Annotation.define<boolean>();

const highlight = HighlightStyle.define([
	{ tag: [tags.tagName, tags.keyword], color: "var(--lm-text-accent)" },
	{ tag: [tags.attributeName, tags.propertyName], color: "var(--lm-text-secondary)" },
	{ tag: [tags.string, tags.attributeValue], color: "var(--lm-text-success)" },
	{ tag: [tags.number, tags.bool, tags.null], color: "var(--lm-text-accent)" },
	{ tag: tags.comment, color: "var(--lm-text-muted)" },
]);

function sourceLanguage(extension: string): Extension {
	switch (extension) {
		case ".html": case ".htm": return html();
		case ".css": return css();
		case ".json": return json();
		case ".js": case ".mjs": case ".cjs": return javascript();
		case ".jsx": return javascript({ jsx: true });
		case ".ts": case ".mts": case ".cts": return javascript({ typescript: true });
		case ".tsx": return javascript({ jsx: true, typescript: true });
		default: return [];
	}
}

function flush(save: TextFileSave): void {
	void save.flush().catch(() => undefined);
}

export function TextWorkbench({ asset, html: renderHtml, documents, favorite, onToggleFavorite, documentPositions, registerDocument }: {
	asset: Asset;
	html: boolean;
	documents: WorkbenchDocuments;
	favorite: boolean;
	onToggleFavorite: () => void;
	documentPositions?: DocumentTabPositions;
	registerDocument?: RegisterDocumentHistory;
}): React.JSX.Element {
	const { t } = useLocale();
	const { assetId, filename, size } = asset;
	const [position] = useState<TextTabPosition>(() => {
		const saved = documentPositions?.get(assetId);
		return saved?.kind === "text" ? saved : { kind: "text", editing: false };
	});
	const [editing, setEditing] = useState(() => size <= TEXT_FILE_EDIT_LIMIT_BYTES &&
		(position.editing || (renderHtml && !!documents.get(assetId)?.dirty)));
	const [switching, setSwitching] = useState(false);
	const [formatError, setFormatError] = useState<string | null>(null);
	const [loadAttempt, retryLoad] = useState(0);
	const { save, failure } = useTextDocument(documents, asset, editing, loadAttempt);
	const readOnly = Math.max(save?.byteLength ?? 0, save?.dirty ? 0 : size) > TEXT_FILE_EDIT_LIMIT_BYTES;
	const hostRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const focusOnEdit = useRef(false);
	const pendingLocation = useRef<SourceLineRange | EditorLocation | null>(null);

	useLayoutEffect(() => {
		if (!documentPositions) return;
		position.editing = editing;
		documentPositions.set(assetId, position);
		return () => {
			const view = viewRef.current;
			if (editing && view?.dom.isConnected && !hostRef.current?.hidden) position.editor = captureEditorLocation(view);
		};
	}, [assetId, documentPositions, editing, position]);

	const editorLabel = t.preview.editorLabel(filename);
	const extension = extensionOf(filename);
	const isJson = !renderHtml && extension === ".json";
	const searchPhrases = t.preview.searchPhrases;
	useEffect(() => {
		if (!hostRef.current || !save || readOnly) return;
		const view = new EditorView({
			parent: hostRef.current,
			doc: save.text,
			extensions: [
				sourceLanguage(extension), lineNumbers(), history(), drawSelection(), search(),
				EditorView.lineWrapping,
				EditorState.phrases.of(searchPhrases),
				syntaxHighlighting(highlight),
				EditorView.contentAttributes.of({ "aria-label": editorLabel, spellcheck: "false" }),
				keymap.of([
					{ key: "Mod-s", preventDefault: true, run: () => { flush(save); return true; } },
					indentWithTab, ...searchKeymap, ...historyKeymap, ...defaultKeymap,
				]),
				EditorView.updateListener.of((update) => {
					if (update.docChanged) {
						setFormatError(null);
						if (!update.transactions.some((transaction) => transaction.annotation(replaceSource))) {
							save.edit(update.state.doc.toString());
						}
					}
				}),
				EditorView.domEventHandlers({ blur: () => { flush(save); } }),
			],
		});
		view.scrollDOM.classList.add("thin-scroll");
		viewRef.current = view;
		return () => { viewRef.current = null; view.destroy(); };
	}, [editorLabel, extension, readOnly, save, searchPhrases]);

	const text = save?.text;
	useEffect(() => {
		const view = viewRef.current;
		if (view && text !== undefined && text !== view.state.doc.toString()) {
			view.dispatch({
				changes: { from: 0, to: view.state.doc.length, insert: text },
				annotations: [replaceSource.of(true), Transaction.addToHistory.of(false)],
			});
		}
	}, [text]);

	useEffect(() => {
		const view = viewRef.current;
		if (!editing || !view) return;
		const location = pendingLocation.current ?? position.editor;
		pendingLocation.current = null;
		if (location) {
			if ("startLine" in location) selectSourceLines(view, location);
			else restoreEditorLocation(view, location);
		}
		if (focusOnEdit.current) {
			focusOnEdit.current = false;
			view.focus();
		}
	}, [editing, position, save]);

	useEffect(() => registerDocument?.(assetId, {
		capture: () => {
			const view = viewRef.current;
			return editing && view?.dom.isConnected ? captureEditorLocation(view) : { preview: true };
		},
		restore: (place) => {
			const view = viewRef.current;
			if ("preview" in place) {
				pendingLocation.current = null;
				if (editing && view?.dom.isConnected) position.editor = captureEditorLocation(view);
				setEditing(false);
			} else if (!readOnly && ("lines" in place || "selection" in place)) {
				const location = "lines" in place ? place.lines : place;
				if (editing && view) {
					if ("startLine" in location) selectSourceLines(view, location);
					else restoreEditorLocation(view, location);
				} else {
					pendingLocation.current = location;
					setEditing(true);
				}
			}
		},
	}), [assetId, editing, position, readOnly, registerDocument]);

	async function showPreview(): Promise<void> {
		setSwitching(true);
		try {
			await save?.flush();
			const view = viewRef.current;
			if (view?.dom.isConnected) position.editor = captureEditorLocation(view);
			setFormatError(null);
			setEditing(false);
		} catch { /* The save status offers recovery in the editor. */ }
		finally { setSwitching(false); }
	}

	function applyJsonTransform(transform: (source: string) => JsonFormatResult): void {
		const view = viewRef.current;
		if (!view || !save || readOnly) return;
		const source = view.state.doc.toString();
		const result = transform(source);
		if (!result.ok) {
			setFormatError(result.message);
			if (result.offset !== null) {
				const pos = Math.max(0, Math.min(result.offset, view.state.doc.length));
				view.dispatch({
					selection: { anchor: pos },
					effects: EditorView.scrollIntoView(pos, { y: "center" }),
				});
			}
			view.focus();
			return;
		}
		setFormatError(null);
		if (result.text !== source) {
			view.dispatch({
				changes: { from: 0, to: view.state.doc.length, insert: result.text },
				selection: { anchor: Math.min(view.state.selection.main.head, result.text.length) },
				scrollIntoView: true,
			});
		}
		view.focus();
	}

	const url = new URL(assetPreviewUrl(asset));
	if (save) url.searchParams.set("revision", save.revision);
	const title = t.preview.title(filename);
	return (
		<div className="text-workbench">
			<div className="document-toolbar" role="toolbar" aria-label={renderHtml ? t.preview.htmlView : t.preview.textView}>
				<FavoriteButton favorite={favorite} onToggle={onToggleFavorite} />
				<DocumentModeButton previewing={!editing} label={editing ? t.preview.previewMode : t.preview.editMode}
					disabled={switching || (!editing && readOnly)} onToggle={() => {
						if (editing) void showPreview();
						else {
							focusOnEdit.current = true;
							setEditing(true);
						}
					}} />
				{editing && isJson && !readOnly && <>
					<button type="button" aria-label={t.preview.formatJson} data-tooltip={t.preview.formatJson}
						disabled={!save} onMouseDown={(event) => event.preventDefault()} onClick={() => applyJsonTransform(formatJson)}>
						<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
							<path d="M4 6h16M8 10h12M8 14h10M4 18h16" />
						</svg>
					</button>
					<button type="button" aria-label={t.preview.unescapeJson} data-tooltip={t.preview.unescapeJson}
						disabled={!save} onMouseDown={(event) => event.preventDefault()} onClick={() => applyJsonTransform(unescapeJson)}>
						<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
							<path d="M8 4a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2" />
							<path d="M16 4a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2" />
						</svg>
					</button>
				</>}
			</div>
			{readOnly && <div className="markdown-mode-notice" role="note">{t.preview.editorReadOnly}</div>}
			{!editing && (renderHtml ? <HtmlPagePreview src={url.href} title={title} readOnly={readOnly} />
				: <TextPreview asset={asset} url={url.href} draft={save?.dirty ? save.text : undefined} position={position} />)}
			<div className="source-editor" ref={hostRef} hidden={!editing || !save || readOnly} />
			{editing && !save && (failure
				? <div className="markdown-editor-status" role="alert"><span className="markdown-editor-problem">{failure}</span><button type="button" onClick={() => retryLoad((attempt) => attempt + 1)}>{t.preview.editorRetry}</button></div>
				: <div className="preview-loading" role="status">{t.preview.loadingText}</div>)}
			{editing && isJson && formatError && (
				<div className="markdown-editor-status" role="alert">
					<span className="markdown-editor-problem">{t.preview.invalidJson(formatError)}</span>
					<button type="button" onClick={() => setFormatError(null)}>{t.app.dismiss}</button>
				</div>
			)}
			{save && (save.state === "error" || save.state === "conflict") && (
				<div className="markdown-editor-status" role="status">
					{save.state === "error" && <><span className="markdown-editor-problem">{t.preview.editorFailed(save.error ?? "")}</span><button type="button" onClick={() => flush(save)}>{t.preview.editorRetry}</button></>}
					{save.state === "conflict" && <>
						<span className="markdown-editor-problem">{t.preview.editorConflict}</span>
						<button type="button" onClick={() => void save.overwrite().catch(() => undefined)}>{t.preview.editorOverwrite}</button>
						<button type="button" onClick={() => void save.reload().catch(() => undefined)}>{t.preview.editorReload}</button>
					</>}
				</div>
			)}
		</div>
	);
}
