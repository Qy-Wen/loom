import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ElectronApplication, Page } from "playwright";
import { expect, test } from "./loom.ts";

async function openLibrary(page: Page, app: ElectronApplication, root: string): Promise<void> {
	await app.evaluate(({ dialog }, path) => {
		const original = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = original;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await page.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await page.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
}

const selectFile = (page: Page, name: string) => page.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: name }).first().click();

test("Markdown keeps the reading position when edits arrive from disk", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const path = join((await root())!, "external-scroll.md");
	const filler = Array.from({ length: 130 }, (_, index) => `Paragraph ${index}\n\n`);
	const before = filler.slice(0, 55).join("");
	const after = filler.slice(55).join("");
	await writeFile(path, `${before}Reading anchor\n\nOld wording\n\n${after}`);
	await selectFile(page, "external-scroll.md");
	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	const editor = page.getByRole("textbox", { name: "Edit external-scroll.md" });
	const scroller = page.locator(".markdown-editor-input .cm-scroller");
	await scroller.evaluate((element) => { element.scrollTop = 2400; });
	const marker = editor.locator(".cm-line").filter({ hasText: /^Reading anchor$/ });
	const offset = await marker.evaluate((line) => {
		const scroll = line.closest(".cm-scroller")!;
		scroll.scrollTop += line.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 40;
		return line.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
	});
	await expect(marker).toBeInViewport();

	const inserted = Array.from({ length: 18 }, (_, index) => `New opening paragraph ${index}\n\n`).join("");
	await writeFile(path, `${inserted}${before}Reading anchor\n\nNew wording\n\n${after}`);
	await expect(editor.getByText("New wording", { exact: true })).toBeInViewport({ timeout: 15_000 });
	await expect(editor).toHaveAttribute("aria-readonly", "true");
	await expect.poll(() => marker.evaluate((line, original) => Math.abs(
		line.getBoundingClientRect().top - line.closest(".cm-scroller")!.getBoundingClientRect().top - original,
	), offset)).toBeLessThan(4);
});

test("Markdown rewraps during a library resize without a frame at the old scroll position", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	await electronApp!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1320, 850));
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const paragraphs = Array.from({ length: 16 }, (_, index) =>
		"Markdown paragraphs of different lengths ".repeat(2 + index % 5).trimEnd(),
	).join("\n\n");
	await writeFile(join((await root())!, "resize.md"), `${paragraphs}\n\nResize anchor\n\n${paragraphs}\n\n${paragraphs}`);
	await selectFile(page, "resize.md");

	const marker = page.locator(".markdown-editor-input .cm-line").filter({ hasText: "Resize anchor" });
	const trace = await marker.evaluateHandle((line) => {
		const scroll = line.closest(".cm-scroller")!;
		const offset = () => line.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
		scroll.scrollTop += offset() - 40;
		const start = { width: scroll.clientWidth, height: scroll.scrollHeight, offset: offset() };
		const samples: { width: number; offset: number; height: number }[] = [];
		const resize = new ResizeObserver(() => {
			const width = scroll.clientWidth;
			if (width !== start.width) samples.push({ width, offset: offset(), height: scroll.scrollHeight });
		});
		resize.observe(scroll);
		return { start, samples, stop: () => resize.disconnect() };
	});
	const start = await trace.evaluate(({ start }) => start);
	const divider = (await page.locator(".library-resize").boundingBox())!;
	const x = divider.x + divider.width / 2;
	const y = divider.y + divider.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	try {
		for (const distance of [80, 145, 220, 155, 65]) {
			await page.mouse.move(x + distance, y, { steps: 8 });
			await expect.poll(() => trace.evaluate(({ samples }) => samples.at(-1)?.width)).toBe(start.width - distance);
		}
		const samples = await trace.evaluate(({ samples }) => samples);
		expect(Math.max(...samples.map(({ height }) => height))).toBeGreaterThan(start.height);
		expect(Math.max(...samples.map(({ offset }) => Math.abs(offset - start.offset)))).toBeLessThan(4);
	} finally {
		await page.mouse.up();
		await trace.evaluate((observer) => observer.stop());
		await trace.dispose();
	}
});

