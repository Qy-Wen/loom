import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./loom.ts";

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
