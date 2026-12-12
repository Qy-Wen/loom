import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Asset } from "@loom/core";
import {
	EDITOR_ACTION_CHANNEL, EDITOR_DOCUMENT_CHANNEL, EDITOR_HISTORY_CHANNEL, EDITOR_TOOLBAR_ACTION_CHANNEL,
	editorExtensionPartition, editorExtensionUrl,
	type EditorDocument, type EditorExtension, type EditorToolbarItem,
} from "../../../shared/editor-extension.ts";
import { TEXT_FILE_EDIT_LIMIT_BYTES } from "../../../shared/text-file.ts";
import { useLocale } from "../../locale.tsx";
import { useTextDocument, type WorkbenchDocuments } from "../documents.ts";
import { DeleteButton } from "./delete-button.tsx";
import { DocumentModeButton } from "./document-mode-button.tsx";
import { parseEditorToolbar } from "./editor-toolbar.ts";
import { FavoriteButton } from "./favorite-button.tsx";
import type { TextFileSave } from "./text-file-save.ts";

const emptyToolbar: EditorToolbarItem[] = [];
type HistoryCommand = "undo" | "redo";
const historyIcons: Record<HistoryCommand, string> = {
	undo: "M5 3 2 6l3 3M2 6h7a4 4 0 0 1 0 8H7",
	redo: "m11 3 3 3-3 3m3-3H7a4 4 0 0 0 0 8h2",
};

class EditorDraft {
	readonly undo: string[] = [];
	readonly redo: string[] = [];

	constructor(readonly save: TextFileSave) {}

	edit(text: string): void {
		if (text === this.save.text) return;
		this.remember(this.undo, this.save.text);
		this.redo.length = 0;
		this.save.edit(text, { autosave: false });
	}

	move(action: HistoryCommand): boolean {
		const from = this[action];
		const text = from.pop();
		if (text === undefined) return false;
		this.remember(action === "undo" ? this.redo : this.undo, this.save.text);
		this.save.edit(text, { autosave: false });
		return true;
	}

	clearHistory(): void {
		this.undo.length = 0;
		this.redo.length = 0;
	}

	private remember(stack: string[], text: string): void {
		stack.push(text);
		let length = 0;
		for (let index = stack.length - 1; index >= 0; index -= 1) {
			length += stack[index]!.length;
			if (stack.length - index > 32 || (index < stack.length - 1 && length > TEXT_FILE_EDIT_LIMIT_BYTES)) {
				stack.splice(0, index + 1);
				break;
			}
		}
	}
}