test("Markdown opens in edit mode and switches modes in one view without losing history or position", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const file = join((await rootPath())!, "a.md");
	await writeFile(file, "# Title\n\nalpha **bold**\n\n" + "paragraph\n\n".repeat(100));
	await selectFile(loomPage, "a.md");
	const box = loomPage.getByRole("textbox", { name: "Edit a.md" });
	const toolbar = loomPage.getByRole("toolbar", { name: "Markdown view" });
	const addFavorite = toolbar.getByRole("button", { name: "Add to Favorites", exact: true });
	const removeFavorite = toolbar.getByRole("button", { name: "Remove from Favorites", exact: true });
	const readingMode = toolbar.getByRole("button", { name: "Reading mode", exact: true });
	const editMode = toolbar.getByRole("button", { name: "Edit mode", exact: true });
	const favorites = loomPage.locator(".library-sidebar .favorites-label");
	await expect(box).toBeVisible();
	await expect(loomPage.getByRole("tab", { name: "Source", exact: true })).toHaveCount(0);
	const source = loomPage.getByRole("button", { name: "Source mode", exact: true });
	await expect(source).toHaveAttribute("aria-pressed", "false");
	await expect(loomPage.locator(".markdown-editor-input")).toHaveCSS("background-color", "rgb(255, 255, 255)");
	await expect(loomPage.locator(".cm-editor")).toHaveCSS("background-color", "rgb(255, 255, 255)");
	await expect(source).toHaveAttribute("data-tooltip", "Source mode");
	await expect(toolbar.getByRole("button").nth(0)).toHaveAccessibleName("Add to Favorites");
	await expect(toolbar.getByRole("button").nth(1)).toHaveAccessibleName("Reading mode");
	await box.click();
	await addFavorite.click();
	await expect(removeFavorite).toHaveAttribute("aria-pressed", "true");
	await expect(favorites).toBeVisible();
	await expect(box).toBeFocused();
	await box.press("ControlOrMeta+End");
	await box.pressSequentially("new text");
	const original = await box.elementHandle();
	const scroll = () => loomPage.locator(".cm-scroller").evaluate((el) => el.scrollTop);
	const before = await scroll();
	await source.click();
	await expect(source).toHaveAttribute("aria-pressed", "true");
	await expect(loomPage.locator(".cm-editor")).toHaveCSS("background-color", "rgb(255, 255, 255)");
	await expect(loomPage.locator(".cm-live-hidden")).toHaveCount(0);
	await expect.poll(() => original!.evaluate((el) => el === document.querySelector(".cm-content"))).toBe(true);
	await box.pressSequentially("!");
	await source.click();
	await readingMode.click();
	await removeFavorite.click();
	await expect(addFavorite).toHaveAttribute("aria-pressed", "false");
	await expect(favorites).toHaveCount(0);
	await expect(source).toHaveCount(0);
	await editMode.hover();
	await expect(editMode).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await toolbar.hover({ position: { x: 2, y: 2 } });
	await expect(editMode).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect(toolbar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect(toolbar).toHaveCSS("border-bottom-width", "0px");
	await expect(loomPage.locator(".cm-editor")).toHaveCSS("background-color", "rgb(255, 255, 255)");
	await expect(box).toHaveAttribute("aria-readonly", "true");
	await expect.poll(() => original!.evaluate((el) => el === document.querySelector(".cm-content"))).toBe(true);
	expect(Math.abs((await scroll()) - before)).toBeLessThan(100);
	await expect.poll(() => readFile(file, "utf8")).toContain("new text!");
	await editMode.click();
	await expect(readingMode).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect(source).toHaveAttribute("aria-pressed", "false");
	await box.focus();
	await box.press("ControlOrMeta+z");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).not.toContain("new text!");
});

