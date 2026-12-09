import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import type { ComposerReference, LoomSessionModel, LoomUserAttachment } from "@loom/agent";
import { referenceKey } from "@loom/agent/attachments";
import { displayAssetRefs, parseComposerAssetInputs } from "@loom/agent/composer-asset";
import type { ChatModelView } from "../../shared/chat-models.ts";
import type { UiSelectionDraft } from "../../shared/ipc.ts";
import { endLibraryDrag, hasLibraryDrag, readComposerDrag } from "../assets/asset-drag.ts";
import { useLocale } from "../locale.tsx";
import { useLibraryAssets, useLibraryFolders, useOpenReference } from "./asset-open.tsx";
import { useChatSession, type ComposerActions } from "./chat-context.ts";
import { composerFileInputs } from "./composer-files.ts";
import { hasImageAsset, modelLacksImageInput } from "./image-support.ts";
import { appendChip, focusInlineEditor, insertChipAtPoint, readInlineEditor, type ChipLabels } from "./inline-asset-text.tsx";

const emptyAssets: readonly LoomUserAttachment[] = [];

/** Each input owns its text and references until its caller submits them. */
export function useComposerDraft({ initialText = "", initialAssets = emptyAssets, acceptsReferences, disabled = false }: {
	initialText?: string;
	initialAssets?: readonly LoomUserAttachment[];
	acceptsReferences: boolean;
	disabled?: boolean;
}) {
	const { t } = useLocale();
	const { threadId, composerAttach, onComposerAttachApplied } = useChatSession();
	const [draftThread, setDraftThread] = useState(threadId);
	const [value, setValue] = useState(initialText);
	const [error, setError] = useState<string | null>(null);
	if (draftThread !== threadId) {
		setDraftThread(threadId);
		setValue(initialText);
		setError(null);
	}
	const assets = useMemo(() => displayAssetRefs(value, initialAssets), [value, initialAssets]);
	const editorRef = useRef<HTMLDivElement | null>(null);
	const active = useRef({ threadId, disabled });
	active.current = { threadId, disabled };
	const openReference = useOpenReference();
	const libraryAssets = useLibraryAssets();
	const libraryFolders = useLibraryFolders();
	const labels: ChipLabels = { remove: t.common.remove, removeNamed: t.chat.removeNamed, selectionLines: t.chat.selectionLines };

	function isCurrent(editor: HTMLDivElement | null): editor is HTMLDivElement {
		return !!editor?.isConnected && editorRef.current === editor && active.current.threadId === threadId && !active.current.disabled;
	}

	function addReferences(items: readonly ComposerReference[], point?: { x: number; y: number }): void {
		const editor = editorRef.current;
		if (!isCurrent(editor)) return;
		const refs = parseComposerAssetInputs(items);
		if (!refs.length) return;
		setError(null);
		for (const ref of refs) {
			if (!point || !insertChipAtPoint(editor, ref, point.x, point.y, openReference, labels)) appendChip(editor, ref, openReference, labels);
		}
		setValue(readInlineEditor(editor));
		if (point) return;
		const key = referenceKey(refs[refs.length - 1]);
		const activate = () => {
			if (!isCurrent(editor)) return;
			const doc = editor.ownerDocument;
			const selection = doc.getSelection();
			if (doc.activeElement !== doc.body && doc.activeElement !== editor) return;
			if (doc.activeElement === editor && selection?.focusNode && editor.contains(selection.focusNode)) return;
			const chip = editor.querySelector(`[data-reference-key="${CSS.escape(key)}"]`);
			if (chip) focusInlineEditor(editor, chip);
		};
		// Native dialogs and menus can return focus after the first paint.
		requestAnimationFrame(() => {
			activate();
			window.setTimeout(activate, 0);
			window.setTimeout(activate, 50);
		});
	}

	function reportError(cause: unknown): void {
		setError(cause instanceof Error ? cause.message : t.chat.attachFailed);
	}

	useLayoutEffect(() => {
		if (!acceptsReferences || !composerAttach || !isCurrent(editorRef.current)) return;
		try { addReferences([composerAttach]); }
		catch (cause) { reportError(cause); }
		onComposerAttachApplied();
	}, [acceptsReferences, composerAttach, disabled, threadId, onComposerAttachApplied]);

	async function addFiles(pick: () => Promise<UiSelectionDraft[]>): Promise<void> {
		const editor = editorRef.current;
		if (!isCurrent(editor)) return;
		try {
			const rows = await pick();
			if (isCurrent(editor)) addReferences(rows.map((row) => ({ ...row, type: "asset_ref" })));
		} catch (cause) {
			if (isCurrent(editor)) reportError(cause);
		}
	}

	function importFiles(files: File[]): void {
		if (typeof window.loom.importComposerFiles !== "function" || typeof window.loom.pathForFile !== "function") {
			setError(t.chat.restartToAttach);
			return;
		}
		void addFiles(async () => {
			const { paths, images } = await composerFileInputs(files, (file) => window.loom.pathForFile(file));
			return window.loom.importComposerFiles(paths, images);
		});
	}

	const actions: ComposerActions = {
		assets,
		bindEditor: (editor) => { editorRef.current = editor; },
		openReference,
		importFiles,
		pickLibrary: () => {
			if (typeof window.loom.pickComposerLibraryAssets !== "function") setError(t.chat.restartToAttachLibrary);
			else void addFiles(() => window.loom.pickComposerLibraryAssets());
		},
		pickExternal: () => {
			if (typeof window.loom.pickComposerExternalFiles !== "function") setError(t.chat.restartToAttach);
			else void addFiles(() => window.loom.pickComposerExternalFiles());
		},
	};
	function read() {
		const text = editorRef.current ? readInlineEditor(editorRef.current) : value;
		return { text, assets: displayAssetRefs(text, initialAssets) };
	}
	const dropHandlers = {
		onDragOver(event: DragEvent) {
			event.preventDefault();
			event.dataTransfer.dropEffect = disabled ? "none" : "copy";
		},
		onDrop(event: DragEvent) {
			if (hasLibraryDrag(event.dataTransfer)) {
				event.preventDefault();
				try {
					const refs = readComposerDrag(event.dataTransfer, libraryAssets, libraryFolders);
					endLibraryDrag();
					if (!disabled) addReferences(refs, { x: event.clientX, y: event.clientY });
				} catch (cause) { reportError(cause); }
				return;
			}
			const files = [...event.dataTransfer.files];
			if (!files.length) return;
			event.preventDefault();
			if (!disabled) importFiles(files);
		},
	};
	return { value, setValue, assets, actions, dropHandlers, editorRef, error, setError, read };
}

export function ComposerImageNotice({ model }: { model: LoomSessionModel | undefined }) {
	const { t } = useLocale();
	const [catalog, setCatalog] = useState<ChatModelView[] | null>(null);
	useEffect(() => {
		let active = true;
		const load = () => {
			void window.loom.getChatSettings().then((view) => { if (active) setCatalog(view.models); }).catch(() => {});
		};
		load();
		const stop = window.loom.onChatSettingsChanged(load);
		return () => { active = false; stop(); };
	}, []);
	return modelLacksImageInput(model, catalog) ? <div className="session-branch-note" role="status">{t.chat.modelNoImages}</div> : null;
}
