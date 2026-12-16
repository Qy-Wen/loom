import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { COMPOSER_IMAGE_MAX_BYTES } from "@loom/agent/composer-image";
import { stageComposerInput, takeComposerImages } from "../src/main/composer/composer-images.ts";
import { takeComposerAssets } from "../src/main/composer/composer-assets.ts";
import { attachComposerFiles } from "../src/main/composer/composer-import.ts";
import { composerFileInputs } from "../src/renderer/chat/composer-files.ts";

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const chip = { assetId: "image-1", path: "old.png", assetType: "image" as const };
const image = { filename: "image.png", mimeType: "image/png" as const, data: png.toString("base64") };

test("staging uses live asset IDs for bytes, deduplicates chips, and consumes images once", async () => {
	const root = await mkdtemp(join(tmpdir(), "loom-composer-images-"));
	try {
		const path = join(root, "renamed.PNG");
		await writeFile(path, png);
		await stageComposerInput("image-turn", [chip, chip, { assetId: "text", path: "a.md", assetType: "text" }], async (id) => {
			assert.equal(id, chip.assetId);
			return path;
		});
		assert.deepEqual(await takeComposerImages("image-turn"), [{ ...image, filename: "renamed.PNG" }]);
		assert.equal((await takeComposerAssets("image-turn")).length, 2);
		assert.deepEqual(await takeComposerImages("image-turn"), []);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("restaging removed chips clears image bytes and isolates conversations", async () => {
	const root = await mkdtemp(join(tmpdir(), "loom-composer-clear-"));
	try {
		const path = join(root, "image.png");
		await writeFile(path, png);
		await stageComposerInput("removed", [chip], async () => path);
		await stageComposerInput("other", [chip], async () => path);
		await stageComposerInput("removed", [], async () => { throw new Error("no image read expected"); });
		assert.deepEqual(await takeComposerImages("removed"), []);
		assert.deepEqual(await takeComposerAssets("removed"), []);
		assert.equal((await takeComposerImages("other")).length, 1);
		await takeComposerAssets("other");
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("missing, invalid, oversized, and excess images fail before staging references", async () => {
	const root = await mkdtemp(join(tmpdir(), "loom-composer-limits-"));
	try {
		const path = join(root, "image.png");
		await assert.rejects(stageComposerInput("limits", [chip], async () => undefined), /no longer in the library/);
		await writeFile(path, "not an image");
		await assert.rejects(stageComposerInput("limits", [chip], async () => path), /JPEG, PNG, GIF, or WebP/);
		await writeFile(path, Buffer.alloc(COMPOSER_IMAGE_MAX_BYTES + 1));
		await assert.rejects(stageComposerInput("limits", [chip], async () => path), /8 MB/);
		await writeFile(path, png);
		await assert.rejects(stageComposerInput("limits", Array.from({ length: 5 }, (_, i) => ({ ...chip, assetId: `image-${i}` })), async () => path), /up to 4/);
		assert.deepEqual(await takeComposerAssets("limits"), []);
		assert.deepEqual(await takeComposerImages("limits"), []);
		await stageComposerInput("format", [chip], async () => join(root, "image.bmp"));
		assert.deepEqual(await takeComposerImages("format"), []);
		assert.equal((await takeComposerAssets("format")).length, 1);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("native images attach as bytes and only library files take the import path", async () => {
	const root = await mkdtemp(join(tmpdir(), "loom-composer-pick-"));
	try {
		const library = join(root, "library");
		const inside = join(library, "inside.png");
		const external = join(root, "external.PNG");
		const notes = join(root, "notes.md");
		await writeFile(external, png);
		const attached = await attachComposerFiles(library, [inside, external, notes, external], async (paths) => {
			assert.deepEqual(paths, [inside, notes]);
			return [chip];
		});
		assert.deepEqual(attached, { assets: [chip], images: [{ ...image, filename: "external.PNG" }] });
		await writeFile(external, "not an image");
		await assert.rejects(attachComposerFiles(library, [external, notes], async () => {
			assert.fail("must validate images before importing other files");
		}), /JPEG, PNG, GIF, or WebP/);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("clipboard screenshots supply image bytes alongside native paths", async () => {
	const screenshot = new File([png], "screenshot.png", { type: "image/png" });
	const disk = new File(["text"], "notes.md", { type: "text/markdown" });
	const payload = await composerFileInputs([disk, screenshot], (file) => file === disk ? "native-file.md" : "");
	assert.deepEqual(payload, { paths: ["native-file.md"], images: [{ ...image, filename: "screenshot.png" }] });
	await assert.rejects(composerFileInputs([new File(["no"], "bad.png")], () => ""), /JPEG, PNG, GIF, or WebP/);
});

test("standalone images stage with library images and share the image count limit", async () => {
	const root = await mkdtemp(join(tmpdir(), "loom-composer-mixed-"));
	try {
		const path = join(root, "live.png");
		await writeFile(path, png);
		await assert.rejects(stageComposerInput("mixed", [chip], async () => path, [image, image, image, image]), /up to 4/);
		assert.deepEqual(await takeComposerImages("mixed"), []);
		assert.deepEqual(await takeComposerAssets("mixed"), []);
		await stageComposerInput("mixed", [chip], async () => path, [image]);
		assert.deepEqual(await takeComposerImages("mixed"), [
			{ ...image, standalone: true },
			{ ...image, filename: "live.png" },
		]);
		assert.equal((await takeComposerAssets("mixed")).length, 1);
	} finally { await rm(root, { recursive: true, force: true }); }
});