test("Markdown mode switching keeps the text at the top of the viewport", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const formula = `$$\n${"x +\n".repeat(24)}y\n$$`;
	await writeFile(join((await rootPath())!, "scroll.md"), `# Before formula\n\n${formula}\n\nAfter formula\n\n` + "Paragraph\n\n".repeat(80));
	await selectFile(loomPage, "scroll.md");
	const editor = loomPage.locator(".cm-editor");
	const scroller = editor.locator(".cm-scroller");
	const readingMode = loomPage.getByRole("button", { name: "Reading mode", exact: true });
	const editMode = loomPage.getByRole("button", { name: "Edit mode", exact: true });
	const math = editor.locator(".cm-live-math-block");
	await math.click();
	await expect(math).toHaveCount(0);
	await scroller.evaluate((element) => { element.scrollTop = 650; });
	const marker = editor.locator(".cm-line").filter({ hasText: "After formula" });
	await marker.evaluate((line) => {
		const scroll = line.closest(".cm-scroller")!;
		scroll.scrollTop += line.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 35;
	});
	const markerOffset = () => scroller.evaluate((element) => {
		const line = [...element.querySelectorAll(".cm-line")].find((block) => block.textContent === "After formula");
		return line ? Math.round(line.getBoundingClientRect().top - element.getBoundingClientRect().top) : null;
	});
	await expect.poll(markerOffset).toBe(35);
	const distanceFromOriginal = async () => Math.abs((await markerOffset() ?? Infinity) - 35);
	const firstReadingOffset = await readingMode.evaluate((button) => new Promise<number>((resolve) => {
		const editor = button.closest(".markdown-workbench")!.querySelector(".cm-editor")!;
		const observer = new MutationObserver(() => {
			if (!editor.classList.contains("cm-markdown-read")) return;
			observer.disconnect();
			const scroll = editor.querySelector(".cm-scroller")!;
			const line = [...scroll.querySelectorAll(".cm-line")].find((block) => block.textContent === "After formula");
			resolve(line ? Math.round(line.getBoundingClientRect().top - scroll.getBoundingClientRect().top) : Infinity);
		});
		observer.observe(editor, { attributes: true, attributeFilter: ["class"] });
		(button as HTMLButtonElement).click();
	}));
	expect(Math.abs(firstReadingOffset - 35)).toBeLessThan(4);
	await expect(editor).toHaveClass(/cm-markdown-read/);
	await expect.poll(distanceFromOriginal).toBeLessThan(4);
	await expect(math).toHaveCount(1);
	await editMode.click();
	await expect(editor).toHaveClass(/cm-markdown-edit/);
	await expect(math).toHaveCount(0);
	await expect.poll(distanceFromOriginal).toBeLessThan(4);
});

test("Markdown keeps its scroll height when a table enters the viewport and when modes switch", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const table = "| A | B |\n| --- | --- |\n" + "| Cell | Value |\n".repeat(20);
	await writeFile(join((await rootPath())!, "table-scroll.md"), "Paragraph\n\n".repeat(100) + table);
	await selectFile(loomPage, "table-scroll.md");
	const editor = loomPage.locator(".cm-editor");
	const scroller = editor.locator(".cm-scroller");
	const renderedTable = editor.locator(".cm-live-table");
	const readingMode = loomPage.getByRole("button", { name: "Reading mode", exact: true });
	const editMode = loomPage.getByRole("button", { name: "Edit mode", exact: true });
	const measure = () => scroller.evaluate(async (element) => {
		await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		return { top: element.scrollTop, height: element.scrollHeight };
	});
	await scroller.evaluate((element) => { element.scrollTop = 900; });
	await expect.poll(async () => (await measure()).top).toBeGreaterThan(700);
	await expect(renderedTable).toHaveCount(0);
	const initialHeight = (await measure()).height;
	await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
	await expect(renderedTable).toBeInViewport();
	const tableNode = (await renderedTable.elementHandle())!;
	const sameTable = () => tableNode.evaluate((element) => element === document.querySelector(".cm-live-table"));
	await readingMode.click();
	await expect(renderedTable.locator("td").first()).toHaveAttribute("contenteditable", "false");
	await expect(renderedTable.getByRole("button", { name: "Add row", exact: true })).toHaveCount(0);
	expect(await sameTable()).toBe(true);
	await editMode.click();
	await expect(renderedTable.locator("td").first()).toHaveAttribute("contenteditable", "plaintext-only");
	await expect(renderedTable.getByRole("button", { name: "Add row", exact: true })).toHaveCount(1);
	expect(await sameTable()).toBe(true);

	await scroller.evaluate((element) => { element.scrollTop = 900; });
	await expect(renderedTable).toHaveCount(0);
	const before = await measure();
	expect(Math.abs(before.height - initialHeight)).toBeLessThan(24);
	const scrollChange = async () => {
		const after = await measure();
		return Math.max(Math.abs(after.top - before.top), Math.abs(after.height - before.height));
	};
	await readingMode.click();
	await expect(editor).toHaveClass(/cm-markdown-read/);
	await expect.poll(scrollChange).toBeLessThan(3);
	await editMode.click();
	await expect(editor).toHaveClass(/cm-markdown-edit/);
	await expect.poll(scrollChange).toBeLessThan(3);
});

