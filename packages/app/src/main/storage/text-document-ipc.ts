import { randomUUID } from "node:crypto";
import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import type { LocalCore } from "@loom/core";
import { editorExtensionMatches } from "../../shared/editor-extension.ts";
import { IPC } from "../../shared/ipc.ts";
import { isMarkdownFile } from "../../shared/markdown-file.ts";
import { isHtmlFile, isPlainTextFile, TEXT_FILE_EDIT_LIMIT_BYTES, type OpenTextDocument } from "../../shared/text-file.ts";
import type { EditorPackages } from "../editor-extensions/packages.ts";
import { TextFileStore } from "./text-file.ts";

interface DocumentAccess {
	read(): ReturnType<TextFileStore["read"]>;
	save(text: unknown, revision: unknown): ReturnType<TextFileStore["save"]>;
}

export function registerTextDocumentIpc(
	core: LocalCore,
	packages: EditorPackages,
	native: { markdown: TextFileStore; html: TextFileStore },
	workbenches: WeakSet<WebContents>,
): void {
	const plain = new TextFileStore(core, "Text");
	const custom = new TextFileStore(core, "Editor");
	const owners = new WeakMap<WebContents, Map<string, DocumentAccess>>();

	function documents(event: IpcMainInvokeEvent): Map<string, DocumentAccess> {
		const { sender } = event;
		if (!workbenches.has(sender) || !event.senderFrame || event.senderFrame !== sender.mainFrame) {
			throw new Error("Text documents are available only to the workbench");
		}
		const existing = owners.get(sender);
		if (existing) return existing;
		const handles = new Map<string, DocumentAccess>();
		owners.set(sender, handles);
		sender.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
			if (mainFrame && !inPlace) handles.clear();
		});
		return handles;
	}

	function access(event: IpcMainInvokeEvent, handle: string): DocumentAccess {
		const document = documents(event).get(handle);
		if (!document) throw new Error("The text document is closed");
		return document;
	}

	ipcMain.handle(IPC.openTextDocument, (event, assetId: string): Promise<OpenTextDocument> => {
		const handles = documents(event);
		const library = core.bindLibraryTasks();
		return library.run(async () => {
			const asset = typeof assetId === "string" && await core.getAsset(assetId);
			if (!asset) throw new Error("Text document not found");
			const path = asset.relativePath;
			const store = isMarkdownFile(path) ? native.markdown : isHtmlFile(path) ? native.html
				: isPlainTextFile(path) ? plain : custom;
			const matching = store === custom ? (await packages.list()).filter((extension) => editorExtensionMatches(extension, path)) : [];
			if (store === custom && !matching.length) throw new Error("No editor for this document");
			const select = (path: string) => matching.some((extension) => editorExtensionMatches(extension, path));
			const editable = matching.filter((extension) => extension.editable);
			const selectWritable = (path: string) => editable.some((extension) => editorExtensionMatches(extension, path));
			const limit = store === plain || store === custom ? TEXT_FILE_EDIT_LIMIT_BYTES : undefined;
			const snapshot = await store.read(assetId, limit, select);
			const handle = randomUUID();
			handles.set(handle, {
				read: () => library.run(() => store.read(assetId, limit, select)),
				save: (text, revision) => library.run(() => {
					if (store === custom && !editable.length) throw new Error("The text document is read-only");
					return store.save(assetId, text, revision, selectWritable);
				}),
			});
			return { handle, snapshot };
		});
	});
	ipcMain.handle(IPC.readTextDocument, (event, handle: string) => access(event, handle).read());
	ipcMain.handle(IPC.saveTextDocument, (event, handle: string, text: unknown, revision: unknown) =>
		access(event, handle).save(text, revision));
	ipcMain.handle(IPC.closeTextDocument, (event, handle: string) => { documents(event).delete(handle); });
}
