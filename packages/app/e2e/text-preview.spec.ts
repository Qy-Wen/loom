import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./loom.ts";

test("text files opened from the library can be previewed, edited and saved", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const library = (await root())!;
	const json = join(library, "settings.JSON");
	const txt = join(library, "notes.txt");
	await Promise.all([
		writeFile(json, '{"enabled": false}'),
		writeFile(txt, "\uFEFFFirst line\r\nSecond line\r\n"),
		writeFile(join(library, "data.tsv"), "name\tvalue\nhello\tworld\n"),
	]);

	const toolbar = page.getByRole("toolbar", { name: "Text view" });
	const edit = toolbar.getByRole("button", { name: "Edit mode" });
	const preview = toolbar.getByRole("button", { name: "Preview mode" });
	const text = page.locator(".text-preview");
	const open = (filename: string) => page.locator(".library-sidebar .asset-row").filter({ hasText: filename }).click();

	await open("settings.JSON");
	await expect(toolbar.getByRole("button").first()).toHaveAccessibleName("Add to Favorites");
	await expect(text).toHaveText('{"enabled": false}');
	await edit.click();
	const jsonSource = page.getByRole("textbox", { name: "Edit settings.JSON" });
	await expect(jsonSource).toBeFocused();
	await expect(jsonSource.locator("span").filter({ hasText: "false" })).toBeVisible();
	await jsonSource.press("ControlOrMeta+a");
	await page.keyboard.insertText('{"enabled": true }');
	await preview.click();
	await expect(text).toHaveText('{"enabled": true }');
	expect(await readFile(json, "utf8")).toBe('{"enabled": true }');

	await open("notes.txt");
	await expect(text).toContainText("Second line");
	await page.keyboard.press("ControlOrMeta+f");
	await expect(page.locator(".find-bar input")).toBeFocused();
	await edit.click();
	const txtSource = page.getByRole("textbox", { name: "Edit notes.txt" });
	await expect(txtSource).toBeFocused();
	await txtSource.press("ControlOrMeta+a");
	await page.keyboard.insertText("First line\nUpdated line\n");
	await txtSource.press("ControlOrMeta+s");
	await expect.poll(() => readFile(txt, "utf8")).toBe("\uFEFFFirst line\r\nUpdated line\r\n");
	await preview.click();
	await expect(text).toContainText("Updated line");

	await open("data.tsv");
	await expect(text).toContainText("hello");
	await expect(edit).toBeEnabled();
});

test("json edit mode formats valid json and reports syntax errors", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const library = (await root())!;
	const json = join(library, "config.json");
	const txt = join(library, "plain.txt");
	await Promise.all([
		writeFile(json, '{"enabled":true,"nested":{"count":2,"tags":["a","b"]}}'),
		writeFile(txt, '{"notJsonFile":true}'),
	]);

	const toolbar = page.getByRole("toolbar", { name: "Text view" });
	const edit = toolbar.getByRole("button", { name: "Edit mode" });
	const preview = toolbar.getByRole("button", { name: "Preview mode" });
	const format = toolbar.getByRole("button", { name: "Format JSON" });
	const unescape = toolbar.getByRole("button", { name: "Unescape JSON" });
	const open = (filename: string) => page.locator(".library-sidebar .asset-row").filter({ hasText: filename }).click();

	await open("config.json");
	await expect(format).toHaveCount(0);
	await expect(unescape).toHaveCount(0);

	await edit.click();
	const source = page.getByRole("textbox", { name: "Edit config.json" });
	await expect(source).toBeFocused();
	await expect(format).toBeVisible();
	await expect(unescape).toBeVisible();

	await format.click();
	const expectedFormatted = '{\n  "enabled": true,\n  "nested": {\n    "count": 2,\n    "tags": [\n      "a",\n      "b"\n    ]\n  }\n}';
	await expect(source).toBeFocused();
	await preview.click();
	await expect(page.locator(".text-preview")).toHaveText(expectedFormatted);
	expect(await readFile(json, "utf8")).toBe(expectedFormatted);

	await edit.click();
	await expect(source).toBeFocused();
	await source.press("ControlOrMeta+a");
	await page.keyboard.insertText('{\n  "graph_input": "{\\"actual_model\\":\\"gpt-image-2.5-flare\\",\\"height\\":1080,\\"width\\":1920}"\n}');
	await unescape.click();
	const expectedUnescaped = '{\n  "graph_input": {\n    "actual_model": "gpt-image-2.5-flare",\n    "height": 1080,\n    "width": 1920\n  }\n}';
	await expect(source).toBeFocused();
	await preview.click();
	await expect(page.locator(".text-preview")).toHaveText(expectedUnescaped);
	expect(await readFile(json, "utf8")).toBe(expectedUnescaped);

	await edit.click();
	await expect(source).toBeFocused();
	await source.press("ControlOrMeta+a");
	await page.keyboard.insertText('{"a": 1,}');
	await format.click();
	const alert = page.locator(".text-workbench [role='alert']");
	await expect(alert).toContainText("Invalid JSON:");
	await expect(source).toBeFocused();
	// Caret jumps right before the unexpected '}', so Backspace removes the trailing comma.
	await page.keyboard.press("Backspace");
	await expect(alert).toHaveCount(0);
	await format.click();
	await preview.click();
	await expect(page.locator(".text-preview")).toHaveText('{\n  "a": 1\n}');
	expect(await readFile(json, "utf8")).toBe('{\n  "a": 1\n}');

	await open("plain.txt");
	await edit.click();
	await expect(page.getByRole("textbox", { name: "Edit plain.txt" })).toBeFocused();
	await expect(format).toHaveCount(0);
	await expect(unescape).toHaveCount(0);
});
