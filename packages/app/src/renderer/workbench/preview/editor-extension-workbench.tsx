import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Asset } from "@loom/core";
import {
	EDITOR_ACTION_CHANNEL, EDITOR_DOCUMENT_CHANNEL, editorExtensionPartition, editorExtensionUrl,
	type EditorDocument, type EditorExtension,
} from "../../../shared/editor-extension.ts";
import { TEXT_FILE_EDIT_LIMIT_BYTES } from "../../../shared/text-file.ts";
import { useLocale } from "../../locale.tsx";
import { useTextDocument, type WorkbenchDocuments } from "../documents.ts";
import type { TextFileSave } from "./text-file-save.ts";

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

	move(action: "undo" | "redo"): boolean {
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

export function EditorExtensionWorkbench({ asset, extension, documents, actions }: {
	asset: Asset;
	extension: EditorExtension;
	documents: WorkbenchDocuments;
	actions: ReactNode;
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
	const [operationFailed, setOperationFailed] = useState(false);
	const [guestFailed, setGuestFailed] = useState(false);
	const canShow = !tooLarge && (save?.byteLength ?? 0) <= TEXT_FILE_EDIT_LIMIT_BYTES;
	const current = useRef({ draft, editing, language, canShow });
	current.current = { draft, editing, language, canShow };

	function publish(): void {
		const { draft, editing, language, canShow } = current.current;
		if (!guest.current || !ready.current || !draft || !canShow) return;
		generation.current++;
		const document: EditorDocument = { text: draft.save.text, language, editing, generation: generation.current };
		published.current = document;
		void guest.current.send(EDITOR_DOCUMENT_CHANNEL, document).catch(() => undefined);
	}

	function run(action: "undo" | "redo" | "save"): void {
		const { draft } = current.current;
		if (!draft || !extension.editable) return;
		if (action === "save") {
			void draft.save.flush().catch(() => undefined);
		} else if (current.current.editing && draft.move(action)) {
			publish();
		}
	}

	useLayoutEffect(() => {
		const container = host.current;
		if (!container || !canShow) return;
		let active = true;
		const view = container.ownerDocument.createElement("webview") as Electron.WebviewTag;
		view.setAttribute("partition", editorExtensionPartition(extension.id, extension.revision));
		view.setAttribute("src", editorExtensionUrl(extension.id, extension.revision));
		const receive = (event: Electron.IpcMessageEvent) => {
			if (!active || event.channel !== EDITOR_ACTION_CHANNEL) return;
			const [action, text, incomingGeneration] = event.args as unknown[];
			if (action === "ready") {
				ready.current = true;
				setGuestFailed(false);
				publish();
			} else if (action === "edit" && extension.editable && current.current.editing && current.current.canShow
				&& incomingGeneration === generation.current && typeof text === "string"
				&& published.current && !text.includes("\0") && text.length <= TEXT_FILE_EDIT_LIMIT_BYTES
				&& new TextEncoder().encode(text).byteLength <= TEXT_FILE_EDIT_LIMIT_BYTES) {
				published.current = { ...published.current, text };
				current.current.draft?.edit(text);
			} else if (action === "save" || action === "undo" || action === "redo") {
				run(action);
			}
		};
		const fail = (event: Electron.DidFailLoadEvent) => {
			if (event.isMainFrame && event.errorCode !== -3) setGuestFailed(true);
		};
		const crash = () => setGuestFailed(true);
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
	const historyMatches = published.current?.text === text;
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
			<div className="document-toolbar" role="toolbar" aria-label={title}>
				{actions}
				{extension.editable && <>
					<button type="button" aria-pressed={editing} disabled={!draft || !canShow || readFailed || guestFailed} onClick={() => setEditing(!editing)}>
						{editing ? t.preview.previewMode : t.preview.editMode}
					</button>
					<button type="button" disabled={!editing || !historyMatches || !draft?.undo.length} onClick={() => run("undo")}>{labels.undo}</button>
					<button type="button" disabled={!editing || !historyMatches || !draft?.redo.length} onClick={() => run("redo")}>{labels.redo}</button>
					<button type="button" disabled={!save?.dirty || save.state === "saving" || save.state === "conflict"} onClick={() => run("save")}>{t.common.save}</button>
				</>}
			</div>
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
