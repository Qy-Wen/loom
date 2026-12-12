import assert from "node:assert/strict";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EditorPackages } from "../src/main/editor-extensions/packages.ts";
import { EDITOR_API_VERSION, findEditorExtension } from "../src/shared/editor-extension.ts";

test("latest editor installation wins per suffix, including after restarting or reinstalling", async () => {
	const root = await mkdtemp(join(tmpdir(), "loom-editor-packages-"));
	try {
		const archive = async (id: string, extensions: string[]) => {
			const path = join(root, id + ".loom-editor");
			await writeFile(path, JSON.stringify({
				manifest: { id, apiVersion: EDITOR_API_VERSION, version: "1.0.0", name: { en: "Editor", "zh-CN": "编辑器" }, extensions, editable: false },
				files: { "index.html": Buffer.from("<h1>Editor</h1>").toString("base64") },
			}));
			return path;
		};
		const directory = join(root, "installed");
		const first = await archive("test.zebra", ["csv", "tsv"]);
		const second = await archive("test.alpha", ["csv"]);
		const packages = new EditorPackages(directory);
		await packages.install(first);
		const winner = await packages.install(second);
		assert.equal(findEditorExtension(await packages.list(), "Sheet.CSV")?.id, "test.alpha");
		assert.equal(findEditorExtension(await packages.list(), "Sheet.tsv")?.id, "test.zebra");

		// The recorded order takes priority even if the newest package has an older modification date.
		await utimes(join(directory, "test.alpha.loom-editor"), 1, 1);
		const reopened = new EditorPackages(directory);
		assert.deepEqual(findEditorExtension(await reopened.list(), "Sheet.csv"), winner);
		await reopened.install(first);
		const restarted = new EditorPackages(directory);
		assert.equal(findEditorExtension(await restarted.list(), "Sheet.csv")?.id, "test.zebra");
		await restarted.remove("test.zebra");
		assert.equal(findEditorExtension(await restarted.list(), "Sheet.csv")?.id, "test.alpha");
		assert.equal(findEditorExtension(await restarted.list(), "Sheet.tsv"), undefined);
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 3 });
	}
});