export function EditorExtensionWorkbench({ asset, extension, documents, favorite, onToggleFavorite, onDelete }: {
	asset: Asset;
	extension: EditorExtension;
	documents: WorkbenchDocuments;
	favorite: boolean;
	onToggleFavorite: () => void;
	onDelete?: () => void;
}): React.JSX.Element {
	const { t, language } = useLocale();
	const host = useRef<HTMLDivElement>(null);
	const guest = useRef<Electron.WebviewTag | null>(null);
	const ready = useRef(false);
	const generation = useRef(0);
	const published = useRef<EditorDocument | null>(null);
	const tooLarge = asset.size > TEXT_FILE_EDIT_LIMIT_BYTES;
	const { save, failure } = useTextDocument(documents, asset, !tooLarge);
	const draft = useMemo(() => save && new EditorDraft(save), [save]);
	const [editing, setEditing] = useState(false);
	const [toolbar, setToolbar] = useState(emptyToolbar);
	const [operationFailed, setOperationFailed] = useState(false);
	const [guestFailed, setGuestFailed] = useState(false);
	const canShow = !tooLarge && (save?.byteLength ?? 0) <= TEXT_FILE_EDIT_LIMIT_BYTES;
	const current = useRef({ draft, editing, language, canShow });
	current.current = { draft, editing, language, canShow };

	function canUseHistory(command: HistoryCommand): boolean {
		const { draft, editing, canShow } = current.current;
		return extension.editable && ready.current && canShow && editing && !!draft?.[command].length
			&& published.current?.text === draft.save.text;
	}

	function publishHistory(): void {
		if (!guest.current || !ready.current) return;
		void guest.current.send(EDITOR_HISTORY_CHANNEL, { undo: canUseHistory("undo"), redo: canUseHistory("redo") })
			.catch(() => undefined);
	}

	function publish(): void {
		const { draft, editing, language, canShow } = current.current;
		if (!guest.current || !ready.current || !draft || !canShow) return;
		generation.current++;
		const document: EditorDocument = { text: draft.save.text, language, editing, generation: generation.current };
		published.current = document;
		void guest.current.send(EDITOR_DOCUMENT_CHANNEL, document).catch(() => undefined);
		publishHistory();
	}

	function run(action: HistoryCommand | "save"): void {
		const { draft } = current.current;
		if (!draft || !extension.editable) return;
		if (action === "save") {
			void draft.save.flush().catch(() => undefined);
		} else if (canUseHistory(action) && draft.move(action)) {
			publish();
		}
	}

	useLayoutEffect(() => {
		const container = host.current;
		setToolbar(emptyToolbar);
		if (!container || !canShow) return;
		let active = true;
		const view = container.ownerDocument.createElement("webview") as Electron.WebviewTag;
		view.setAttribute("partition", editorExtensionPartition(extension.id, extension.revision));
		view.setAttribute("src", editorExtensionUrl(extension.id, extension.revision));
		const receive = (event: Electron.IpcMessageEvent) => {
			if (!active || event.channel !== EDITOR_ACTION_CHANNEL) return;
			const [action, value, incomingGeneration] = event.args as unknown[];
			if (action === "ready") {
				ready.current = true;
				setGuestFailed(false);
				publish();
			} else if (action === "toolbar") {
				const items = parseEditorToolbar(value);
				if (items) setToolbar(items);
			} else if (action === "set-editing" && extension.editable && typeof value === "boolean"
				&& current.current.canShow && ready.current) {
				setEditing(value);
			} else if (action === "edit" && extension.editable && current.current.editing && current.current.canShow
				&& incomingGeneration === generation.current && typeof value === "string"
				&& published.current && !value.includes("\0") && value.length <= TEXT_FILE_EDIT_LIMIT_BYTES
				&& new TextEncoder().encode(value).byteLength <= TEXT_FILE_EDIT_LIMIT_BYTES) {
				published.current = { ...published.current, text: value };
				current.current.draft?.edit(value);
				publishHistory();
			} else if (action === "save" || action === "undo" || action === "redo") {
				run(action);
			}
		};
		const crash = () => {
			ready.current = false;
			setToolbar(emptyToolbar);
			setGuestFailed(true);
		};
		const fail = (event: Electron.DidFailLoadEvent) => {
			if (event.isMainFrame && event.errorCode !== -3) crash();
		};
		view.addEventListener("ipc-message", receive);
		view.addEventListener("did-fail-load", fail);
		view.addEventListener("render-process-gone", crash);
		guest.current = view;
		container.append(view);
		return () => {
			active = false;
			ready.current = false;
			published.current = null;
			guest.current = null;
			view.removeEventListener("ipc-message", receive);
			view.removeEventListener("did-fail-load", fail);
			view.removeEventListener("render-process-gone", crash);
			view.remove();
		};
	}, [extension.id, extension.revision, extension.editable, canShow]);

	const text = save?.text;
	useEffect(() => {
		const previous = published.current;
		if (previous && previous.text !== text) draft?.clearHistory();
		if (previous?.text !== text || previous?.editing !== editing || previous?.language !== language) publish();
	}, [draft, text, editing, language]);

	const title = extension.name[language];
	const labels = t.editorExtensions;
	const readFailed = !!failure || operationFailed;
	const buttons = toolbar.map((item) => {
		if ("id" in item) {
			const label = item.label[language];
			return <button key={`custom:${item.id}`} type="button" disabled={item.disabled} aria-pressed={item.pressed}
				className={item.icon ? undefined : "extension-toolbar-text-button"} aria-label={item.icon ? label : undefined}
				data-tooltip={item.icon ? label : undefined}
				onClick={() => { void guest.current?.send(EDITOR_TOOLBAR_ACTION_CHANNEL, item.id).catch(() => undefined); }}>
				{item.icon ? <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d={item.icon} /></svg> : label}
			</button>;
		}
		if (item.command === "favorite") return <FavoriteButton key="favorite" favorite={favorite} onToggle={onToggleFavorite} />;
		if (item.command === "delete") return onDelete ? <DeleteButton key="delete" onDelete={onDelete} /> : null;
		if (!extension.editable) return null;
		switch (item.command) {
			case "editMode":
				return <DocumentModeButton key={item.command} previewing={!editing}
					label={editing ? t.preview.previewMode : t.preview.editMode}
					disabled={!draft || !canShow || readFailed || guestFailed} onToggle={() => setEditing(!editing)} />;
			case "undo":
			case "redo": {
				const command = item.command;
				return <button key={command} type="button" disabled={!canUseHistory(command)}
					aria-label={labels[command]} data-tooltip={labels[command]} onClick={() => run(command)}>
					<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.2"
						strokeLinecap="round" strokeLinejoin="round"><path d={historyIcons[command]} /></svg>
				</button>;
			}
			case "save":
				return <button key={item.command} type="button" disabled={!save?.dirty || save.state === "saving" || save.state === "conflict"}
					aria-label={t.common.save} data-tooltip={t.common.save} onClick={() => run("save")}>
					<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.2"
						strokeLinecap="round" strokeLinejoin="round"><path d="M3 2.5h8.5L13.5 4.5v9H2.5v-11H3ZM5 2.5v4h6v-4M5 13.5v-5h6v5" /></svg>
				</button>;
		}
	}).filter(Boolean);
	function reload(): void {
		if (!draft) return;
		void draft.save.reload().then(() => {
			draft.clearHistory();
			setOperationFailed(false);
			publish();
		}).catch(() => setOperationFailed(true));
	}

	return (
		<section className="extension-editor" aria-label={title}>
			{buttons.length > 0 && <div className="document-toolbar" role="toolbar" aria-label={title}>{buttons}</div>}
			{!canShow && <div className="markdown-mode-notice" role="note">{t.preview.tooLarge}</div>}
			{(readFailed || guestFailed) && <div className="markdown-editor-status" role="alert">{labels.openFailed}</div>}
			{save?.state === "conflict" && <div className="markdown-editor-status" role="alert">
				<span>{t.preview.editorConflict}</span>
				<button type="button" onClick={reload}>{t.preview.editorReload}</button>
				<button type="button" onClick={() => void save.overwrite().catch(() => undefined)}>{t.preview.editorOverwrite}</button>
			</div>}
			{save?.state === "error" && <div className="markdown-editor-status" role="alert">{labels.saveFailed}</div>}
			{!draft && canShow && !readFailed && <div className="preview-loading" role="status">{t.common.loading}</div>}
			<div className="extension-editor-guest" ref={host} />
		</section>
	);
}
