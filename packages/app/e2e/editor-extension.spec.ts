import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./loom.ts";

test("a CSV extension and the built-in view share a draft across view switches", async ({ loomPage: page, electronApp, testRoot }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const csv = join((await rootPath())!, "Sample.csv");
	await writeFile(csv, "Name,Score\nAda,1\n");
	const archive = join(testRoot, "csv.loom-editor");
	await writeFile(archive, JSON.stringify({
		manifest: { apiVersion: 1, id: "test.csv", version: "1.0.0", name: { en: "CSV editor", "zh-CN": "CSV 编辑器" }, extensions: ["csv"], editable: true },
		files: Object.fromEntries(Object.entries({
			"index.html": '<textarea aria-label="CSV source"></textarea><script src="editor.js"></script>',
			"editor.js": `
				const input = document.querySelector("textarea");
				let generation;
				window.loomEditor.onDocument((document) => {
					input.value = document.text;
					input.readOnly = !document.editing;
					generation = document.generation;
				});
				input.addEventListener("input", () => window.loomEditor.edit(input.value, generation));
			`,
		}).map(([path, source]) => [path, Buffer.from(source).toString("base64")])),
	}));
	await electronApp!.evaluate(({ dialog }, path) => {
		dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
	}, archive);
	await page.getByRole("button", { name: "Settings", exact: true }).click();
	await page.getByRole("tab", { name: "Editor extensions" }).click();
	await page.getByRole("button", { name: "Install from file" }).click();
	await expect(page.getByText("CSV editor", { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Close settings" }).click();
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "Sample.csv" }).click();

	const picker = page.getByRole("combobox", { name: "Open with" });
	await expect(picker).toHaveValue("text");
	await picker.selectOption("test.csv");
	const toolbar = page.getByRole("toolbar", { name: "CSV editor" });
	await toolbar.getByRole("button", { name: "Edit mode" }).click();
	const src = await page.locator(".extension-editor-guest > webview").getAttribute("src");
	const guest = () => electronApp!.context().pages().find((candidate) => candidate.url() === src);
	await expect.poll(() => !!guest()).toBe(true);
	const input = guest()!.getByRole("textbox", { name: "CSV source" });
	await expect(input).toHaveValue("Name,Score\nAda,1\n");
	await expect(input).toBeEditable();
	await input.click();
	await input.press("ControlOrMeta+a");
	await guest()!.keyboard.insertText("Name,Score\nAda,7\n");
	await expect(input).toHaveValue("Name,Score\nAda,7\n");
	await expect(toolbar.getByRole("button", { name: "Save" })).toBeEnabled();
	await picker.selectOption("text");
	await expect(page.locator(".text-preview")).toContainText("Ada,7");
	expect(await readFile(csv, "utf8")).toContain("Ada,1");
	await picker.selectOption("test.csv");
	await expect.poll(() => !!guest()).toBe(true);
	await expect(guest()!.getByRole("textbox", { name: "CSV source" })).toHaveValue("Name,Score\nAda,7\n");
	await toolbar.getByRole("button", { name: "Save" }).click();
	await expect.poll(() => readFile(csv, "utf8")).toContain("Ada,7");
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