test("scrolling through Markdown code blocks preserves the document height estimate", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const paragraphs = "正文内容用于测试滚动位置。\n\n".repeat(100);
	const code = "```\n" + "echo ok\n".repeat(70) + "```\n\n";
	await writeFile(join((await root())!, "code-scroll.md"), paragraphs + code + paragraphs);
	await selectFile(loomPage, "code-scroll.md");
	const editor = loomPage.locator(".cm-editor");
	const scroller = editor.locator(".cm-scroller");
	const height = () => scroller.evaluate(async (element) => {
		await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		return element.scrollHeight;
	});
	const before = await height();
	await scroller.evaluate((element) => { element.scrollTop = 6000; });
	await expect(editor.locator(".cm-live-codeblock").filter({ hasText: "echo ok" }).first()).toBeVisible();
	expect(Math.abs((await height()) - before)).toBeLessThan(320);
});

test("Markdown reserves room for local images before they enter the viewport", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const path = (await root())!;
	for (const [name, width, height] of [["portrait", 320, 640], ["landscape", 800, 360]] as const) {
		await writeFile(join(path, `${name}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="blue"/></svg>`);
	}
	const pictures = "![Portrait](portrait.svg)\n\n![Landscape](landscape.svg)\n\n";
	await writeFile(join(path, "image-scroll.md"), "Paragraph\n\n".repeat(100) + pictures);
	await selectFile(loomPage, "image-scroll.md");
	const editor = loomPage.locator(".cm-editor");
	const scroller = editor.locator(".cm-scroller");
	const photos = editor.locator("img.cm-live-image");
	const measure = () => scroller.evaluate(async (element) => {
		await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		return element.scrollHeight;
	});
	await scroller.evaluate((element) => { element.scrollTop = 900; });
	await expect(photos).toHaveCount(0);
	const before = await measure();
	await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
	await expect.poll(() => photos.evaluateAll((images) => images.map((element) => (element as HTMLImageElement).naturalWidth))).toEqual([320, 800]);
	expect(Math.abs((await measure()) - before)).toBeLessThan(60);
	await scroller.evaluate((element) => { element.scrollTop = 900; });
	await expect(photos).toHaveCount(0);
	expect(Math.abs((await measure()) - before)).toBeLessThan(60);
});

test("Markdown keeps the scrollbar stable as Canvas previews enter the viewport after an edit", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const path = (await root())!;
	const paragraphs = "Paragraph\n\n".repeat(100);
	await writeFile(join(path, "Board.canvas"), JSON.stringify({
		nodes: [{ id: "card", type: "text", x: 0, y: 0, width: 180, height: 110, text: "Canvas card" }], edges: [],
	}));
	await writeFile(join(path, "canvas-scroll.md"), `${paragraphs}![[Board.canvas]]\n\n${paragraphs}`);
	await selectFile(loomPage, "canvas-scroll.md");
	const editor = loomPage.getByRole("textbox", { name: "Edit canvas-scroll.md" });
	const scroller = loomPage.locator(".cm-scroller");
	const preview = editor.locator(".markdown-canvas-plane");
	const measure = () => scroller.evaluate(async (element) => {
		await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
		return { top: element.scrollTop, height: element.scrollHeight };
	});
	await editor.press("ControlOrMeta+Home");
	await loomPage.keyboard.insertText("![[Board.canvas]]\n\n");
	await expect(preview).toHaveCount(1);
	await expect(preview).toBeInViewport();
	const before = await measure();
	const embedOffset = 5_250;
	await scroller.evaluate((element, offset) => { element.scrollTop = offset; }, embedOffset);
	await expect(preview).toBeInViewport();
	const after = await measure();
	expect(Math.abs(after.height - before.height)).toBeLessThan(40);
	expect(Math.abs(after.top - embedOffset)).toBeLessThan(40);
});

