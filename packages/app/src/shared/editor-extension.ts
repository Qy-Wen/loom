import type { AppLanguage } from "./general-settings.ts";

export const EDITOR_EXTENSION_SCHEME = "loom-editor";
export const EDITOR_EXTENSION_SUFFIX = "loom-editor";
export const EDITOR_DOCUMENT_CHANNEL = "loom-editor:document";
export const EDITOR_ACTION_CHANNEL = "loom-editor:action";
export const EDITOR_PACKAGE_LIMIT = 12 * 1024 * 1024;
export const EDITOR_API_VERSION = 1;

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

export function editorExtensionUrl(id: string, revision: string): string {
	return `${EDITOR_EXTENSION_SCHEME}://${id}/index.html?revision=${revision}`;
}

export function editorExtensionPartition(id: string, revision: string): string {
	return `${EDITOR_EXTENSION_SCHEME}-${id}-${revision}`;
}
