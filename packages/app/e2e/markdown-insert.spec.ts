import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { HTML_PREVIEW_LOAD_TIMEOUT, inPreview } from "./html-preview.ts";
import { expect, test } from "./loom.ts";

async function libraryPath(page: Page): Promise<string> {
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	return (await root())!;
}

function openNote(page: Page) {
	return page.locator(".library-sidebar .asset-row").filter({ hasText: "commands.md" }).click();
}

test("slash commands search in Chinese, respect IME Enter and create an editable table", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const file = join(await libraryPath(loomPage), "commands.md");
	await writeFile(file, "Before\n\nAfter\n");
	await openNote(loomPage);
	const box = loomPage.getByRole("textbox", { name: "Edit commands.md" });
	const menu = loomPage.locator(".cm-markdown-insert").getByRole("listbox");
	await box.press("ControlOrMeta+End");
	await box.press("ArrowUp");
	await box.press("ArrowUp");
	await loomPage.keyboard.insertText("/");
	const firstOption = menu.getByRole("option", { name: "Heading 1", exact: true });
	await expect(firstOption).toHaveAttribute("aria-selected", "true");
	await expect(firstOption).toHaveCSS("padding", "6px 8px");
	await expect(menu.getByRole("option").locator("svg.markdown-insert-icon[aria-hidden=true]")).toHaveCount(13);
	await box.press("ArrowUp");
	const lastOption = menu.getByRole("option", { name: "Link to a library file", exact: true });
	await expect(lastOption).toHaveAttribute("aria-selected", "true");
	await expect(lastOption).toBeInViewport({ ratio: 0.95 });
	await box.press("ArrowDown");
	await box.press("ArrowDown");
	await expect(menu.getByRole("option", { name: "Heading 2", exact: true })).toHaveAttribute("aria-selected", "true");
	await loomPage.keyboard.insertText("表格");
	await expect(menu.getByRole("option", { name: "Table", exact: true })).toHaveAttribute("aria-selected", "true");
	await box.dispatchEvent("keydown", { key: "Enter", isComposing: true });
	await expect(menu).toBeVisible();
	await box.press("Enter");

	const firstCell = box.locator(".cm-live-table th[contenteditable=plaintext-only]").first();
	await expect(firstCell).toBeFocused();
	await loomPage.keyboard.insertText("Name");
	await loomPage.keyboard.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("Before\n\n| Name |  |\n| --- | --- |\n|  |  |\n\nAfter\n");
});

test("the Insert button and slash menu create undoable, portable Markdown", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(loomPage);
	const file = join(root, "commands.md");
	const reference = join(root, "参考 (v1).md");
	await writeFile(file, "Existing paragraph\n");
	await writeFile(reference, "# Reference\n");
	await openNote(loomPage);
	const box = loomPage.getByRole("textbox", { name: "Edit commands.md" });
	const button = loomPage.getByRole("button", { name: "Insert", exact: true });
	const menu = loomPage.locator(".cm-markdown-insert").getByRole("listbox");
	await box.press("ArrowRight");
	await button.click();
	await expect(menu).toBeVisible();
	await box.press("Escape");
	await expect(menu).toBeHidden();
	await box.press("ControlOrMeta+s");
	expect(await readFile(file, "utf8")).toBe("Existing paragraph\n");

	await button.click();
	await menu.getByRole("option", { name: "Heading 2", exact: true }).click();
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("Existing paragraph\n\n## \n");
	await box.press("ControlOrMeta+z");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("Existing paragraph\n");

	await box.press("ControlOrMeta+End");
	await loomPage.keyboard.insertText("/link");
	await menu.getByRole("option", { name: "Link to a library file", exact: true }).click();
	const picker = loomPage.getByRole("dialog", { name: "Link to a library file", exact: true });
	const search = picker.getByRole("combobox", { name: "Search library files" });
	await expect(search).toBeFocused();
	await search.fill("参考");
	await expect(picker.getByRole("option", { name: "参考 (v1).md", exact: true })).toBeVisible();
	await search.press("Enter");
	await expect(picker).toHaveCount(0);
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("Existing paragraph\n\n[[参考 (v1).md]]");
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect(button).toHaveCount(0);
	const link = box.locator("[data-asset-id]").filter({ hasText: "参考 (v1).md" });
	await link.click();
	await expect(loomPage.getByRole("textbox", { name: "Edit 参考 (v1).md" })).toBeVisible();
});

test("wiki link completion filters files and replaces only the link target", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(loomPage);
	const file = join(root, "commands.md");
	const first = "Alpha/参考.md";
	const second = "Beta/参考.md";
	await mkdir(join(root, "Alpha"));
	await mkdir(join(root, "Beta"));
	await writeFile(join(root, first), "# First");
	await writeFile(join(root, second), "# Second");
	await writeFile(join(root, "unrelated.md"), "# Unrelated");
	await writeFile(file, ["后缀", "", `[[${second}#标题|别名]]`, "", "```", "", "```"].join("\n"));
	await openNote(loomPage);

	const box = loomPage.getByRole("textbox", { name: "Edit commands.md" });
	const menu = loomPage.locator(".cm-markdown-insert").getByRole("listbox");
	await box.press("ControlOrMeta+Home");
	await loomPage.keyboard.insertText("[[");
	await expect(menu.getByRole("option", { name: "unrelated.md" })).toBeVisible();
	await loomPage.getByRole("button", { name: "Insert", exact: true }).click();
	await expect(menu.getByRole("option", { name: "Heading 1", exact: true })).toBeVisible();
	await box.press("Escape");
	await box.press("Home");
	await box.press("ArrowRight");
	await box.press("ArrowRight");
	await expect(menu.getByRole("option", { name: "unrelated.md" })).toBeVisible();
	await loomPage.keyboard.insertText("参考");
	await expect(menu.getByRole("option")).toHaveCount(2);
	const activeOption = menu.locator('[aria-selected="true"]');
	const initial = await activeOption.innerText();
	await box.press("ArrowDown");
	await expect(activeOption).not.toHaveText(initial);
	const chosen = await activeOption.innerText();
	expect([first, second]).toContain(chosen);
	await box.dispatchEvent("keydown", { key: "Enter", isComposing: true });
	await expect(menu).toBeVisible();
	await box.press("Enter");
	await loomPage.keyboard.insertText(" 后续");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toContain(`[[${chosen}]] 后续后缀`);

	const existing = box.locator(".cm-line").filter({ hasText: "别名" });
	await existing.click({ modifiers: ["Alt"] });
	await box.press("Home");
	await box.press("ArrowRight");
	await box.press("ArrowRight");
	// Give CodeMirror's deferred completion query time to open if moving the caret started one.
	await expect(menu.waitFor({ state: "visible", timeout: 350 })).rejects.toThrow(/Timeout/);
	await loomPage.keyboard.insertText("Alpha");
	await menu.getByRole("option", { name: first }).click();
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toContain(`[[${first}#标题|别名]]`);

	await box.press("ControlOrMeta+End");
	await box.press("ArrowUp");
	await loomPage.keyboard.insertText("[[");
	await expect(box.locator(".cm-live-codeblock").filter({ hasText: "[[" })).toBeVisible();
	await expect(menu).toBeHidden();
});