test("rendering a diagram during Markdown scrolling keeps the window width stable", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const diagram = "```mermaid\nflowchart TD\n" + Array.from({ length: 18 }, (_, i) => `N${i} --> N${i + 1}`).join("\n") + "\n```";
	await writeFile(join((await root())!, "diagram-scroll.md"), "Paragraph\n\n".repeat(100) + diagram);
	await selectFile(loomPage, "diagram-scroll.md");
	const editor = loomPage.locator(".cm-editor");
	const scroller = editor.locator(".cm-scroller");
	await expect(editor.locator(".cm-live-mermaid")).toHaveCount(0);
	const trace = await loomPage.evaluateHandle(() => {
		const width = document.documentElement.clientWidth;
		let minWidth = width;
		const sample = () => { minWidth = Math.min(minWidth, document.documentElement.clientWidth); };
		const resize = new ResizeObserver(sample);
		const additions = new MutationObserver(sample);
		resize.observe(document.documentElement);
		additions.observe(document.body, { childList: true });
		return { finish() { resize.disconnect(); additions.disconnect(); return { width, minWidth }; } };
	});
	await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
	await expect(editor.locator(".cm-live-mermaid svg")).toBeInViewport({ timeout: 20000 });
	const { width, minWidth } = await trace.evaluate((observer) => observer.finish());
	await trace.dispose();
	expect(minWidth).toBe(width);
});

test("reading hides the caret after text clicks but keeps selection, copy and search usable", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	const text = "alpha beta\n\ngamma delta\n";
	await writeFile(join(root, "a.md"), text);
	await openLibrary(loomPage, electronApp!, root);
	await selectFile(loomPage, "a.md");
	const box = loomPage.getByRole("textbox", { name: "Edit a.md" });
	const line = box.locator(".cm-line").filter({ hasText: "alpha beta" });
	const cursor = loomPage.locator(".cm-cursor-primary");
	await line.click();
	await expect(cursor).toBeVisible();
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await line.click();
	await expect(box).toBeFocused();
	await expect(cursor).toHaveCount(1);
	await expect(cursor).toBeHidden();
	await expect(box).toHaveCSS("caret-color", "rgba(0, 0, 0, 0)");

	const bounds = (await line.boundingBox())!;
	await loomPage.mouse.move(bounds.x + 1, bounds.y + bounds.height / 2);
	await loomPage.mouse.down();
	await loomPage.mouse.move(bounds.x + bounds.width - 1, bounds.y + bounds.height / 2, { steps: 5 });
	await loomPage.mouse.up();
	await expect.poll(() => loomPage.evaluate(() => window.getSelection()?.toString())).toBe("alpha beta");
	await loomPage.keyboard.press("ControlOrMeta+c");
	expect(await electronApp!.evaluate(({ clipboard }) => clipboard.readText())).toBe("alpha beta");
	await loomPage.keyboard.press("ControlOrMeta+f");
	const find = loomPage.locator('.cm-search input[name="search"]');
	await expect(find).toBeFocused();
	expect(await find.evaluate((el) => getComputedStyle(el).caretColor)).not.toBe("rgba(0, 0, 0, 0)");
	await find.pressSequentially("gamma");
	await find.press("Enter");
	await expect(box.locator(".cm-searchMatch")).toHaveText("gamma");
	await loomPage.keyboard.press("Escape");
	await line.click();
	await expect(cursor).toBeHidden();

	await loomPage.getByRole("button", { name: "Edit mode", exact: true }).click();
	await line.click();
	await expect(cursor).toBeVisible();
	await loomPage.getByRole("button", { name: "Source mode", exact: true }).click();
	await line.click();
	await expect(cursor).toBeVisible();
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await line.click();
	await expect(cursor).toBeHidden();
	expect(await readFile(join(root, "a.md"), "utf8")).toBe(text);
});

