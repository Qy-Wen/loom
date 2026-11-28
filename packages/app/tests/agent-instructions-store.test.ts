import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AgentInstructionsStore } from "../src/main/settings/agent-instructions-store.ts";
import { INSTRUCTIONS_CHAR_LIMIT } from "../src/shared/agent-instructions.ts";

test("AgentInstructionsStore keeps text in the open library and refuses an overflow", async () => {
	const root = await mkdtemp(join(tmpdir(), "loom-agents-"));
	const file = join(root, ".loom", "agents", "instructions", "AGENTS.md");
	const store = new AgentInstructionsStore();
	try {
		await assert.rejects(() => store.save("Nowhere"), /Open a library/);
		assert.equal(await store.bind(root), "");
		assert.equal(await store.load(), "");
		assert.equal(await store.save("Prefer short titles.\r\n"), "Prefer short titles.\n");
		assert.equal(await readFile(file, "utf8"), "Prefer short titles.\n");
		assert.equal(await store.load(), "Prefer short titles.\n");
		await assert.rejects(() => store.save("x".repeat(INSTRUCTIONS_CHAR_LIMIT + 1)), /Shorten them/);
		assert.equal(await store.load(), "Prefer short titles.\n");
		assert.equal(await store.bind(null), "");
		assert.equal(await store.load(), "");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("AgentInstructionsStore copies a legacy home file once and leaves an existing library file", async () => {
	const home = await mkdtemp(join(tmpdir(), "loom-agents-home-"));
	const first = await mkdtemp(join(tmpdir(), "loom-agents-lib-"));
	const second = await mkdtemp(join(tmpdir(), "loom-agents-lib-"));
	const seed = join(home, "AGENTS.md");
	const store = new AgentInstructionsStore(seed);
	try {
		await writeFile(seed, "Use the house style.\n");
		await mkdir(join(second, ".loom", "agents", "instructions"), { recursive: true });
		await writeFile(join(second, ".loom", "agents", "instructions", "AGENTS.md"), "Keep this.\n");
		assert.equal(await store.bind(first), "Use the house style.\n");
		assert.equal(await readFile(join(first, ".loom", "agents", "instructions", "AGENTS.md"), "utf8"), "Use the house style.\n");
		assert.equal(await store.bind(second), "Keep this.\n");
		assert.equal(await readFile(seed, "utf8"), "Use the house style.\n");
	} finally {
		await rm(home, { recursive: true, force: true });
		await rm(first, { recursive: true, force: true });
		await rm(second, { recursive: true, force: true });
	}
});
