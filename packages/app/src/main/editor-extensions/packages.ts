import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { EDITOR_API_VERSION, EDITOR_EXTENSION_SUFFIX, EDITOR_PACKAGE_LIMIT, type EditorExtension } from "../../shared/editor-extension.ts";
import { atomicWrite } from "../storage/file.ts";
import { SerialQueue } from "../storage/serial-queue.ts";

const idPattern = /^[a-z][a-z0-9-]{0,31}\.[a-z][a-z0-9-]{0,31}$/;
const resourcePattern = /^(?:[a-z\d][a-z\d_.-]*\/)*[a-z\d][a-z\d_.-]*$/i;
const base64Pattern = /^[a-z\d+/]*={0,2}$/i;
const suffix = `.${EDITOR_EXTENSION_SUFFIX}`;
const installedPackageLimit = EDITOR_PACKAGE_LIMIT + 128;

export interface EditorPackage {
	extension: EditorExtension;
	files: Map<string, Buffer>;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown> : undefined;
}

function name(value: unknown): value is string {
	return typeof value === "string" && value.length <= 100 && value.trim().length > 0;
}

function parseEditorPackage(input: Record<string, unknown> | undefined): EditorPackage {
	const metadata = record(input?.manifest);
	const labels = record(metadata?.name);
	const resources = record(input?.files);
	if (!metadata || !labels || !resources || metadata.apiVersion !== EDITOR_API_VERSION
		|| typeof metadata.id !== "string" || !idPattern.test(metadata.id)
		|| typeof metadata.version !== "string" || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(metadata.version)
		|| !name(labels.en) || !name(labels["zh-CN"])
		|| !Array.isArray(metadata.extensions) || !metadata.extensions.length || metadata.extensions.length > 32
		|| !metadata.extensions.every((value: unknown) => typeof value === "string" && /^[a-z0-9]{1,16}$/.test(value))
		|| typeof metadata.editable !== "boolean") throw new Error("Invalid editor manifest");

	const files = new Map<string, Buffer>();
	for (const [path, data] of Object.entries(resources)) {
		if (files.size >= 128 || path.length > 180 || !resourcePattern.test(path)
			|| typeof data !== "string" || data.length % 4 !== 0 || !base64Pattern.test(data)) {
			throw new Error("Invalid editor resource");
		}
		files.set(path, Buffer.from(data, "base64"));
	}
	if (!files.get("index.html")?.length) throw new Error("Editor package is missing index.html");
	return {
		extension: {
			id: metadata.id,
			version: metadata.version,
			revision: createHash("sha256").update(JSON.stringify({ manifest: metadata, files: resources })).digest("hex"),
			name: { en: labels.en, "zh-CN": labels["zh-CN"] },
			extensions: [...new Set<string>(metadata.extensions)],
			editable: metadata.editable,
		},
		files,
	};
}

async function readPackage(path: string, limit: number) {
	const stat = await lstat(path);
	if (!stat.isFile() || stat.size > limit) throw new Error("Invalid editor package file");
	const bytes = await readFile(path);
	if (bytes.length > limit) throw new Error("Editor package is too large");
	return { input: record(JSON.parse(bytes.toString("utf8"))), modifiedAt: stat.mtimeMs };
}

export class EditorPackages {
	private readonly directory: string;
	private readonly packages = new Map<string, EditorPackage>();
	private readonly mutations = new SerialQueue();
	private loaded?: Promise<void>;
	private installOrder = 0;

	constructor(directory: string) {
		this.directory = directory;
	}

	get(id: string): EditorPackage | undefined {
		return this.packages.get(id);
	}

	/** Newest installations come first so a format always resolves to one editor. */
	async list(): Promise<EditorExtension[]> {
		await this.initialize();
		return [...this.packages.values()].reverse().map(({ extension }) => extension);
	}

	install(path: string): Promise<EditorExtension> {
		return this.mutations.run(async () => {
			await this.initialize();
			const { input } = await readPackage(path, EDITOR_PACKAGE_LIMIT);
			const installed = parseEditorPackage(input);
			const { extension } = installed;
			const installOrder = this.installOrder + 1;
			const contents = JSON.stringify({ installOrder, manifest: input?.manifest, files: input?.files });
			if (Buffer.byteLength(contents) > installedPackageLimit) throw new Error("Editor package is too large");
			await mkdir(this.directory, { recursive: true });
			await atomicWrite(join(this.directory, extension.id + suffix), contents);
			this.installOrder = installOrder;
			this.packages.delete(extension.id);
			this.packages.set(extension.id, installed);
			return extension;
		});
	}

	remove(id: string): Promise<void> {
		return this.mutations.run(async () => {
			await this.initialize();
			if (!this.packages.has(id)) return;
			await unlink(join(this.directory, id + suffix));
			this.packages.delete(id);
		});
	}

	private initialize(): Promise<void> {
		this.loaded ??= this.load().catch((error: unknown) => {
			this.loaded = undefined;
			throw error;
		});
		return this.loaded;
	}

	private async load(): Promise<void> {
		const entries = await readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return [];
			throw error;
		});
		const loaded: { installed: EditorPackage; order: number; modifiedAt: number }[] = [];
		for (const entry of entries) {
			const id = entry.slice(0, -suffix.length);
			if (!entry.endsWith(suffix) || !idPattern.test(id)) continue;
			try {
				const { input, modifiedAt } = await readPackage(join(this.directory, entry), installedPackageLimit);
				const installed = parseEditorPackage(input);
				const value = input?.installOrder;
				const order = typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
				if (installed.extension.id === id) loaded.push({ installed, order, modifiedAt });
			} catch { /* A damaged package must not hide the other installed editors. */ }
		}
		// Older installed packages have no recorded order. Their modification dates reflect installation.
		loaded.sort((left, right) => left.order - right.order || left.modifiedAt - right.modifiedAt
			|| left.installed.extension.id.localeCompare(right.installed.extension.id));
		for (const { installed, order } of loaded) {
			this.packages.set(installed.extension.id, installed);
			this.installOrder = order;
		}
	}
}
