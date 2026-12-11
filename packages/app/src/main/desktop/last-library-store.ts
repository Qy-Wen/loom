import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { JsonFile } from "../storage/file.ts";

const RECENT_LIBRARY_LIMIT = 10;

export function parseLastLibrary(value: unknown): string | null {
	if (!value || typeof value !== "object") return null;
	const rootPath = (value as { rootPath?: unknown }).rootPath;
	if (typeof rootPath !== "string") return null;
	const trimmed = rootPath.trim();
	return trimmed.length > 0 ? trimmed : null;
}

export async function lastLibraryStillOpenable(rootPath: string): Promise<boolean> {
	try {
		return (await stat(rootPath)).isDirectory();
	} catch {
		return false;
	}
}

type LastLibraryFile = { rootPath: string | null; recentRoots: string[] };

function parseLastLibraryFile(value: unknown): LastLibraryFile {
	const rootPath = parseLastLibrary(value);
	const recentRoots = value && typeof value === "object" && "recentRoots" in value && Array.isArray(value.recentRoots)
		? value.recentRoots
		: [];
	const unique = new Map<string, string>();
	for (const entry of [rootPath, ...recentRoots]) {
		if (typeof entry !== "string" || !entry.trim()) continue;
		const path = entry.trim();
		const resolved = resolve(path);
		const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
		if (!unique.has(key)) unique.set(key, path);
		if (unique.size === RECENT_LIBRARY_LIMIT) break;
	}
	return { rootPath, recentRoots: [...unique.values()] };
}

export class LastLibraryStore {
	private readonly file: JsonFile<LastLibraryFile>;

	constructor(filePath: string) {
		this.file = new JsonFile(filePath, parseLastLibraryFile, { recoverCorrupt: true });
	}

	async load(): Promise<string | null> {
		return (await this.file.read())?.rootPath ?? null;
	}

	async listRecent(): Promise<string[]> {
		return (await this.file.read())?.recentRoots ?? [];
	}

	async remember(rootPath: string): Promise<void> {
		await this.file.update(async (current) => ({
			value: { rootPath: rootPath.trim() || null, recentRoots: current?.recentRoots ?? [] },
			result: undefined,
		}));
	}
}