test("wiki embed completion fills empty brackets and suggests files", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(loomPage);
	const file = join(root, "commands.md");
	const image = "Images/cover.png";
	await mkdir(join(root, "Images"));
	await copyFile(new URL("../../core/tests/fixtures/media/still.png", import.meta.url), join(root, image));
	await writeFile(join(root, "reference.md"), "# Reference");
	await writeFile(file, "![[]]\n\n");
	await openNote(loomPage);

	const box = loomPage.getByRole("textbox", { name: "Edit commands.md" });
	const menu = loomPage.locator(".cm-markdown-insert").getByRole("listbox");
	const options = menu.getByRole("option");
	await box.press("ControlOrMeta+Home");
	for (const _ of "![[") await box.press("ArrowRight");
	await expect(options).toHaveText([image, "reference.md"]);
	await loomPage.keyboard.insertText("cover");
	await box.press("Enter");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe(`![[${image}]]\n\n`);

	await box.press("ControlOrMeta+End");
	await loomPage.keyboard.insertText("![[");
	await expect(options).toHaveText([image, "reference.md"]);
	await loomPage.keyboard.insertText("cover");
	await menu.getByRole("option", { name: image, exact: true }).click();
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe(`![[${image}]]\n\n![[${image}]]`);

	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	const embeds = box.locator("img.cm-live-image");
	await expect(embeds).toHaveCount(2);
	await expect.poll(() => embeds.evaluateAll((images: HTMLImageElement[]) => images.every((image) => image.naturalWidth > 0))).toBe(true);
});

test("the caret stays beside a standalone file embed without a preview", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	await writeFile(join(root, "reference.txt"), "Reference");
	await writeFile(join(root, "commands.md"), "Before\n\n![[reference.txt]]");
	await openNote(page);

	const editor = page.getByRole("textbox", { name: "Edit commands.md", exact: true });
	const link = editor.getByRole("link", { name: "reference.txt", exact: true });
	await expect(link).toBeVisible();
	await editor.press("ControlOrMeta+End");

	const cursor = page.locator(".cm-cursor-primary");
	await expect(cursor).toBeVisible();
	await expect.poll(async () => {
		const linkBox = (await link.boundingBox())!;
		const cursorBox = (await cursor.boundingBox())!;
		return Math.abs(cursorBox.x - (linkBox.x + linkBox.width));
	}).toBeLessThan(4);
});

test("a file embed and a wiki link share the same baseline", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	await writeFile(join(root, "reference.txt"), "Reference");
	await writeFile(join(root, "commands.md"), "Before\n\n![[reference.txt]] [[reference.txt]]");
	await openNote(page);

	const editor = page.getByRole("textbox", { name: "Edit commands.md", exact: true });
	const links = editor.locator(".cm-line .markdown-file-link");
	await expect(links).toHaveCount(2);
	const [[embedText, embedUnderline], [wikiText, wikiUnderline]] = await links.evaluateAll((elements) => elements.map((link) => {
		const label = link.querySelector("span") ?? link;
		const text = document.createRange();
		text.selectNodeContents(label);
		return [text.getBoundingClientRect().bottom, link.getBoundingClientRect().bottom];
	}));
	expect(Math.abs(embedText - wikiText)).toBeLessThan(1);
	expect(Math.abs(embedUnderline - wikiUnderline)).toBeLessThan(1);
});

test("wiki note embeds render a whole document or heading and stop at cycles", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	const folder = join(root, "notes");
	await mkdir(folder);
	const report = join(folder, "Report.md");
	const source = "# Report\n\nWhole-note introduction.\n\n## Highlights\n\nThe **latest** result.\n\n### Details\n\n![[notes/Details]]\n\n![[commands]]\n\n## Other section\n\nOut of scope.";
	await writeFile(report, source);
	await writeFile(join(folder, "Details.md"), "[Follow-up](Follow-up.md)");
	await writeFile(join(folder, "Follow-up.md"), "Follow-up note.");
	await writeFile(join(root, "commands.md"), "![[notes/Report#Highlights|Project excerpt]]\n\n![[notes/Report]]\n\n![[commands]]");
	await openNote(page);

	const editor = page.getByRole("textbox", { name: "Edit commands.md", exact: true });
	const previews = editor.locator(".cm-wiki-embed > .markdown-note-embed");
	await expect(previews).toHaveCount(2);
	const excerpt = previews.first();
	const fullNote = previews.last();
	await expect(excerpt.locator("strong")).toHaveText("latest");
	await expect(excerpt.getByRole("heading", { name: "Highlights" })).toBeVisible();
	await expect(excerpt.getByRole("heading", { name: "Details" })).toBeVisible();
	await expect(excerpt.getByText("Out of scope.")).toHaveCount(0);
	await expect(fullNote.getByText("Whole-note introduction.")).toBeVisible();
	await expect(fullNote.getByText("Out of scope.")).toBeVisible();
	const title = excerpt.getByRole("link", { name: "Project excerpt", exact: true });
	const preview = excerpt.locator(":scope > .markdown-note-embed-content");
	await expect(preview).toHaveCSS("border-inline-start-width", "2px");
	await expect(excerpt).toHaveCSS("border-inline-start-width", "0px");
	const previewBox = (await preview.boundingBox())!;
	const titleBox = (await title.boundingBox())!;
	expect(titleBox.y).toBeGreaterThan(previewBox.y + previewBox.height);
	expect(titleBox.x + titleBox.width / 2).toBeCloseTo(previewBox.x + previewBox.width / 2, 0);
	await expect(excerpt.getByRole("link", { name: "Follow-up", exact: true })).toHaveAttribute("data-asset-id", /.+/);
	const cyclicLink = excerpt.getByRole("link", { name: "commands", exact: false });
	await expect(cyclicLink).toBeVisible();
	await expect(cyclicLink.locator("xpath=..").locator(":scope > .markdown-note-embed-content")).toBeEmpty();
	await expect(editor.locator(".cm-live-wiki").filter({ hasText: "commands" })).toHaveCount(1);

	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect(excerpt.locator("strong")).toHaveText("latest");
	await writeFile(report, source.replace("**latest**", "**updated**"));
	await expect(excerpt.locator("strong")).toHaveText("updated");
	await title.click();
	await expect(page.getByRole("textbox", { name: "Edit Report.md", exact: true }).locator('[data-heading="highlights"]')).toBeInViewport();
});

