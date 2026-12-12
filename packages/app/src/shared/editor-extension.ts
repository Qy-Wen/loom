import type { AppLanguage } from "./general-settings.ts";

export const EDITOR_EXTENSION_SCHEME = "loom-editor";
export const EDITOR_EXTENSION_SUFFIX = "loom-editor";
export const EDITOR_DOCUMENT_CHANNEL = "loom-editor:document";
export const EDITOR_HISTORY_CHANNEL = "loom-editor:history";
export const EDITOR_ACTION_CHANNEL = "loom-editor:action";
export const EDITOR_TOOLBAR_ACTION_CHANNEL = "loom-editor:toolbar-action";
export const EDITOR_PACKAGE_LIMIT = 100 * 1024 * 1024;
export const EDITOR_API_VERSION = 2;

export const EDITOR_TOOLBAR_COMMANDS = ["favorite", "delete", "editMode", "undo", "redo", "save"] as const;
export type EditorToolbarCommand = (typeof EDITOR_TOOLBAR_COMMANDS)[number];

export type EditorToolbarItem =
	| { command: EditorToolbarCommand }
	| { id: string; label: Record<AppLanguage, string>; icon?: string; disabled?: boolean; pressed?: boolean };

export interface EditorExtension {
	id: string;
	version: string;
	revision: string;
	name: Record<AppLanguage, string>;
	extensions: string[];
	editable: boolean;
}

export interface EditorDocument {
	text: string;
	language: AppLanguage;
	editing: boolean;
	generation: number;
}

export type EditorExtensionInstall =
	| { status: "installed"; extension: EditorExtension }
	| { status: "invalid" | "cancelled" };

export function editorExtensionMatches(extension: EditorExtension, filename: string): boolean {
	const suffix = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
	return suffix !== undefined && extension.extensions.includes(suffix);
}

export function findEditorExtension(extensions: readonly EditorExtension[], filename: string): EditorExtension | undefined {
	return extensions.find((extension) => editorExtensionMatches(extension, filename));
}

export function editorExtensionUrl(id: string, revision: string): string {
	return `${EDITOR_EXTENSION_SCHEME}://${id}/index.html?revision=${revision}`;
}

export function editorExtensionPartition(id: string, revision: string): string {
	return `${EDITOR_EXTENSION_SCHEME}-${id}-${revision}`;
}
