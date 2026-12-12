import { existsSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import type { ElectronApplication } from "playwright";
import { EDITOR_API_VERSION } from "../src/shared/editor-extension.ts";
import { expect, test } from "./loom.ts";

const example = new URL("../../../examples/plugins/musicxml-editor/", import.meta.url);
const editorFile = fileURLToPath(new URL("musicxml.loom-editor", example));

async function showEditorSettings(page: Page): Promise<void> {
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	await page.getByRole("tab", { name: "Editor extensions" }).click();
}

async function installEditor(page: Page, app: ElectronApplication, archive: string, name: string): Promise<void> {
	await app.evaluate(({ dialog }, path) => {
		dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
	}, archive);
	await showEditorSettings(page);
	await page.getByRole("button", { name: "Install from file" }).click();
	await expect(page.getByText(name, { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Close settings" }).click();
}

test("the most recently installed extension opens a format and removing it restores the earlier editor", async ({ loomPage: page, electronApp, testRoot }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const csv = join((await rootPath())!, "Sample.csv");
	await writeFile(csv, "Name,Score\nAda,1\n");
	const archive = join(testRoot, "csv.loom-editor");
	await writeFile(archive, JSON.stringify({
		manifest: { apiVersion: EDITOR_API_VERSION, id: "test.csv", version: "1.0.0", name: { en: "CSV editor", "zh-CN": "CSV 编辑器" }, extensions: ["csv"], editable: true },
		files: Object.fromEntries(Object.entries({
			"index.html": '<input type="search" aria-label="Filter CSV"><textarea aria-label="CSV source" data-loom-document-editor></textarea><script src="editor.js"></script>',
			"editor.js": `
				const input = document.querySelector("textarea");
				let generation;
				window.loomEditor.setToolbar([
					{ command: "delete" },
					{ id: "edit-csv", label: { en: "Edit CSV", "zh-CN": "编辑 CSV" } },
					{ command: "save" },
				]);
				window.loomEditor.onToolbarAction((id) => {
					if (id === "edit-csv") window.loomEditor.setEditing(true);
				});
				window.loomEditor.onDocument((document) => {
					input.value = document.text;
					input.readOnly = !document.editing;
					generation = document.generation;
				});
				input.addEventListener("input", () => window.loomEditor.edit(input.value, generation));
				window.addEventListener("keydown", (event) => {
					if (event.key.toLowerCase() === "z") document.body.dataset.undoPrevented = String(event.defaultPrevented);
				});
			`,
		}).map(([path, source]) => [path, Buffer.from(source).toString("base64")])),
	}));
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "Sample.csv" }).click();
	await expect(page.locator(".text-preview")).toContainText("Ada,1");
	await installEditor(page, electronApp!, archive, "CSV editor");

	const toolbar = page.getByRole("toolbar", { name: "CSV editor" });
	const view = page.locator(".extension-editor-guest > webview");
	const src = await view.getAttribute("src");
	const guest = () => electronApp!.context().pages().find((candidate) => candidate.url() === src);
	await expect.poll(() => !!guest()).toBe(true);
	const csvPage = guest()!;
	const input = csvPage.getByRole("textbox", { name: "CSV source" });
	const filter = csvPage.getByRole("searchbox", { name: "Filter CSV" });
	const undoFilterTyping = async () => {
		await filter.click();
		await csvPage.keyboard.insertText("Ada");
		await expect(filter).toHaveValue("Ada");
		await filter.press("ControlOrMeta+z");
		await expect(filter).toHaveValue("");
	};
	await expect(input).toHaveValue("Name,Score\nAda,1\n");
	await expect(input).not.toBeEditable();
	await undoFilterTyping();
	await expect(toolbar.getByRole("button")).toHaveCount(3);
	await expect(toolbar.getByRole("button", { name: "Edit mode", exact: true })).toHaveCount(0);
	const edit = toolbar.getByRole("button", { name: "Edit CSV", exact: true });
	await expect(edit).toHaveText("Edit CSV");
	await edit.click();
	await expect(input).toBeEditable();
	await csvPage.locator("body").evaluate((body) => { delete body.dataset.undoPrevented; });
	await input.click();
	await input.press("ControlOrMeta+z");
	await expect(csvPage.locator("body")).toHaveAttribute("data-undo-prevented", "false");
	const changeScore = async (score: number) => {
		const text = `Name,Score\nAda,${score}\n`;
		await input.click();
		await input.press("ControlOrMeta+a");
		await csvPage.keyboard.insertText(text);
		await expect(input).toHaveValue(text);
		await expect(toolbar.getByRole("button", { name: "Save" })).toBeEnabled();
	};
	await changeScore(7);
	await undoFilterTyping();
	await expect(input).toHaveValue("Name,Score\nAda,7\n");
	await input.click();
	await input.press("ControlOrMeta+z");
	await expect(input).toHaveValue("Name,Score\nAda,1\n");
	await input.press("ControlOrMeta+Shift+z");
	await expect(input).toHaveValue("Name,Score\nAda,7\n");
	expect(await readFile(csv, "utf8")).toContain("Ada,1");
	await toolbar.getByRole("button", { name: "Save" }).click();
	await expect.poll(() => readFile(csv, "utf8")).toContain("Ada,7");
	await toolbar.getByRole("button", { name: "Delete", exact: true }).click();
	const confirmation = page.getByRole("dialog");
	await expect(confirmation.getByRole("button", { name: /Move to (Recycle Bin|Trash)/ })).toBeVisible();
	await confirmation.getByRole("button", { name: "Cancel" }).click();
	expect(await readFile(csv, "utf8")).toContain("Ada,7");

	const previewArchive = join(testRoot, "preview.loom-editor");
	await writeFile(previewArchive, JSON.stringify({
		manifest: {
			apiVersion: EDITOR_API_VERSION, id: "test.preview", version: "1.0.0",
			name: { en: "CSV preview only", "zh-CN": "CSV 预览" }, extensions: ["csv"], editable: false,
		},
		files: { "index.html": Buffer.from("<h1>CSV preview</h1>").toString("base64") },
	}));
	await changeScore(8);
	await installEditor(page, electronApp!, previewArchive, "CSV preview only");
	await expect.poll(() => readFile(csv, "utf8")).toContain("Ada,8");
	await expect(view).toHaveCount(1);
	await expect(view).toHaveAttribute("src", /^loom-editor:\/\/test\.preview\//);
	await expect(page.locator(".extension-editor > .document-toolbar")).toHaveCount(0);
	await expect(page.getByRole("combobox", { name: "Open with" })).toHaveCount(0);

	await showEditorSettings(page);
	await page.getByRole("listitem").filter({ hasText: "CSV preview only" }).getByRole("button", { name: "Remove" }).click();
	await expect(page.getByText("CSV preview only", { exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Close settings" }).click();
	await expect(view).toHaveAttribute("src", src!);
	await expect(toolbar.getByRole("button", { name: "Edit CSV" })).toBeVisible();
	await expect.poll(() => !!guest()).toBe(true);
	await expect(guest()!.getByRole("textbox", { name: "CSV source" })).toHaveValue("Name,Score\nAda,8\n");
});

test("document handles expire when the same library is reopened", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const root = (await rootPath())!;
	const file = join(root, "Scoped.txt");
	await writeFile(file, "Original");
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "Scoped.txt" }).waitFor();
	const previous = await page.evaluate(async () => {
		const library = await window.loom.getLibrarySnapshot();
		return window.loom.openTextDocument(library.assets.find((asset) => asset.filename === "Scoped.txt")!.assetId);
	});
	await electronApp!.evaluate(({ dialog }, path) => {
		dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
	}, root);
	await page.evaluate(() => window.loom.openLibrary());
	await expect(page.evaluate(({ handle, snapshot }) =>
		window.loom.saveTextDocument(handle, "Stale write", snapshot.revision), previous)).rejects.toThrow("The bound library is no longer open");
	expect(await readFile(file, "utf8")).toBe("Original");
});

test("an installed editor renders, plays, edits and reports conflicting writes", async ({ loomPage: page, electronApp }, info) => {
	test.skip(!electronApp, "isolated Electron required");
	test.skip(!existsSync(editorFile), "Build examples/plugins/musicxml-editor before running this test");

	const rootPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const score = join((await rootPath())!, "Example.musicxml");
	await copyFile(new URL("example.musicxml", example), score);
	const guestErrors: string[] = [];
	electronApp!.context().on("page", (target) => {
		target.on("console", (message) => { if (message.type() === "error") guestErrors.push(message.text()); });
		target.on("pageerror", (error) => guestErrors.push(error.message));
	});
	const attachErrors = async (error: unknown): Promise<never> => {
		await info.attach("Editor console", { body: guestErrors.join("\n"), contentType: "text/plain" });
		throw error;
	};

	await installEditor(page, electronApp!, editorFile, "MusicXML score");
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "Example.musicxml" }).click();

	const view = page.locator(".extension-editor-guest > webview");
	await expect(view).toBeVisible();
	const src = await view.getAttribute("src");
	const findGuest = () => electronApp!.context().pages().find((candidate) => candidate.url() === src);
	await expect.poll(() => !!findGuest()).toBe(true);
	const guest: Page = findGuest()!;
	await expect(guest.getByRole("heading", { name: "Four notes" })).toBeVisible().catch(attachErrors);
	await expect(guest.locator("#score svg").first()).toBeVisible();
	expect(await guest.evaluate(() => [typeof Reflect.get(window, "loom"), typeof Reflect.get(window, "require")]))
		.toEqual(["undefined", "undefined"]);
	const toolbar = page.getByRole("toolbar", { name: "MusicXML score" });
	await expect(toolbar.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
	await expect(toolbar.locator("button > svg[aria-hidden=true]")).toHaveCount(6);
	await toolbar.getByRole("button", { name: "Add to Favorites", exact: true }).click();
	await expect(toolbar.getByRole("button", { name: "Remove from Favorites", exact: true })).toBeVisible();
	const play = toolbar.getByRole("button", { name: "Play", exact: true });
	await expect(play).toBeEnabled();
	await expect(play).toHaveAttribute("data-tooltip", "Play");
	const playPath = await play.locator("svg path").getAttribute("d");
	await play.click();
	const pause = toolbar.getByRole("button", { name: "Pause", exact: true });
	await expect(pause).toHaveAttribute("data-tooltip", "Pause");
	await expect(pause.locator("svg path")).not.toHaveAttribute("d", playPath!);
	await pause.click();
	await expect(play).toBeVisible();

	await toolbar.getByRole("button", { name: "Edit mode" }).click();
	const title = guest.getByRole("textbox", { name: "Score title" });
	const changeTitle = async (text: string) => {
		await title.click();
		await title.press("ControlOrMeta+a");
		await guest.keyboard.insertText(text);
		await expect(title).toHaveValue(text);
	};
	await changeTitle("Edited title");
	await expect(guest.getByRole("heading", { name: "Edited title" })).toBeVisible();
	await toolbar.getByRole("button", { name: "Undo" }).click();
	await expect(title).toHaveValue("Four notes");
	await expect(toolbar.getByRole("button", { name: "Redo" })).toBeEnabled();
	await title.click();
	await title.press("ControlOrMeta+Shift+z");
	await expect(title).toHaveValue("Edited title").catch(attachErrors);
	const save = toolbar.getByRole("button", { name: "Save", exact: true });
	await save.click();
	await expect.poll(() => readFile(score, "utf8")).toContain("<movement-title>Edited title</movement-title>");
	await changeTitle("Unsaved title");
	const edited = await readFile(score, "utf8");
	await writeFile(score, edited.replace("Edited title", "External title"));
	await save.click();
	const conflict = page.getByRole("alert").filter({ hasText: "This file was modified on disk." });
	await expect(conflict).toBeVisible();
	await expect(title).toHaveValue("Unsaved title");
	expect(await readFile(score, "utf8")).toContain("<movement-title>External title</movement-title>");
	await conflict.getByRole("button", { name: "Reload" }).click();
	await expect(title).toHaveValue("External title");
});