test("Markdown embeds live Canvas previews and stops each cyclic branch at a file link", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	await mkdir(join(root, "boards"));
	const storyboard = join(root, "boards", "分镜.canvas");
	const detail = join(root, "boards", "Detail.canvas");
	const board = (title: string) => ({
		nodes: [
			{ id: "setup", type: "text", x: -400, y: -200, width: 180, height: 110, text: `## ${title}` },
			{ id: "notes", type: "file", x: -120, y: -200, width: 220, height: 110, file: "notes.md" },
			{ id: "root", type: "file", x: 140, y: -200, width: 180, height: 110, file: "commands.md" },
			{ id: "detail", type: "file", x: -400, y: -50, width: 360, height: 230, file: "boards/Detail.canvas" },
			{ id: "image", type: "file", x: 140, y: -50, width: 180, height: 130, file: "still.png" },
		],
		edges: [{ id: "next", fromNode: "setup", toNode: "notes", fromSide: "right", toSide: "left", label: "Next scene" }],
	});
	await writeFile(storyboard, JSON.stringify(board("Opening scene")));
	await writeFile(detail, JSON.stringify({ nodes: [
		{ id: "back", type: "file", x: 0, y: 0, width: 180, height: 70, file: "boards/分镜.canvas" },
	], edges: [] }));
	await copyFile(new URL("../../core/tests/fixtures/media/still.png", import.meta.url), join(root, "still.png"));
	await writeFile(join(root, "notes.md"), "Scene notes\n\n![[boards/分镜.canvas|Back to storyboard]]");
	await writeFile(join(root, "commands.md"), [
		"| Board |\n| --- |\n| ![[boards/分镜.canvas]] |",
		"![[boards/分镜.canvas|Storyboard]]",
		"![[boards/分镜.canvas|Second preview]]",
	].join("\n\n"));
	await openNote(page);

	const editor = page.locator(".markdown-editor-input");
	const previews = editor.locator(".cm-wiki-embed > .markdown-canvas-embed");
	const first = previews.filter({ has: page.getByRole("link", { name: "Storyboard", exact: true }) });
	const preview = first.locator(":scope > .markdown-canvas-embed-content");
	const scene = preview.locator(":scope > .markdown-canvas-plane");
	await expect(scene.getByRole("heading", { name: "Opening scene" })).toBeVisible();
	const previewBox = (await preview.boundingBox())!;
	const titleBox = (await first.getByRole("link", { name: "Storyboard", exact: true }).boundingBox())!;
	expect(titleBox.y).toBeGreaterThan(previewBox.y + previewBox.height);
	expect(titleBox.x + titleBox.width / 2).toBeCloseTo(previewBox.x + previewBox.width / 2, 0);
	const canvasContent = (link: Locator) => link.locator("xpath=..").locator(":scope > .markdown-canvas-embed-content");
	await expect(scene.locator(":scope > .markdown-canvas-lines > path")).toHaveCount(1);
	await expect(scene.getByText("Next scene", { exact: true })).toBeVisible();
	await expect(scene.getByText("Scene notes", { exact: true })).toBeVisible();
	await expect.poll(() => scene.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
	await expect(canvasContent(scene.getByRole("link", { name: "Back to storyboard" }))).toBeEmpty();
	await expect(scene.getByRole("link", { name: "commands.md" }).locator("xpath=..").locator(":scope > .markdown-note-embed-content")).toBeEmpty();
	const nested = scene.locator(".markdown-canvas-plane");
	await expect(canvasContent(nested.getByRole("link", { name: "分镜.canvas" }))).toBeEmpty();
	await expect(nested).toHaveCount(1);
	await expect(editor.locator(".cm-live-table").getByRole("link", { name: "分镜.canvas" })).toBeVisible();
	await expect(editor.locator(".cm-live-table .markdown-canvas-embed")).toHaveCount(0);

	const second = previews.filter({ has: page.getByRole("link", { name: "Second preview", exact: true }) });
	await second.scrollIntoViewIfNeeded();
	await expect(second.getByRole("heading", { name: "Opening scene" })).toBeVisible();
	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	await writeFile(storyboard, JSON.stringify(board("Revised scene")));
	await expect(second.getByRole("heading", { name: "Revised scene" })).toBeVisible();
	await second.getByRole("link", { name: "Back to storyboard", exact: true }).click();
	const canvas = page.getByRole("region", { name: "Canvas 分镜.canvas" });
	await expect(canvas.getByRole("heading", { name: "Revised scene" })).toBeVisible();
	const back = canvas.locator(".canvas-file-markdown").getByRole("link", { name: "Back to storyboard" });
	await expect(back).toBeVisible();
	await expect(canvasContent(back)).toBeEmpty();
});

