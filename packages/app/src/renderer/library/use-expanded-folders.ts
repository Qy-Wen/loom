import { useCallback, useLayoutEffect, useState, type SetStateAction } from "react";
import { readWorkspacePreference, writeWorkspacePreference } from "./workspace-storage.ts";

/** Parse stored expanded folder paths from workspace storage, dropping invalid or duplicate entries. */
export function parseExpandedFolders(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return [...new Set(value.filter((folder): folder is string => typeof folder === "string" && folder.length > 0))];
}

/**
 * Compute initial collapsed folders when opening or resetting a library.
 * Folders that were expanded last time stay open; all other (including newly added) folders start collapsed.
 */
export function restoreCollapsedFolders(folders: readonly string[], expanded: readonly string[]): Set<string> {
	const open = new Set(expanded);
	const collapsed = new Set<string>();
	for (const folder of folders) {
		if (!open.has(folder)) collapsed.add(folder);
	}
	return collapsed;
}

/** Collect currently expanded folder paths from the known library folders. */
export function collectExpandedFolders(folders: readonly string[], collapsed: ReadonlySet<string>): string[] {
	return folders.filter((folder) => !collapsed.has(folder));
}

/** Remove a deleted folder and any descendants from the collapsed set so a recreated folder starts fresh. */
export function removeFolderFromSet(collapsed: Set<string>, relativePath: string): Set<string> {
	const prefix = `${relativePath}/`;
	let changed = false;
	const next = new Set<string>();
	for (const folder of collapsed) {
		if (folder === relativePath || folder.startsWith(prefix)) changed = true;
		else next.add(folder);
	}
	return changed ? next : collapsed;
}

function readExpandedFolders(root: string | null): string[] {
	return root ? parseExpandedFolders(readWorkspacePreference(root, "expandedFolders")) : [];
}

function restoredForRoot(root: string | null, folders: readonly string[]): Set<string> {
	return root ? restoreCollapsedFolders(folders, readExpandedFolders(root)) : new Set();
}

export function useExpandedFolders(root: string | null, folders: readonly string[]) {
	const [state, setState] = useState<{ root: string | null; collapsed: Set<string> }>(() => ({
		root,
		collapsed: restoredForRoot(root, folders),
	}));
	const collapsedFolders = state.root === root ? state.collapsed : new Set(folders);

	useLayoutEffect(() => {
		if (state.root !== root) {
			setState({ root, collapsed: restoredForRoot(root, folders) });
			return;
		}
		if (!root) return;
		writeWorkspacePreference(root, "expandedFolders", collectExpandedFolders(folders, state.collapsed));
	}, [root, folders, state]);

	const setCollapsedFolders = useCallback((update: SetStateAction<Set<string>>) => {
		setState((previous) => {
			const next = typeof update === "function" ? update(previous.collapsed) : update;
			return next === previous.collapsed ? previous : { root: previous.root, collapsed: next };
		});
	}, []);

	const resetCollapsedFolders = useCallback((nextRoot: string | null, nextFolders: readonly string[]) => {
		setState({ root: nextRoot, collapsed: restoredForRoot(nextRoot, nextFolders) });
	}, []);

	return { collapsedFolders, setCollapsedFolders, resetCollapsedFolders };
}
