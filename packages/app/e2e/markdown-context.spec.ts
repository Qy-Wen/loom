import { copyFile, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { assetRefBlocks } from "@loom/agent/composer-asset";
import { userTextFromContent } from "@loom/agent/attachments";
import type { ElectronApplication, Page } from "playwright";
import type { Locator } from "@playwright/test";
import { expect, saveChatEndpoint, test } from "./loom.ts";

type MenuItem = { label: string; type: string; enabled: boolean; checked: boolean; submenu?: MenuItem[] };
async function openFile(page: Page, app: ElectronApplication, root: string): Promise<void> {
	await app.evaluate(({ dialog }, path) => {
		const original = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = original;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await page.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await page.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await page.locator(".asset-row").filter({ hasText: "a.md" }).first().click();
	await expect(page.getByRole("textbox", { name: "Edit a.md" })).toBeVisible();
}

/** Exercise the real menu items and their IPC callbacks without leaving a native menu open in automation. */
async function menu(app: ElectronApplication, target: Locator, label?: string, x?: number, keyboard = false): Promise<MenuItem[]> {
	await app.evaluate(({ Menu }, wanted) => {
		const state = globalThis as unknown as { contextMenuItems: MenuItem[] | null };
		const describe = (items: Electron.MenuItem[]): MenuItem[] => items.filter((item) => !!item.label).map((item) => ({
			label: item.label, type: item.type, enabled: item.enabled, checked: item.checked,
			submenu: item.submenu ? describe(item.submenu.items) : undefined,
		}));
		const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
			for (const item of items) {
				if (!item.enabled) continue;
				const match = item.label === wanted ? item : item.submenu && find(item.submenu.items);
				if (match) return match;
			}
		};
		state.contextMenuItems = null;
		Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
			state.contextMenuItems = describe(this.items);
			find(this.items)?.click();
			options?.callback?.();
		};
	}, label);
	if (keyboard) await target.press("Enter");
	else await target.click({ button: "right", ...(x === undefined ? {} : { position: { x, y: 10 } }) });
	const items = () => app.evaluate(() => (globalThis as unknown as { contextMenuItems: MenuItem[] | null }).contextMenuItems);
	await expect.poll(items).not.toBeNull();
	return (await items())!;
}

const clipboardText = (app: ElectronApplication) => app.evaluate(({ clipboard }) => clipboard.readText());

test("selected Markdown joins the current draft and is sent as a snapshot", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const libraryRoot = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(libraryRoot).toBeTruthy();
	const root = (await libraryRoot())!;
	const file = join(root, "a.md");
	const source = [
		"alpha snapshot", "second line", "", "beta snapshot", "", "ignored snapshot", "",
		"| A | B | C |", "| --- | --- | --- |", "| one | two | excluded |", "| three | four | excluded |", "",
	].join("\n");
	await writeFile(file, source);
	const sent: string[] = [];
	const server = createServer(async (request, response) => {
		request.setEncoding("utf8");
		let body = "";
		for await (const chunk of request) body += chunk;
		const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] };
		sent.push(userTextFromContent(messages.findLast(({ role }) => role === "user")?.content));
		const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "selection", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end(chunk({ content: "SELECTION_REPLY" }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await saveChatEndpoint(page, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
		await page.locator(".library-sidebar .asset-row").filter({ hasText: "a.md" }).click();
		const chat = page.getByTestId("chat-composer-editor");
		await chat.fill("Summarize these excerpts");
		const editor = page.getByRole("textbox", { name: "Edit a.md" });
		const add = page.getByRole("button", { name: "Add to chat", exact: true });
		const first = editor.getByText("alpha snapshot", { exact: true });
		await first.click();
		await expect(add).toHaveCount(0);
		const selectedText = () => page.evaluate(() => window.getSelection()?.toString());
		expect((await menu(electronApp!, first, undefined, 20)).some(({ label }) => label === "Add to chat")).toBe(false);
		const start = (await first.boundingBox())!;
		const end = (await editor.getByText("second line", { exact: true }).boundingBox())!;
		await page.mouse.move(start.x + 1, start.y + start.height / 2);
		await page.mouse.down();
		await page.mouse.move(end.x + end.width - 2, end.y + end.height / 2, { steps: 6 });
		await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("alpha snapshot\nsecond line");
		await expect(add).toHaveCount(0);
		await page.mouse.up();
		await expect(add).toHaveCount(0);
		await menu(electronApp!, first, "Add to chat", 20);
		await expect(chat.getByRole("button", { name: "a.md · Lines 1–2", exact: true })).toBeVisible();
		await expect(chat).toBeFocused();
		await expect(chat).toContainText("Summarize these excerpts");
		expect(sent).toHaveLength(0);

		await writeFile(file, source.replace("alpha snapshot", "changed source"));
		await expect(editor.getByText("changed source", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Reading mode", exact: true }).click();
		const second = editor.getByText("beta snapshot", { exact: true });
		await second.click({ clickCount: 2, position: { x: 16, y: 10 } });
		await menu(electronApp!, second, "Add to chat", 16);
		await expect(chat.getByRole("button", { name: "a.md · Line 4", exact: true })).toBeVisible();
		await expect(chat.locator("[data-text-selection]")).toHaveCount(2);
		await chat.getByRole("button", { name: "a.md · Lines 1–2", exact: true }).click();
		await expect.poll(selectedText).toBe("changed source\nsecond line");
		await expect(page.getByRole("button", { name: "Edit mode", exact: true })).toBeVisible();

		const table = editor.locator(".cm-live-table");
		const one = table.getByText("one", { exact: true });
		const four = table.getByText("four", { exact: true });
		expect((await menu(electronApp!, one)).some(({ label }) => label === "Add to chat")).toBe(false);
		await four.scrollIntoViewIfNeeded();
		const corner = (await one.boundingBox())!;
		const opposite = (await four.boundingBox())!;
		await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
		await page.mouse.down();
		await page.mouse.move(opposite.x + opposite.width / 2, opposite.y + opposite.height / 2, { steps: 5 });
		await page.mouse.up();
		await expect(table.locator(".cm-live-table-range")).toHaveCount(1);
		await expect(add).toHaveCount(0);
		await menu(electronApp!, one, "Add to chat");
		await expect(chat.getByRole("button", { name: "a.md · Lines 10–11", exact: true })).toBeVisible();

		await page.getByRole("button", { name: "Edit mode", exact: true }).click();
		await one.click();
		await page.keyboard.press("Home");
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Shift+End");
		await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("ne");
		await menu(electronApp!, one, "Add to chat", 30);
		await expect(chat.getByRole("button", { name: "a.md · Line 10", exact: true })).toBeVisible();

		await page.getByRole("button", { name: "Source mode", exact: true }).click();
		const ignored = editor.getByText("ignored snapshot", { exact: true });
		await ignored.click({ clickCount: 2, position: { x: 20, y: 10 } });
		await menu(electronApp!, ignored, "Add to chat", 20);
		await chat.getByRole("button", { name: "Remove a.md · Line 6", exact: true }).click();
		await chat.press("Enter");
		await expect(page.getByText("SELECTION_REPLY", { exact: true })).toBeVisible();
		expect(sent[0]).toContain("Summarize these excerpts");
		expect(assetRefBlocks(sent[0]!)).toEqual([
			expect.objectContaining({ type: "text_selection", path: "a.md", startLine: 1, endLine: 2, text: "alpha snapshot\nsecond line" }),
			expect.objectContaining({ type: "text_selection", path: "a.md", startLine: 4, endLine: 4, text: "beta" }),
			expect.objectContaining({ type: "text_selection", path: "a.md", startLine: 10, endLine: 11, text: "| A | B |\n| --- | --- |\n| one | two |\n| three | four |" }),
			expect.objectContaining({ type: "text_selection", path: "a.md", startLine: 10, endLine: 10, text: "ne" }),
		]);
		await page.reload();
		const message = page.getByTestId("chat-user-message");
		await expect(message).toContainText("Summarize these excerpts");
		await expect(message.getByRole("button", { name: "a.md · Lines 1–2", exact: true })).toBeVisible();
		await expect(message.getByRole("button", { name: "a.md · Line 4", exact: true })).toBeVisible();
		await expect(message.getByRole("button", { name: "a.md · Lines 10–11", exact: true })).toBeVisible();
		await expect(message.getByRole("button", { name: "a.md · Line 10", exact: true })).toBeVisible();
		await message.getByRole("button", { name: "a.md · Line 4", exact: true }).click();
		await expect.poll(selectedText).toBe("beta snapshot");
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("Markdown options share the default fold level across files and remember it after reload", async ({ loomPage: page, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	const source = "# Start\n\n## Details\n\nFold this body\n\n### Child\n\nNested body\n\n# Other\n\n### Standalone\n\nKeep this body\n";
	await Promise.all([writeFile(join(root, "a.md"), source), writeFile(join(root, "b.md"), source)]);
	await openFile(page, electronApp!, root);
	const toolbar = page.getByRole("toolbar", { name: "Markdown view" });
	const options = toolbar.getByRole("button", { name: "Markdown options" });
	const open = (name: string) => page.locator(".library-sidebar .asset-row").filter({ hasText: name }).click();
	const body = (name: string) => page.getByRole("textbox", { name: `Edit ${name}` });
	const details = (name: string) => body(name).getByRole("button", { name: "Section contents of Details" });
	const choice = async (label?: string) => (await menu(electronApp!, options, label, undefined, true))
		.find((item) => item.label === "Collapse by default")?.submenu;

	await expect(toolbar.locator("button[aria-label='Insert'] + button")).toHaveAccessibleName("Markdown options");
	await expect(details("a.md")).toHaveAttribute("aria-expanded", "true");
	const initial = await choice("Heading 2");
	expect(initial?.map((item) => [item.label, item.type, item.checked])).toEqual(
		Array.from({ length: 6 }, (_, i) => [`Heading ${i + 1}`, "checkbox", false]),
	);
	await expect(details("a.md")).toHaveAttribute("aria-expanded", "false");
	await expect(body("a.md").getByText("Nested body")).toHaveCount(0);
	await expect(body("a.md").getByText("Keep this body")).toBeVisible();
	await details("a.md").click();
	await expect(details("a.md")).toHaveAttribute("aria-expanded", "true");

	await open("b.md");
	await expect(details("b.md")).toHaveAttribute("aria-expanded", "false");
	await open("a.md");
	await expect(details("a.md")).toHaveAttribute("aria-expanded", "false");
	await page.reload();
	await open("b.md");
	await expect(details("b.md")).toHaveAttribute("aria-expanded", "false");

	await toolbar.getByRole("button", { name: "Reading mode", exact: true }).click();
	const saved = await choice("Heading 2");
	expect(saved?.filter((item) => item.checked).map((item) => item.label)).toEqual(["Heading 2"]);
	await expect(body("b.md").getByText("Fold this body")).toBeVisible();
	const cleared = await choice();
	expect(cleared?.every((item) => !item.checked)).toBe(true);
	await open("a.md");
	await expect(details("a.md")).toHaveAttribute("aria-expanded", "true");
	expect(await readFile(join(root, "a.md"), "utf8")).toBe(source);
});

test("the Markdown text menu copies, cuts, pastes, selects all and uses the editor undo history", async ({ loomPage: page, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	const file = join(root, "a.md");
	const text = "alpha beta\n\ngamma delta\n";
	await writeFile(file, text);
	await openFile(page, electronApp!, root);
	const box = page.getByRole("textbox", { name: "Edit a.md" });
	const first = box.locator(".cm-line").first();
	await first.click({ clickCount: 2, position: { x: 20, y: 10 } });
	await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("alpha");
	await menu(electronApp!, first, "Copy", 20);
	await expect.poll(() => clipboardText(electronApp!)).toBe("alpha");
	await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("alpha");

	await page.getByRole("button", { name: "Source mode", exact: true }).click();
	await menu(electronApp!, first, "Select All", 20);
	await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(text);
	await menu(electronApp!, first, "Cut", 20);
	await expect(box).toHaveText("");
	await expect.poll(() => clipboardText(electronApp!)).toBe(text);
	await menu(electronApp!, first, "Paste", 5);
	await expect(box).toContainText("gamma delta");
	await menu(electronApp!, first, "Undo", 20);
	await expect(box).toHaveText("");
	await menu(electronApp!, first, "Redo", 5);
	await expect(box).toContainText("gamma delta");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe(text);
});

test("the Format submenu toggles inline styles and converts selected paragraphs with one undo", async ({ loomPage: page, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	const file = join(root, "a.md");
	const text = "alpha beta\n\nsecond line\n";
	await writeFile(file, text);
	await openFile(page, electronApp!, root);
	const box = page.getByRole("textbox", { name: "Edit a.md" });
	const first = box.locator(".cm-line").first();
	await first.click({ clickCount: 2, position: { x: 20, y: 10 } });
	const items = await menu(electronApp!, first, "Bold", 20);
	const formats = items.find((item) => item.label === "Format")?.submenu;
	expect(formats?.find((item) => item.label === "Bold")?.checked).toBe(false);
	expect(formats?.find((item) => item.label === "Heading 2")?.enabled).toBe(true);
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("**alpha** beta\n\nsecond line\n");
	await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe("alpha");
	const bold = await menu(electronApp!, first, "Bold", 20);
	expect(bold.find((item) => item.label === "Format")?.submenu?.find((item) => item.label === "Bold")?.checked).toBe(true);
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe(text);
	await box.press("ControlOrMeta+a");
	await menu(electronApp!, first, "Numbered list", 20);
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("1. alpha beta\n2. second line\n");
	await box.press("ControlOrMeta+z");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe(text);
});

test("reading offers copy and select all but disables clipboard mutations and history", async ({ loomPage: page, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	const file = join(root, "a.md");
	await writeFile(file, "alpha beta\n");
	await openFile(page, electronApp!, root);
	const box = page.getByRole("textbox", { name: "Edit a.md" });
	await box.focus();
	await box.press("ControlOrMeta+End");
	await box.pressSequentially("!");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("alpha beta\n!");
	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	const first = box.locator(".cm-line").first();
	await electronApp!.evaluate(({ clipboard }) => clipboard.writeText("forbidden"));
	const items = await menu(electronApp!, first, "Select All", 20);
	for (const label of ["Undo", "Redo", "Cut", "Paste"]) expect(items.find((item) => item.label === label)?.enabled).toBe(false);
	const selectedItems = await menu(electronApp!, first, "Copy", 20);
	expect(selectedItems.some((item) => item.label === "Format")).toBe(false);
	await expect.poll(() => clipboardText(electronApp!)).toBe("alpha beta\n!");
	await menu(electronApp!, first, "Paste", 20);
	await expect(box).toHaveAttribute("aria-readonly", "true");
	expect(await readFile(file, "utf8")).toBe("alpha beta\n!");
});

test("removing an embed from its menu is undoable and leaves the original file in the library", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const libraryPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(libraryPath).toBeTruthy();
	const root = (await libraryPath())!;
	const file = join(root, "a.md");
	const image = join(root, "still.png");
	const fixture = new URL("../../core/tests/fixtures/media/still.png", import.meta.url);
	const text = "![[still.png|Keep]]\n\nbefore ![[still.png|Remove]]after\n";
	await copyFile(fixture, image);
	await writeFile(file, text);
	await page.locator(".asset-row").filter({ hasText: "a.md" }).click();

	const box = page.getByRole("textbox", { name: "Edit a.md" });
	const embed = box.getByRole("img", { name: "Remove", exact: true });
	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	const readingItems = await menu(electronApp!, embed, "Remove embed");
	expect(readingItems.find((item) => item.label === "Remove embed")?.enabled).toBe(false);
	await expect(embed).toBeVisible();

	await page.getByRole("button", { name: "Edit mode", exact: true }).click();
	const editingItems = await menu(electronApp!, embed, "Remove embed");
	expect(editingItems.find((item) => item.label === "Remove embed")?.enabled).toBe(true);
	await expect(embed).toHaveCount(0);
	await expect(box.getByRole("img", { name: "Keep", exact: true })).toBeVisible();
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("![[still.png|Keep]]\n\nbefore after\n");
	expect(await readFile(image)).toEqual(await readFile(fixture));

	await box.press("ControlOrMeta+z");
	await expect(embed).toBeVisible();
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe(text);
});

test("table menus copy and paste cell blocks, keep partial cell text and remain read-only while reading", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const libraryPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(libraryPath).toBeTruthy();
	const root = (await libraryPath())!;
	const file = join(root, "a.md");
	const text = "| A | B |\n| - | - |\n| one | two |\n| three | four |\n\nend\n";
	await writeFile(file, text);
	await page.locator(".asset-row").filter({ hasText: "a.md" }).click();
	const box = page.getByRole("textbox", { name: "Edit a.md" });
	const table = box.locator(".cm-live-table");
	const one = table.locator('td[data-row="1"][data-column="0"]');
	const four = table.locator('td[data-row="2"][data-column="1"]');
	await expect(one).toHaveText("one");
	await menu(electronApp!, one, "Copy");
	await expect.poll(() => clipboardText(electronApp!)).toContain("| one |");

	await one.click();
	await page.keyboard.press("Home");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("Shift+End");
	await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("ne");
	await menu(electronApp!, one, "Copy", 30);
	await expect.poll(() => clipboardText(electronApp!)).toBe("ne");
	await menu(electronApp!, one, "Cut", 30);
	await expect(one).toHaveText("o");
	await menu(electronApp!, one, "Paste", 10);
	await expect(one).toHaveText("one");
	await menu(electronApp!, one, "Select All", 10);
	await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("one");

	// Collapse the text selection so Chromium starts a cell range drag.
	await page.keyboard.press("ArrowRight");
	const a = (await one.boundingBox())!;
	const b = (await four.boundingBox())!;
	await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
	await page.mouse.down();
	await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
	await page.mouse.up();
	await expect(table.locator(".cm-live-table-range")).toHaveCount(1);
	await menu(electronApp!, one, "Copy");
	await expect.poll(() => clipboardText(electronApp!)).toContain("| three | four |");
	await menu(electronApp!, one, "Cut");
	await expect(one).toHaveText("");
	await expect(four).toHaveText("");
	await menu(electronApp!, one, "Paste");
	await expect(one).toHaveText("one");
	await expect(four).toHaveText("four");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe(text);
	await electronApp!.evaluate(({ clipboard }) => clipboard.writeText("five\tsix\nseven\teight"));
	await menu(electronApp!, four, "Paste");
	await expect(table.locator("th")).toHaveCount(3);
	await expect(table.locator("tbody tr")).toHaveCount(3);
	await expect(table.locator('td[data-row="3"][data-column="2"]')).toHaveText("eight");
	await menu(electronApp!, one, "Undo");
	await expect(table.locator("th")).toHaveCount(2);
	await expect(four).toHaveText("four");

	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	const items = await menu(electronApp!, one, "Select All");
	for (const label of ["Cut", "Paste", "Undo", "Redo"]) expect(items.find((item) => item.label === label)?.enabled).toBe(false);
	expect(items.some((item) => item.label.startsWith("Insert row") || item.label.startsWith("Delete"))).toBe(false);
	await menu(electronApp!, one, "Copy");
	await expect.poll(() => clipboardText(electronApp!)).toBe(text.split("\n\n")[0].replace("| - | - |", "| --- | --- |"));
	await expect.poll(() => readFile(file, "utf8")).toBe(text);
});
