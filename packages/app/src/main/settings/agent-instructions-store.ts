import { LibraryPaths } from "@loom/core/paths";
import { INSTRUCTIONS_CHAR_LIMIT, instructionCharacterCount } from "../../shared/agent-instructions.ts";
import { atomicWrite, readOptionalFile, withFileLock } from "../storage/file.ts";
import { SerialQueue } from "../storage/serial-queue.ts";

/** Standing instructions for the open library, at `.loom/agents/instructions/AGENTS.md`. */
export class AgentInstructionsStore {
	private readonly queue = new SerialQueue();
	private readonly seedPath: string | null;
	private root: string | null = null;

	/** `seedPath` is a previous app-wide file. A library without its own file receives that text once. */
	constructor(seedPath: string | null = null) {
		this.seedPath = seedPath;
	}

	get currentRoot(): string | null {
		return this.root;
	}

	bind(root: string | null): Promise<string> {
		return this.queue.run(async () => {
			this.root = root;
			if (!root) return "";
			await this.seed(root);
			return this.read(root);
		});
	}

	load(): Promise<string> {
		return this.queue.run(async () => this.root ? this.read(this.root) : "");
	}

	save(text: string, root?: string | null): Promise<string> {
		return this.queue.run(async () => {
			const target = root ?? this.root;
			if (!target) throw new Error("Open a library before editing instructions.");
			const normalized = normalizeInstructions(text);
			const count = instructionCharacterCount(normalized);
			if (count > INSTRUCTIONS_CHAR_LIMIT) {
				throw new Error(`Instructions are ${count}/${INSTRUCTIONS_CHAR_LIMIT} characters. Shorten them, then save.`);
			}
			await this.write(target, normalized);
			return normalized;
		});
	}

	private async seed(root: string): Promise<void> {
		if (await readOptionalFile(instructionsFile(root)) !== undefined || !this.seedPath) return;
		const seed = await readOptionalFile(this.seedPath);
		if (!seed?.trim()) return;
		await this.write(root, normalizeInstructions(seed));
	}

	private async read(root: string): Promise<string> {
		return normalizeInstructions((await readOptionalFile(instructionsFile(root))) ?? "");
	}

	private write(root: string, text: string): Promise<void> {
		const file = instructionsFile(root);
		return withFileLock(file, (check) => atomicWrite(file, text, check));
	}
}

function instructionsFile(root: string): string {
	return new LibraryPaths(root).instructionsFile;
}

function normalizeInstructions(text: string): string {
	return text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}
