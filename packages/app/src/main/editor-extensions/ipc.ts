import { BrowserWindow, dialog, ipcMain } from "electron";
import { EDITOR_EXTENSION_SUFFIX, type EditorExtensionInstall } from "../../shared/editor-extension.ts";
import { IPC } from "../../shared/ipc.ts";
import type { EditorPackages } from "./packages.ts";

export function registerEditorExtensionIpc(packages: EditorPackages): void {
	ipcMain.handle(IPC.listEditorExtensions, () => packages.list());
	ipcMain.handle(IPC.installEditorExtension, async (event): Promise<EditorExtensionInstall> => {
		const options: Electron.OpenDialogOptions = {
			properties: ["openFile"],
			filters: [{ name: "Loom", extensions: [EDITOR_EXTENSION_SUFFIX] }],
		};
		const owner = BrowserWindow.fromWebContents(event.sender);
		const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
		const path = result.filePaths[0];
		if (result.canceled || !path) return { status: "cancelled" };
		try {
			return { status: "installed", extension: await packages.install(path) };
		} catch {
			return { status: "invalid" };
		}
	});
	ipcMain.handle(IPC.removeEditorExtension, (_event, extensionId: string) => packages.remove(extensionId));
}
