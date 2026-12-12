import { useEffect, useState } from "react";
import type { Asset } from "@loom/core";
import { TextFileSave } from "./preview/text-file-save.ts";

interface DocumentEntry {
	users: number;
	loaded: Promise<TextFileSave>;
	save?: TextFileSave;
	close?: () => void;
}

/** The open library's text documents outlive individual editor views while they hold edits. */
export class WorkbenchDocuments {
	private readonly entries = new Map<string, DocumentEntry>();

	get(assetId: string): TextFileSave | undefined {
		return this.entries.get(assetId)?.save;
	}

	retain(assetId: string): { loaded: Promise<TextFileSave>; release(): void } {
		let entry = this.entries.get(assetId);
		if (!entry) {
			const loading: DocumentEntry = {
				users: 0,
				loaded: window.loom.openTextDocument(assetId).then(({ handle, snapshot }) => {
					loading.close = () => { void window.loom.closeTextDocument(handle).catch(() => undefined); };
					const save = new TextFileSave(assetId, snapshot, {
						read: () => window.loom.readTextDocument(handle),
						save: (_id, text, revision) => window.loom.saveTextDocument(handle, text, revision),
					});
					if (this.entries.get(assetId) !== loading) {
						loading.close();
						return save;
					}
					loading.save = save;
					save.subscribe(() => this.releaseIfUnused(assetId, loading));
					return save;
				}),
			};
			this.entries.set(assetId, loading);
			entry = loading;
		}
		const held = entry;
		held.users++;
		return {
			loaded: held.loaded,
			release: () => {
				held.users--;
				this.releaseIfUnused(assetId, held);
			},
		};
	}

	private discard(assetId: string): void {
		const entry = this.entries.get(assetId);
		if (!entry) return;
		this.entries.delete(assetId);
		entry.save?.dispose();
		entry.close?.();
	}

	private releaseIfUnused(assetId: string, entry: DocumentEntry): void {
		const state = entry.save?.state;
		if (this.entries.get(assetId) === entry && !entry.users && !entry.save?.dirty && state !== "saving" && state !== "conflict") {
			this.discard(assetId);
		}
	}
}

export function useTextDocument(documents: WorkbenchDocuments, asset: Asset, enabled = true, attempt = 0): {
	save: TextFileSave | undefined;
	failure: string | null;
} {
	const { assetId, modifiedAt, size, relativePath } = asset;
	const [save, setSave] = useState(() => documents.get(assetId));
	const [failure, setFailure] = useState<string | null>(null);
	const [, render] = useState(0);
	const needsDocument = enabled || !!save;

	useEffect(() => {
		if (!needsDocument) return;
		let active = true;
		let unsubscribe: (() => void) | undefined;
		setFailure(null);
		const request = documents.retain(assetId);
		void request.loaded.then((session) => {
			if (!active) return;
			unsubscribe = session.subscribe(() => render((version) => version + 1));
			setSave(session);
		}, (cause: unknown) => {
			if (active) {
				request.release();
				active = false;
				setFailure(cause instanceof Error ? cause.message : String(cause));
			}
		});
		return () => {
			if (active) request.release();
			active = false;
			unsubscribe?.();
		};
	}, [assetId, attempt, documents, needsDocument]);

	useEffect(() => {
		if (!save) return;
		let active = true;
		void save.refresh(() => active).catch(() => undefined);
		return () => { active = false; };
	}, [modifiedAt, relativePath, save, size]);

	return { save, failure };
}
