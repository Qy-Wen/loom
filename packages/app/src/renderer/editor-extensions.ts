import { useEffect, useSyncExternalStore } from "react";
import type { EditorExtension } from "../shared/editor-extension.ts";

let snapshot: { extensions: EditorExtension[]; loading: boolean; error: boolean } = { extensions: [], loading: true, error: false };
let load: Promise<void> | undefined;
const listeners = new Set<() => void>();
const getSnapshot = () => snapshot;
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
};

export function refreshEditorExtensions(): Promise<void> {
	load = window.loom.listEditorExtensions().then(
		(extensions) => { snapshot = { extensions, loading: false, error: false }; },
		() => { snapshot = { ...snapshot, loading: false, error: true }; },
	).then(() => { for (const listener of listeners) listener(); });
	return load;
}

export function useEditorExtensions(): typeof snapshot {
	useEffect(() => { load ??= refreshEditorExtensions(); }, []);
	return useSyncExternalStore(subscribe, getSnapshot);
}