test("reading mode keeps results drawn, forbids table and task edits, copies cells and shares find", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	const file = join(root, "a.md");
	const text = "# Title\n\n**bold** and $x^2$\n\n- [ ] task\n\n```ts\nconst x = 1;\n```\n\n| A | B |\n| - | - |\n| one | two |\n\nend\n";
	await writeFile(file, text);
	await openLibrary(loomPage, electronApp!, root);
	await selectFile(loomPage, "a.md");
	const box = loomPage.getByRole("textbox", { name: "Edit a.md" });
	await expect(box).toBeVisible();
	await box.locator(".cm-live-strong").click();
	const boldLine = box.locator(".cm-line").filter({ hasText: "bold" });
	await expect(boldLine).toContainText("**bold**");
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect(boldLine.locator(".cm-live-hidden")).toHaveCount(2);
	const before = await stat(file);
	await box.locator(".cm-live-strong").click();
	await expect(box.locator(".cm-live-strong")).toHaveText("bold");
	await box.pressSequentially("forbidden");
	await box.press("Backspace");
	await box.press("ControlOrMeta+z");
	await expect(box.locator(".cm-live-checkbox")).toBeDisabled();
	await box.locator(".cm-live-checkbox").click({ force: true });
	await expect(box.locator(".cm-live-checkbox")).toHaveAttribute("aria-checked", "false");
	await box.locator(".katex-html").click();
	await expect(box.locator(".katex")).toHaveCount(1);
	const table = box.locator(".cm-live-table");
	await expect(table.locator("[contenteditable=plaintext-only]")).toHaveCount(0);
	await expect(table.locator(".cm-live-table-edit-controls")).toBeHidden();
	const one = table.locator('td[data-row="1"][data-column="0"]');
	const two = table.locator('td[data-row="1"][data-column="1"]');
	await one.click();
	await expect(one).toHaveText("one");
	await electronApp!.evaluate(({ clipboard }) => clipboard.writeText("forbidden\tdata"));
	await loomPage.keyboard.press("ControlOrMeta+v");
	const a = (await one.boundingBox())!;
	const b = (await two.boundingBox())!;
	await loomPage.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
	await loomPage.mouse.down();
	await loomPage.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
	await loomPage.mouse.up();
	await expect(table.locator(".cm-live-table-range")).toHaveCount(1);
	await loomPage.keyboard.press("ControlOrMeta+c");
	expect(await electronApp!.evaluate(({ clipboard }) => clipboard.readText())).toContain("one | two");
	await loomPage.keyboard.press("ControlOrMeta+x");
	await loomPage.keyboard.press("Delete");
	await loomPage.keyboard.press("ControlOrMeta+v");
	await expect(one).toHaveText("one");
	await expect(two).toHaveText("two");
	await loomPage.keyboard.press("ControlOrMeta+f");
	const find = loomPage.locator(".cm-search");
	await expect(find).toBeVisible();
	await expect(find.locator('input[name="replace"]')).toHaveCount(0);
	await find.locator('input[name="search"]').fill("bold");
	await find.locator('input[name="search"]').press("Enter");
	await expect(box.locator(".cm-searchMatch")).toHaveCount(1);
	await expect(box.locator(".cm-live-strong")).toHaveText("bold");
	await loomPage.getByRole("button", { name: "Edit mode", exact: true }).click();
	await expect(find.locator('input[name="search"]')).toHaveValue("bold");
	await expect(find.locator('input[name="replace"]')).toHaveCount(1);
	await loomPage.keyboard.press("Escape");
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await loomPage.waitForTimeout(1200);
	expect(await readFile(file, "utf8")).toBe(text);
	expect((await stat(file)).mtimeMs).toBe(before.mtimeMs);
});