test("the Markdown editor and embedded notes use the library scrollbar style", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	const paragraphs = "A paragraph to make the note scroll.\n\n".repeat(60);
	await writeFile(join(root, "reference.md"), paragraphs);
	await writeFile(join(root, "commands.md"), `![[reference.md]]\n\n${paragraphs}`);
	await openNote(page);

	const embedded = page.locator(".markdown-note-embed-content");
	await expect(embedded).toBeVisible();
	const library = page.locator(".library-sidebar .library-scroll").first();
	const scrollbar = (locator: typeof library) => locator.evaluate((element) => {
		const width = parseFloat(getComputedStyle(element, "::-webkit-scrollbar").width);
		const thumb = getComputedStyle(element, "::-webkit-scrollbar-thumb");
		return { width, thumb: width - parseFloat(thumb.borderLeftWidth) - parseFloat(thumb.borderRightWidth), color: thumb.backgroundColor };
	});
	await page.mouse.move(600, 20);
	const style = await scrollbar(library);
	for (const area of [page.locator(".markdown-editor-input .cm-scroller"), embedded]) {
		await expect.poll(() => area.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
		expect(await scrollbar(area)).toEqual(style);
	}
});

test("HTML wiki embeds load before scrolling into view and keep their guest across Markdown modes", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	await writeFile(join(root, "report.html"), `<!doctype html><html><head><style>h1 { color: rgb(20, 60, 100); }</style></head>
		<body><h1>Quarterly report</h1><button id="activate">Update</button><p id="status">Waiting</p>
		<script>
			const statusElement = document.getElementById("status");
			statusElement.textContent = "Running";
			document.getElementById("activate").onclick = () => { statusElement.textContent = "Updated"; };
		</script></body></html>`);
	await writeFile(join(root, "commands.md"), [
		"| File |\n| --- |\n| ![[report.html]] |",
		"Before![[report.html|Report preview]]After",
		"![[collection.md]]",
	].join("\n\n"));
	await writeFile(join(root, "collection.md"), [
		...Array.from({ length: 20 }, (_, index) => `Paragraph ${index}`),
		"![[report.html|Delayed preview]]",
	].join("\n\n"));
	await openNote(page);
	const editor = page.locator(".markdown-editor-input");
	const preview = editor.locator('webview[aria-label="Report preview"]');
	const delayed = editor.locator('[data-html-preview-title="Delayed preview"]');
	const delayedPreview = delayed.locator("webview");
	const status = (guest: Locator) => inPreview(guest, 'document.querySelector("#status")?.textContent');
	await expect.poll(() => status(preview), { timeout: HTML_PREVIEW_LOAD_TIMEOUT }).toBe("Running");
	expect(await inPreview(preview, 'getComputedStyle(document.querySelector("h1")).color')).toBe("rgb(20, 60, 100)");
	expect(await inPreview(preview, 'typeof window.require + " " + typeof window.loom')).toBe("undefined undefined");
	await expect(delayed).toBeAttached();
	await expect(delayedPreview).toHaveCount(0);
	const height = await delayed.evaluate((node) => node.getBoundingClientRect().height);
	await expect(editor.locator(".cm-live-table").getByRole("link", { name: "report.html" })).toBeVisible();
	await inPreview(preview, 'document.querySelector("button").click()');
	await expect.poll(() => status(preview)).toBe("Updated");
	await page.getByRole("textbox", { name: "Edit commands.md" }).press("ArrowRight");
	await expect.poll(() => status(preview)).toBe("Updated");
	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect.poll(() => status(preview)).toBe("Updated");
	await editor.locator(".markdown-note-embed-content").scrollIntoViewIfNeeded();
	const delayGap = await delayed.evaluate((node) => {
		const scroller = node.closest<HTMLElement>(".markdown-note-embed-content")!;
		const bottom = scroller.getBoundingClientRect().bottom;
		scroller.scrollTop += node.getBoundingClientRect().top - bottom - 120;
		return node.getBoundingClientRect().top - bottom;
	});
	expect(delayGap).toBeGreaterThan(90);
	await expect(delayed).not.toBeInViewport();
	await expect.poll(() => status(delayedPreview), { timeout: HTML_PREVIEW_LOAD_TIMEOUT }).toBe("Running");
	await delayed.scrollIntoViewIfNeeded();
	await expect(delayed).toBeInViewport();
	expect(await status(delayedPreview)).toBe("Running");
	expect(await delayed.evaluate((node) => node.getBoundingClientRect().height)).toBe(height);
});

