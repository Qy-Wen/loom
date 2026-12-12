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

export function parseEditorPackage(bytes: Buffer): EditorPackage {
	if (bytes.length > EDITOR_PACKAGE_LIMIT) throw new Error("Editor package is too large");
	const input = record(JSON.parse(bytes.toString("utf8")));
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
			revision: createHash("sha256").update(bytes).digest("hex"),
			name: { en: labels.en, "zh-CN": labels["zh-CN"] },
			extensions: [...new Set<string>(metadata.extensions)],
			editable: metadata.editable,
		},
		files,
	};
}

async function readPackage(path: string): Promise<Buffer> {
	const stat = await lstat(path);
	if (!stat.isFile() || stat.size > EDITOR_PACKAGE_LIMIT) throw new Error("Invalid editor package file");
	return readFile(path);
}

export class EditorPackages {
	private readonly packages = new Map<string, EditorPackage>();
	private readonly mutations = new SerialQueue();
	private loaded?: Promise<void>;

	constructor(private readonly directory: string) {}

	get(id: string): EditorPackage | undefined {
		return this.packages.get(id);
	}

	async list(): Promise<EditorExtension[]> {
		await this.initialize();
		return [...this.packages.values()].map(({ extension }) => extension)
			.sort((left, right) => left.id.localeCompare(right.id));
	}

	install(path: string): Promise<EditorExtension> {
		return this.mutations.run(async () => {
			await this.initialize();
			const bytes = await readPackage(path);
			const installed = parseEditorPackage(bytes);
			const { extension } = installed;
			await mkdir(this.directory, { recursive: true });
			await atomicWrite(join(this.directory, extension.id + suffix), bytes);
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
		for (const entry of entries) {
			const id = entry.slice(0, -suffix.length);
			if (!entry.endsWith(suffix) || !idPattern.test(id)) continue;
			try {
				const installed = parseEditorPackage(await readPackage(join(this.directory, entry)));
				if (installed.extension.id === id) this.packages.set(id, installed);
			} catch { /* A damaged package must not hide the other installed editors. */ }
		}
	}
}