test("large Markdown uses source editing from 2 to 10 MiB and opens read-only beyond 10 MiB", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(90000);
	const medium = "# medium\n\n" + "plain paragraph\n\n".repeat(Math.ceil(3 * 1048576 / 17));
	const large = "# large\n\n" + "plain paragraph\n\n".repeat(Math.ceil(11 * 1048576 / 17)) + "needle-at-end\n";
	await writeFile(join(root, "medium.md"), medium);
	await writeFile(join(root, "large.md"), large);
	await openLibrary(loomPage, electronApp!, root);
	await selectFile(loomPage, "medium.md");
	const box = loomPage.getByRole("textbox", { name: "Edit medium.md" });
	await expect(box).toBeVisible();
	await expect(loomPage.locator(".markdown-mode-notice")).toContainText("source mode");
	const source = loomPage.getByRole("button", { name: "Source mode", exact: true });
	await expect(source).toBeDisabled();
	await expect(source).toHaveAttribute("aria-pressed", "true");
	await expect(loomPage.locator(".cm-live-hidden")).toHaveCount(0);
	await box.focus();
	await box.press("ControlOrMeta+Home");
	await box.pressSequentially("X");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(join(root, "medium.md"), "utf8")).toBe("X" + medium);
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect(box).toHaveAttribute("aria-readonly", "true");
	await expect(source).toHaveCount(0);
	await selectFile(loomPage, "large.md");
	const reader = loomPage.getByRole("textbox", { name: "Edit large.md" });
	await expect(reader).toBeVisible();
	await expect(reader).toHaveAttribute("aria-readonly", "true");
	await expect(loomPage.locator(".markdown-mode-notice")).toContainText("read-only");
	await expect(loomPage.getByRole("button", { name: "Edit mode", exact: true })).toBeDisabled();
	const before = await stat(join(root, "large.md"));
	await reader.focus();
	await reader.press("ControlOrMeta+Home");
	await reader.pressSequentially("forbidden");
	await reader.press("ControlOrMeta+s");
	await reader.press("ControlOrMeta+f");
	const search = loomPage.locator('.cm-search input[name="search"]');
	await expect(search).toBeVisible();
	await search.pressSequentially("needle-at-end");
	await search.press("Enter");
	await expect(reader.locator(".cm-searchMatch")).toHaveText("needle-at-end");
	await expect(reader.locator(".cm-searchMatch")).toBeInViewport();
	await loomPage.keyboard.press("Escape");
	expect(await readFile(join(root, "large.md"), "utf8")).toBe(large);
	expect((await stat(join(root, "large.md"))).mtimeMs).toBe(before.mtimeMs);
});

test("source mode removes all live widgets and carries a cell caret into the raw table", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const file = join((await rootPath())!, "a.md");
	const text = "$x^2$\n\n| A | B |\n| - | - |\n| one | two |\n\n```mermaid\ngraph TD; A-->B\n```\n\nend";
	await writeFile(file, text);
	await selectFile(loomPage, "a.md");
	const box = loomPage.getByRole("textbox", { name: "Edit a.md" });
	const source = loomPage.getByRole("button", { name: "Source mode", exact: true });
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	await box.locator("td").first().click();
	await loomPage.keyboard.press("End");
	await source.click();
	await expect(box).toBeFocused();
	await expect(box.locator(".cm-live-table, .cm-live-math, .cm-live-mermaid, .cm-live-hidden")).toHaveCount(0);
	await loomPage.keyboard.type("!");
	await loomPage.keyboard.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe(text.replace("| one |", "| one! |"));
	await source.click();
	await expect(box.locator("td").first()).toHaveText("one!");
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await box.focus();
	await box.press("ControlOrMeta+z");
	await box.press("ControlOrMeta+s");
	expect(await readFile(file, "utf8")).toContain("| one! |");
	await loomPage.getByRole("button", { name: "Edit mode", exact: true }).click();
	await box.focus();
	await box.press("ControlOrMeta+z");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe(text);
});

test("outside changes update the size tier only when adopted and never lock unsaved edits", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(60000);
	const file = join(root, "a.md");
	const large = "large paragraph\n\n".repeat(Math.ceil(11 * 1048576 / 17));
	await writeFile(file, "small\n");
	await openLibrary(loomPage, electronApp!, root);
	await selectFile(loomPage, "a.md");
	const box = loomPage.getByRole("textbox", { name: "Edit a.md" });
	await expect(box).toBeVisible();
	await writeFile(file, large);
	await expect(box).toHaveAttribute("aria-readonly", "true", { timeout: 15000 });
	await writeFile(file, "small again\n");
	await expect(box).toHaveAttribute("aria-readonly", "false", { timeout: 15000 });
	await expect(box).toContainText("small again");
	await box.focus();
	await box.press("ControlOrMeta+End");
	await box.pressSequentially("mine");
	await writeFile(file, large);
	await box.press("ControlOrMeta+s");
	const reload = loomPage.getByRole("button", { name: "Reload", exact: true });
	await expect(reload).toBeVisible({ timeout: 15000 });
	await expect(box).toHaveAttribute("aria-readonly", "false");
	await expect(box).toContainText("mine");
	await reload.click();
	await expect(box).toHaveAttribute("aria-readonly", "true");
	await expect(loomPage.locator(".markdown-mode-notice")).toContainText("read-only");
	expect(await readFile(file, "utf8")).toBe(large);
});