test("responsive HTML embeds lay out at the Markdown column width", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	await writeFile(join(root, "diagram.html"), `<!doctype html><style>
		body { margin: 0; }
		section { overflow: hidden; }
		main { width: 1120px; height: 600px; transform-origin: top left; }
	</style><section><main>Responsive diagram</main></section><script>
		const frame = document.querySelector('section');
		const diagram = document.querySelector('main');
		function fit() {
			const scale = Math.min(1, innerWidth / 1120);
			diagram.style.transform = 'scale(' + scale + ')';
			frame.style.height = Math.ceil(600 * scale) + 'px';
		}
		addEventListener('resize', fit);
		fit();
	</script>`);
	await writeFile(join(root, "commands.md"), "![[diagram.html]]");
	await openNote(page);
	const frame = page.locator(".markdown-embed-html");
	const guest = frame.locator("webview");
	const columnWidth = () => frame.evaluate((node) => node.clientWidth);
	const sizing = () => inPreview(guest, `({ viewport: innerWidth,
		content: Math.round(document.querySelector('main').getBoundingClientRect().width) })`);
	const before = await columnWidth();
	expect(before).toBeLessThan(1120);
	await expect.poll(sizing, { timeout: HTML_PREVIEW_LOAD_TIMEOUT }).toEqual({ viewport: before, content: before });

	const divider = (await page.locator(".side-resize").boundingBox())!;
	const x = divider.x + divider.width / 2;
	const y = divider.y + divider.height / 2;
	const heightTrace = await frame.evaluateHandle((node) => {
		let start = 0;
		let max = 0;
		const observer = new ResizeObserver(() => { max = Math.max(max, node.getBoundingClientRect().height); });
		return {
			start() {
				start = max = node.getBoundingClientRect().height;
				observer.observe(node);
			},
			finish() { observer.disconnect(); return max - start; },
		};
	});
	await page.mouse.move(x, y);
	await page.mouse.down();
	try {
		await page.mouse.move(x - 140, y, { steps: 8 });
		await expect.poll(columnWidth).toBeLessThan(before - 100);
		await expect.poll(async () => (await guest.boundingBox())?.width ?? Infinity).toBeLessThan(before - 100);
		expect(await sizing()).toEqual({ viewport: before, content: before });

		// Read both boxes before ResizeObserver can run, as happens during a layout update.
		const widthChange = await frame.evaluate((node) => {
			const preview = node.querySelector("webview")!;
			const before = preview.getBoundingClientRect().width;
			const width = node.style.inlineSize;
			try {
				node.style.inlineSize = "calc(100% - 32px)";
				return before - preview.getBoundingClientRect().width;
			} finally { node.style.inlineSize = width; }
		});
		expect(widthChange).toBeGreaterThan(30);

		await heightTrace.evaluate((trace) => trace.start());
	} finally {
		await page.mouse.up();
	}
	const draggedWidth = await columnWidth();
	await expect.poll(sizing).toEqual({ viewport: draggedWidth, content: draggedWidth });
	expect(await heightTrace.evaluate((trace) => trace.finish())).toBeLessThan(3);
	await heightTrace.dispose();

	await electronApp!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(920, 800));
	await expect.poll(columnWidth).toBeLessThan(draggedWidth);
	const after = await columnWidth();
	await expect.poll(sizing).toEqual({ viewport: after, content: after });
});

test("a tall HTML embed follows the Markdown scroll through a viewport-sized guest", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	await writeFile(join(root, "tall.html"), `<!doctype html><style>
		body { margin: 0; } main { height: 2100px; }
		button { margin: 1200px 48px 0; }
	</style><main><button onclick="this.textContent = 'Clicked'">In the middle</button></main>`);
	await writeFile(join(root, "commands.md"), "# Tall diagram\n\n![[tall.html]]\n\n" + "Following paragraph.\n\n".repeat(40));
	await writeFile(join(root, "other.md"), "# Another tab");
	const openTab = (name: string) => page.locator(".library-sidebar .asset-row").filter({ hasText: name }).click({ button: "middle" });
	const noteTab = page.getByRole("tab", { name: "commands.md", exact: true });
	await openTab("commands.md");
	const editor = page.locator(".markdown-editor-input");
	const frame = editor.locator(".markdown-embed-html");
	const guest = frame.locator("webview");
	const scroller = editor.locator(".cm-scroller");
	const scrollInfo = () => inPreview(guest, "({ height: innerHeight, scrollY, fullHeight: document.documentElement.scrollHeight })");
	await expect(frame).toHaveClass(/\bmarkdown-html-windowed\b/);
	await expect.poll(scrollInfo).toMatchObject({ fullHeight: 2100, scrollY: 0 });
	const initialHeight = await frame.evaluate((node) => node.clientHeight);
	expect(initialHeight).toBeGreaterThan(2000);
	const guestHeight = (await scrollInfo() as { height: number }).height;
	expect(guestHeight).toBeLessThan(initialHeight);

	await scroller.evaluate((node) => { node.scrollTop += 940; });
	await expect.poll(async () => (await scrollInfo() as { scrollY: number })?.scrollY).toBeGreaterThan(800);
	const box = (await guest.boundingBox())!;
	expect(Math.abs(box.y - (await scroller.boundingBox())!.y)).toBeLessThan(2);
	const middle = await inPreview(guest, `(() => {
		const { x, y, width, height } = document.querySelector("button").getBoundingClientRect();
		return { x: x + width / 2, y: y + height / 2 };
	})()`) as { x: number; y: number };
	await page.mouse.click(box.x + middle.x, box.y + middle.y);
	await expect.poll(() => inPreview(guest, 'document.querySelector("button").textContent')).toBe("Clicked");

	const before = await scroller.evaluate((node) => node.scrollTop);
	await page.mouse.move(box.x + 40, box.y + 100);
	await page.mouse.wheel(0, -340);
	await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeLessThan(before - 200);
	await expect.poll(async () => (await scrollInfo() as { scrollY: number })?.scrollY).toBeLessThan(700);
	expect(await frame.evaluate((node) => node.clientHeight)).toBe(initialHeight);

	await openTab("other.md");
	await noteTab.click();
	await expect(frame).toHaveClass(/\bmarkdown-html-windowed\b/);
	await expect.poll(async () => (await scrollInfo() as { scrollY: number })?.scrollY).toBeGreaterThan(300);
});

test("a measured HTML embed keeps its height outside the Markdown viewport", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	await writeFile(join(root, "tall.html"), '<!doctype html><body style="margin:0"><main style="height:2400px">Tall content</main>');
	await writeFile(join(root, "commands.md"), "# Start\n\n![[tall.html]]\n\n" + "Following paragraph.\n\n".repeat(140));
	await openNote(page);
	const scroller = page.locator(".markdown-editor-input .cm-scroller");
	const embed = scroller.locator(".markdown-embed-html");
	await expect.poll(() => embed.evaluate((element) => element.clientHeight), { timeout: HTML_PREVIEW_LOAD_TIMEOUT }).toBeGreaterThan(2200);
	await scroller.evaluate((element) => { element.scrollTop = 4100; });
	await expect(embed).toHaveCount(0);
	const height = await scroller.evaluate((element) => element.scrollHeight);

	// Force CodeMirror to rebuild its height map while it cannot measure the embed from the DOM.
	await scroller.evaluate((element) => { element.querySelector<HTMLElement>(".cm-content")!.style.whiteSpace = "pre"; });
	await electronApp!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1010, 740));
	await expect.poll(async () => Math.abs((await scroller.evaluate((element) => element.scrollHeight)) - height)).toBeLessThan(180);

	const bounds = (await scroller.boundingBox())!;
	await page.mouse.move(bounds.x + 10, bounds.y + 60);
	await page.mouse.wheel(0, -5500);
	await expect.poll(() => embed.evaluate((element) => element.clientHeight), { timeout: HTML_PREVIEW_LOAD_TIMEOUT }).toBeGreaterThan(2200);
	await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
	await expect(scroller.locator(".cm-line").filter({ hasText: "Start" })).toBeInViewport();
});

for (const [feature, style] of [
	["fixed controls", "position: fixed; bottom: 0"],
	["viewport-relative sizing", "height: 14vh"],
]) test(`a tall HTML embed with ${feature} keeps its document viewport`, async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	await writeFile(join(root, "sized.html"), `<!doctype html><style>
		body { margin: 0; } main { height: 2100px; } button { ${style}; }
	</style><main><button>At the bottom</button></main>`);
	await writeFile(join(root, "commands.md"), "![[sized.html]]");
	await openNote(page);
	const frame = page.locator(".markdown-embed-html");
	const guest = frame.locator("webview");
	await expect.poll(() => inPreview(guest, "innerHeight"), { timeout: HTML_PREVIEW_LOAD_TIMEOUT }).toBe(2100);
	await expect(frame).not.toHaveClass(/\bmarkdown-html-windowed\b/);
});

test("wide and tall HTML embeds scale to the Markdown width and grow with their content", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	await writeFile(join(root, "wide.html"), `<!doctype html><style>
		body { margin: 0; }
		main { position: relative; width: 1600px; height: 1100.25px; }
		main.expanded { height: 1500.25px; }
		button { position: absolute; left: 32px; top: 32px; width: 140px; height: 64px; }
		footer { position: absolute; right: 0; bottom: 0; }
	</style><main><button>Expand</button><footer>End of report</footer></main>
	<script>document.querySelector('button').onclick = () => document.querySelector('main').classList.add('expanded');</script>`);
	await writeFile(join(root, "commands.md"), "![[wide.html]]\n\n" + "After the report.\n\n".repeat(30));
	await openNote(page);
	const frame = page.locator(".markdown-embed-html");
	const guest = frame.locator("webview");
	const documentSize = () => inPreview(guest, `({ width: innerWidth, height: innerHeight,
		scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight })`);
	await expect.poll(documentSize, { timeout: HTML_PREVIEW_LOAD_TIMEOUT }).toEqual({
		width: 1600, height: 1101, scrollWidth: 1600, scrollHeight: 1101,
	});
	const size = () => frame.evaluate((node) => ({ width: node.clientWidth, height: node.clientHeight }));
	const before = await size();
	expect(before.width).toBeLessThan(1600);
	expect(Math.abs(before.height - before.width * 1101 / 1600)).toBeLessThan(2);
	const bounds = (await guest.boundingBox())!;
	const scale = bounds.width / 1600;
	await page.mouse.click(bounds.x + 100 * scale, bounds.y + 64 * scale);
	await expect.poll(documentSize).toEqual({ width: 1600, height: 1501, scrollWidth: 1600, scrollHeight: 1501 });
	await expect.poll(async () => (await size()).height).toBeGreaterThan(before.height);

	await electronApp!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(920, 800));
	await expect.poll(async () => (await size()).width).toBeLessThan(before.width);
	await expect.poll(async () => {
		const { width, height } = await size();
		return Math.abs(height - width * 1501 / 1600);
	}).toBeLessThan(2);
	expect(await documentSize()).toEqual({ width: 1600, height: 1501, scrollWidth: 1600, scrollHeight: 1501 });
	const resizedBounds = (await guest.boundingBox())!;
	await page.mouse.move(resizedBounds.x + resizedBounds.width / 2, resizedBounds.y + 100);
	await page.mouse.wheel(0, 300);
	await expect.poll(() => page.locator(".markdown-editor-input .cm-scroller").evaluate((node) => node.scrollTop)).toBeGreaterThan(100);
	expect(await inPreview(guest, "scrollY")).toBe(0);
});

test("native Markdown library embeds share wiki preview controls and layout", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	const media = new URL("../../core/tests/fixtures/media/", import.meta.url);
	await Promise.all([
		copyFile(new URL("still.png", media), join(root, "cover.png")),
		copyFile(new URL("clip.mp4", media), join(root, "demo.mp4")),
		writeFile(join(root, "demo.html"), "<!doctype html><h1>Interactive HTML preview</h1>"),
		writeFile(join(root, "guide.md"), "# Guide\n\nIntro before section\n\n## Details\n\nEmbedded chapter\n\n## More\n\nAfter section"),
		writeFile(join(root, "board.canvas"), JSON.stringify({
			nodes: [{ id: "card", type: "text", text: "Canvas card", x: 0, y: 0, width: 200, height: 80 }],
			edges: [],
		})),
		writeFile(join(root, "commands.md"), [
			"![Cover](./cover.png)",
			"![[cover.png|Wiki cover]]",
			"![Video][movie]",
			"![Site](./demo.html)",
			"![Chapter](./guide.md#Details)",
			"![Board][board]",
			"| Preview |\n| --- |\n| ![Table video][movie] |",
			"[movie]: ./demo.mp4\n[board]: ./board.canvas",
		].join("\n\n")),
	]);
	await openNote(page);
	const editor = page.getByRole("textbox", { name: "Edit commands.md", exact: true });
	const embed = (name: string) => editor.locator(".cm-wiki-embed").filter({ has: page.getByRole("link", { name, exact: true }) });
	for (const name of ["Cover", "Wiki cover"]) {
		await expect(embed(name).locator(".markdown-embed-media")).toBeVisible();
		await expect(embed(name).getByRole("img", { name, exact: true })).toBeVisible();
	}
	await embed("Cover").getByRole("img").click({ modifiers: ["Alt"] });
	await expect(editor).toContainText("![Cover](./cover.png)");
	await expect(embed("Cover")).toHaveCount(0);
	await editor.press("Escape");
	await expect(embed("Cover").getByRole("img")).toBeVisible();

	await expect(embed("Video").locator("video")).toHaveAttribute("controls", "");
	const html = embed("Site").locator("webview");
	await expect.poll(() => inPreview(html, 'document.querySelector("h1")?.textContent'), {
		timeout: HTML_PREVIEW_LOAD_TIMEOUT,
	}).toBe("Interactive HTML preview");
	const chapter = embed("Chapter").locator(".markdown-note-embed-content");
	await expect(chapter).toContainText("Embedded chapter");
	await expect(chapter).not.toContainText("Intro before section");
	await expect(chapter).not.toContainText("After section");
	await editor.press("ControlOrMeta+End");
	await expect(embed("Board").locator(".markdown-canvas-embed-content")).toContainText("Canvas card");
	const table = editor.locator(".cm-live-table");
	await expect(table.getByRole("link", { name: "Table video", exact: true })).toBeVisible();
	await expect(table.locator("video")).toHaveCount(0);

	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect(embed("Chapter").locator(".markdown-note-embed-content")).toContainText("Embedded chapter");
});

test("wiki embeds play media, open files and reveal only the chosen source", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	const file = join(root, "commands.md");
	for (const name of ["clip.mp4", "still.png"]) {
		await copyFile(new URL(`../../core/tests/fixtures/media/${name}`, import.meta.url), join(root, name));
	}
	const wave = Buffer.alloc(44 + 16_000);
	wave.write("RIFF", 0);
	wave.writeUInt32LE(wave.length - 8, 4);
	wave.write("WAVEfmt ", 8);
	wave.writeUInt32LE(16, 16);
	wave.writeUInt16LE(1, 20);
	wave.writeUInt16LE(1, 22);
	wave.writeUInt32LE(8_000, 24);
	wave.writeUInt32LE(16_000, 28);
	wave.writeUInt16LE(2, 32);
	wave.writeUInt16LE(16, 34);
	wave.write("data", 36);
	wave.writeUInt32LE(wave.length - 44, 40);
	await writeFile(join(root, "sound.wav"), wave);
	await writeFile(join(root, "reference.md"), "# Reference");
	const source = [
		"# Media", "[[reference.md|Before]]![[clip.mp4]][[reference.md|After]]",
		"![[sound.wav]]![[still.png|First picture]]", "![[still.png|Second picture]]",
		"| Media |\n| --- |\n| Clip ![[clip.mp4]] |\n| ![[still.png]] |", "![[reference.md]]",
	].join("\n\n");
	await writeFile(file, source);
	await openNote(page);

	const editor = page.getByRole("textbox", { name: "Edit commands.md", exact: true });
	const embeds = editor.locator(".cm-wiki-embed");
	await expect(embeds).toHaveCount(5);
	const video = embeds.locator("video");
	const poster = embeds.locator(".markdown-embed-video > img");
	await expect(video).toHaveAttribute("poster", /^loom-asset:\/\/poster\//);
	await expect.poll(() => poster.evaluate((image: HTMLImageElement) => image.naturalWidth / image.naturalHeight)).toBeCloseTo(4 / 3, 2);
	const videoSize = () => video.evaluate((element) => {
		const { width, height } = element.getBoundingClientRect();
		return { width, height };
	});
	const beforePlayback = await videoSize();
	for (const kind of ["video", "audio"]) {
		const player = embeds.locator(kind);
		await expect(player).toHaveCount(1);
		await expect(player).toHaveAttribute("controls", "");
		await player.evaluate(async (element: HTMLMediaElement) => {
			await element.play();
			element.pause();
		});
		await expect(player).toBeVisible();
	}
	await expect.poll(videoSize).toEqual(beforePlayback);
	await expect.poll(() => video.evaluate((video: HTMLVideoElement) => {
		const bounds = video.getBoundingClientRect();
		return Math.abs(bounds.width / bounds.height - video.videoWidth / video.videoHeight);
	})).toBeLessThan(0.01);
	const audioOffsets = await embeds.locator("audio").evaluate((audio: HTMLAudioElement) => {
		const block = audio.parentElement!;
		const measure = () => {
			const bounds = block.getBoundingClientRect();
			return [...block.children].map((child) => {
				const item = child.getBoundingClientRect();
				return Math.abs(item.left - bounds.left - (bounds.right - item.right));
			});
		};
		const full = measure();
		block.style.maxInlineSize = "180px";
		const narrow = measure();
		block.style.removeProperty("max-inline-size");
		return [...full, ...narrow];
	});
	expect(Math.max(...audioOffsets)).toBeLessThan(1);
	const [before, player, after] = await Promise.all([
		editor.getByText("Before", { exact: true }).boundingBox(),
		embeds.filter({ has: page.locator("video") }).boundingBox(),
		editor.getByText("After", { exact: true }).boundingBox(),
	]);
	expect(before!.y + before!.height).toBeLessThanOrEqual(player!.y);
	expect(player!.y + player!.height).toBeLessThanOrEqual(after!.y);

	await electronApp!.evaluate(({ Menu }) => {
		Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
			this.items.find((item) => item.label === "Edit embed syntax" && item.enabled)?.click();
			options?.callback?.();
		};
	});
	const picture = (alt: string) => editor.getByRole("img", { name: alt, exact: true });
	const pictureLink = picture("First picture").locator("xpath=following-sibling::a");
	await expect(pictureLink).toHaveText("First picture");
	await expect(pictureLink).toBeVisible();
	const media = embeds.locator(".markdown-embed-media");
	await expect(media).toHaveCount(4);
	const [audioBlock, imageBlock] = await Promise.all([
		media.filter({ has: page.locator("audio") }).boundingBox(),
		media.filter({ has: page.getByRole("img", { name: "First picture", exact: true }) }).boundingBox(),
	]);
	expect(audioBlock!.y + audioBlock!.height).toBeLessThanOrEqual(imageBlock!.y);
	await expect.poll(() => media.evaluateAll((blocks) => Math.max(...blocks.map((block) => {
		const preview = block.firstElementChild!.getBoundingClientRect();
		const link = block.lastElementChild!.getBoundingClientRect();
		return Math.abs(preview.left + preview.width / 2 - (link.left + link.width / 2));
	})))).toBeLessThan(1);
	await expect(pictureLink).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await pictureLink.hover();
	await expect(pictureLink).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await picture("First picture").click();
	await expect(picture("First picture")).toBeVisible();
	await picture("Second picture").click({ button: "right" });
	await expect(editor).toContainText("![[still.png|Second picture]]");
	await expect(picture("Second picture")).toHaveCount(0);
	await expect(picture("First picture")).toHaveCount(1);
	await editor.press("Escape");
	await expect(picture("Second picture")).toBeVisible();
	await picture("Second picture").press("Shift+F10");
	await expect(editor).toContainText("![[still.png|Second picture]]");
	await editor.press("ControlOrMeta+End");
	await expect(picture("Second picture")).toBeVisible();

	const cell = editor.locator(".cm-live-table td").first();
	const cellEmbed = cell.locator(".markdown-embed-file");
	await expect(cellEmbed).toContainText("clip.mp4");
	await cellEmbed.click({ button: "right" });
	await expect(cell).toHaveText("Clip ![[clip.mp4]]");
	await expect(cell).toBeFocused();
	expect(await cell.evaluate((element) => element.ownerDocument.getSelection()?.anchorOffset)).toBe("Clip ![[".length);
	await cell.press("Escape");
	await expect(cellEmbed).toBeVisible();
	const tablePicture = picture("still.png");
	await tablePicture.click();
	await expect(tablePicture).toBeVisible();
	await tablePicture.click({ button: "right" });
	const imageCell = editor.locator(".cm-live-table td").last();
	await expect(imageCell).toHaveText("![[still.png]]");
	await imageCell.press("Escape");
	await expect(tablePicture).toBeVisible();
	expect(await readFile(file, "utf8")).toBe(source);

	await pictureLink.click();
	const originalImage = page.locator(".image-preview").getByRole("img", { name: "still.png" });
	await expect(originalImage).toBeVisible();
	await openNote(page);
	await editor.locator(".markdown-embed-file").filter({ hasText: "reference.md" }).click();
	const reference = page.getByRole("textbox", { name: "Edit reference.md", exact: true });
	await expect(reference).toBeVisible();

	await openNote(page);
	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	await electronApp!.evaluate(({ Menu }) => {
		Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
			if (!this.items.find((item) => item.label === "Edit embed syntax")?.enabled) {
				this.items.find((item) => item.label === "Open original file")?.click();
			}
			options?.callback?.();
		};
	});
	await picture("First picture").click();
	await expect(picture("First picture")).toBeVisible();
	await picture("First picture").click({ button: "right" });
	await expect(originalImage).toBeVisible();
});

test("the Markdown editor and its video shrink while dragging the right sidebar divider", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(page);
	await copyFile(new URL("../../core/tests/fixtures/media/clip.mp4", import.meta.url), join(root, "clip.mp4"));
	await writeFile(join(root, "commands.md"), "# Video\n\n![[clip.mp4]]\n\nText after the video.\n");
	await openNote(page);
	const video = page.locator(".markdown-embed-video video");
	await expect(video).toBeVisible();
	const geometry = () => video.evaluate((element) => {
		const scroller = element.closest(".cm-scroller")!;
		const { width, right } = element.getBoundingClientRect();
		return { width, overflow: right - scroller.getBoundingClientRect().right };
	});
	const initial = await geometry();
	const divider = (await page.locator(".side-resize").boundingBox())!;
	const x = divider.x + divider.width / 2;
	const y = divider.y + divider.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	try {
		await page.mouse.move(x - 140, y, { steps: 6 });
		await expect.poll(async () => (await geometry()).width).toBeLessThan(initial.width - 100);
		await expect.poll(async () => (await geometry()).overflow).toBeLessThanOrEqual(0);
		await page.mouse.move(x, y, { steps: 6 });
		await expect.poll(async () => (await geometry()).width).toBeGreaterThan(initial.width - 12);
	} finally {
		await page.mouse.up();
	}
});

test("backspacing an existing wiki target reopens file completion", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = await libraryPath(loomPage);
	const file = join(root, "commands.md");
	await writeFile(file, "[[zzz]]\n");
	await writeFile(join(root, "reference.md"), "# Reference\n");
	await openNote(loomPage);

	const box = loomPage.getByRole("textbox", { name: "Edit commands.md" });
	const menu = loomPage.locator(".cm-markdown-insert").getByRole("listbox");
	await box.press("ControlOrMeta+Home");
	await box.press("End");
	await box.press("ArrowLeft");
	await box.press("ArrowLeft");
	for (const _ of "zzz") await box.press("Shift+ArrowLeft");
	await expect(menu).toBeHidden();
	await box.press("Backspace");
	const reference = menu.getByRole("option", { name: "reference.md", exact: true });
	await expect(reference).toBeVisible();
	await reference.click();
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("[[reference.md]]\n");
});

test("deleting a slash query reopens command completion", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	await writeFile(join(await libraryPath(loomPage), "commands.md"), "/tablezz\n\nParagraph\n");
	await openNote(loomPage);

	const box = loomPage.getByRole("textbox", { name: "Edit commands.md" });
	const menu = loomPage.locator(".cm-markdown-insert").getByRole("listbox");
	await box.press("ControlOrMeta+Home");
	await box.press("End");
	await expect(menu).toBeHidden();
	await box.press("Backspace");
	await box.press("Backspace");
	await expect(menu.getByRole("option", { name: "Table", exact: true })).toBeVisible();

	for (const _ of "table") await box.press("Shift+ArrowLeft");
	await expect(menu).toBeHidden();
	await box.press("Delete");
	await expect(menu.getByRole("option", { name: "Heading 1", exact: true })).toBeVisible();

	await box.press("ControlOrMeta+End");
	await box.press("ArrowUp");
	await box.press("End");
	await box.press("Backspace");
	await expect(box.locator(".cm-line").filter({ hasText: /^Paragrap$/ })).toBeVisible();
	await expect(menu).toBeHidden();
});
