import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ElectronApplication } from "playwright";
import { expect, test } from "./loom.ts";

function capturePixels(app: ElectronApplication, clip: { x: number; y: number; width: number; height: number }): Promise<string> {
	return app.evaluate(async ({ BrowserWindow }, bounds) =>
		(await BrowserWindow.getAllWindows()[0]!.capturePage(bounds)).toBitmap().toString("hex"), clip);
}

test("Markdown source edits save by themselves, follow outside changes and ask before overwriting", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(60000);
	const file = join(root, "笔记.md");
	await writeFile(file, "# 标题\n\n原文\n");
	await electronApp!.evaluate(({ dialog }, path) => {
		const original = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = original;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);

	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "笔记.md" }).first().click();
	// CodeMirror keeps one `.cm-line` per line; read the document back by joining them.
	const box = loomPage.getByRole("textbox", { name: "Edit 笔记.md" });
	const editorText = () => box.evaluate((node) => [...node.querySelectorAll(".cm-line")].map((line) => line.textContent ?? "").join("\n"));
	await expect.poll(editorText).toBe("# 标题\n\n原文\n");
	const status = loomPage.locator(".markdown-editor-status");
	await expect(status).toHaveCount(0);

	// Opening and leaving without typing writes nothing.
	expect(await readFile(file, "utf8")).toBe("# 标题\n\n原文\n");

	// Typing saves after a pause, and the untouched text stays as it was.
	await box.click();
	await box.press("ControlOrMeta+End");
	await box.pressSequentially("新增一行\n");
	await expect(status).toHaveCount(0);
	await expect.poll(() => readFile(file, "utf8"), { timeout: 10_000 }).toBe("# 标题\n\n原文\n新增一行\n");
	await expect(status).toHaveCount(0);

	// Reading shows the same text in the same editor.
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect(box).toContainText("新增一行");
	await loomPage.getByRole("button", { name: "Edit mode", exact: true }).click();

	// A change from outside with nothing unsaved is taken in.
	await writeFile(file, "# 标题\n\n外部修改\n");
	await expect.poll(editorText, { timeout: 15_000 }).toBe("# 标题\n\n外部修改\n");

	// A change from outside while there is unsaved text is not applied, and saving asks.
	await box.click();
	await box.press("ControlOrMeta+End");
	await box.pressSequentially("我的修改");
	await writeFile(file, "# 标题\n\n第二次外部修改\n");
	await expect(status.getByRole("button", { name: "Overwrite" })).toBeVisible({ timeout: 15_000 });
	await expect.poll(editorText).toBe("# 标题\n\n外部修改\n我的修改");
	expect(await readFile(file, "utf8")).toBe("# 标题\n\n第二次外部修改\n");

	await status.getByRole("button", { name: "Reload" }).click();
	await expect.poll(editorText).toBe("# 标题\n\n第二次外部修改\n");
	await expect(status).toHaveCount(0);

	// Overwrite writes the editor's text.
	await box.click();
	await box.press("ControlOrMeta+End");
	await box.pressSequentially("甲");
	await writeFile(file, "# 标题\n\n第三次外部修改\n");
	await expect(status.getByRole("button", { name: "Overwrite" })).toBeVisible({ timeout: 15_000 });
	await status.getByRole("button", { name: "Overwrite" }).click();
	await expect.poll(() => readFile(file, "utf8")).toBe("# 标题\n\n第二次外部修改\n甲");
	await expect(status).toHaveCount(0);
});

test("the Markdown editor undoes, finds, keeps composition intact and saves with the shortcut", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(60000);
	const file = join(root, "a.md");
	await writeFile(file, "alpha beta\nbeta gamma\n");
	await electronApp!.evaluate(({ dialog }, path) => {
		const original = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = original;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "a.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit a.md" });
	const editorText = () => box.evaluate((node) => [...node.querySelectorAll(".cm-line")].map((line) => line.textContent ?? "").join("\n"));
	await expect.poll(editorText).toBe("alpha beta\nbeta gamma\n");

	// Undo reverts typing, and saving again after it leaves the file as it was.
	await box.click();
	await box.press("ControlOrMeta+Home");
	await box.pressSequentially("X");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("Xalpha beta\nbeta gamma\n");
	await box.press("ControlOrMeta+z");
	await expect.poll(editorText).toBe("alpha beta\nbeta gamma\n");
	await box.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toBe("alpha beta\nbeta gamma\n");

	// Find is the editor's own panel and counts every match.
	await box.press("ControlOrMeta+f");
	const find = loomPage.locator(".cm-search");
	await expect(find).toBeVisible();
	await find.locator("input[name=search]").pressSequentially("beta");
	await expect(loomPage.locator(".cm-searchMatch")).toHaveCount(2);
	await loomPage.keyboard.press("Escape");
	await expect(find).toHaveCount(0);

	// Text typed through an input method is not saved half-composed, and arrives whole.
	await box.click();
	await box.press("ControlOrMeta+End");
	const client = await loomPage.context().newCDPSession(loomPage);
	await client.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
	await client.send("Input.imeSetComposition", { text: "你", selectionStart: 1, selectionEnd: 1 });
	await client.send("Input.insertText", { text: "你" });
	await expect.poll(editorText).toBe("alpha beta\nbeta gamma\n你");
	await expect.poll(() => readFile(file, "utf8"), { timeout: 10_000 }).toBe("alpha beta\nbeta gamma\n你");
});

test("live rendering hides Markdown symbols away from the cursor and never changes the file", async ({ loomPage, electronApp, unopenedLibraryRoot: root }, testInfo) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(60000);
	const file = join(root, "live.md");
	const original = "# 大标题\n\n正文有 **粗体**、*斜体*、`代码` 和 [链接](https://example.com)。\n\n## 二级\n\n末行\n";
	await writeFile(file, original);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "live.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit live.md" });
	await expect(box).toBeVisible();

	// A file just opened has its caret at the start but nobody in the editor: the first line shows as a heading.
	await expect(box.locator(".cm-live-h1")).toHaveCount(1);
	await expect(box.locator(".cm-line").first().locator(".cm-live-hidden")).toHaveText("# ");

	// The cursor goes to the last line, away from everything else. What is visible is the rendered text.
	await box.click();
	await box.press("ControlOrMeta+End");
	const shown = () => box.evaluate((node) => [...node.querySelectorAll(".cm-line")].map((line) => {
		const copy = line.cloneNode(true) as HTMLElement;
		copy.querySelectorAll(".cm-live-hidden").forEach((hiddenNode) => hiddenNode.remove());
		return copy.textContent ?? "";
	}).join("\n"));
	await expect.poll(shown).toBe("大标题\n\n正文有 粗体、斜体、代码 和 链接。\n\n二级\n\n末行\n");
	await expect(box.locator(".cm-live-strong")).toHaveText("粗体");
	await expect(box.locator(".cm-live-h1")).toHaveCSS("font-size", /^2[0-9.]+px$/);
	await testInfo.attach("away", { body: await loomPage.screenshot(), contentType: "image/png" });

	// Moving into the bold text brings its symbols back.
	await box.locator(".cm-live-strong").click();
	await expect.poll(shown).toContain("**粗体**");
	await expect.poll(shown).toContain("大标题");
	await testInfo.attach("inside", { body: await loomPage.screenshot(), contentType: "image/png" });

	// Looking, moving and clicking changed nothing on disk.
	await new Promise((resolve) => setTimeout(resolve, 1500));
	expect(await readFile(file, "utf8")).toBe(original);
});

test("internal links open with a click in Markdown edit mode and Alt-click edits them", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(60000);
	const source = join(root, "脚本.md");
	const text = [
		"见 [[产品/说明]]、[[产品/说明#结尾|  别名  ]] 和 [[待调研]]。",
		"",
		"还有 [普通链接](产品/说明.md#结尾)。",
		"",
		"![[图/封面.png]]",
		"",
		"![](图/封面.png) ![[没有.png]]",
		"",
		"末行",
		"",
	].join("\n");
	await mkdir(join(root, "产品"));
	await mkdir(join(root, "图"));
	await copyFile(new URL("../../core/tests/fixtures/media/still.png", import.meta.url), join(root, "图", "封面.png"));
	await writeFile(source, text);
	await writeFile(join(root, "产品", "说明.md"), ["# 说明正文", "", ...Array.from({ length: 80 }, (_, index) => `填充 ${index}\n`), "## 结尾"].join("\n"));
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	const tree = loomPage.locator(".library-sidebar, aside").first();
	const sourceRow = tree.locator(".asset-row").filter({ hasText: "脚本.md" }).first();
	await sourceRow.click();
	const box = loomPage.getByRole("textbox", { name: "Edit 脚本.md" });
	await box.press("ControlOrMeta+End");

	await expect(box.locator(".cm-live-wiki")).toHaveCount(3);
	await expect(box.locator(".cm-live-wiki.cm-live-broken")).toHaveText("待调研");
	// Both ways of writing a picture show it, and the missing one is flagged instead.
	await expect(box.locator("img.cm-live-image")).toHaveCount(2);
	await expect.poll(() => box.locator("img.cm-live-image").first().evaluate((image: HTMLImageElement) => image.naturalWidth > 0)).toBe(true);
	await expect(box.locator(".cm-live-broken")).toHaveCount(2);
	await expect.poll(() => box.locator("img.cm-live-image").first().evaluate((image) => image.getBoundingClientRect().height)).toBeLessThanOrEqual(360);

	await box.locator(".cm-live-wiki").first().click({ modifiers: ["Alt"] });
	await expect(box).toContainText("[[产品/说明]]");
	await expect(box).toBeVisible();
	await box.press("ControlOrMeta+End");

	const wiki = box.locator(".cm-live-wiki", { hasText: "别名" });
	await expect(wiki).toHaveCSS("cursor", "pointer");
	await expect(wiki).toHaveCSS("border-bottom-width", "1px");
	await expect(wiki).toHaveCSS("text-decoration-line", "none");
	await expect(wiki).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect(wiki).toHaveText("别名");
	const embedLinks = box.locator(".markdown-embed-file");
	await expect(embedLinks).toHaveCount(2);
	const embedLink = embedLinks.first();
	await expect(embedLink).toBeVisible();
	await expect(embedLink).toHaveCSS("border-bottom-width", "1px");
	const label = (link: import("@playwright/test").Locator) => link.evaluate((node) => {
		const text = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()!;
		return { text: text.textContent, color: getComputedStyle(text.parentElement!).color };
	});
	const wikiLabel = await label(wiki);
	expect(wikiLabel.text).toBe("别名");
	expect(wikiLabel.color).toBe((await label(embedLink)).color);
	await wiki.scrollIntoViewIfNeeded();
	const bounds = (await wiki.boundingBox())!;
	const y = bounds.y + bounds.height / 2;
	await loomPage.mouse.move(bounds.x + 2, y);
	await loomPage.mouse.down();
	await loomPage.mouse.move(bounds.x + bounds.width - 2, y, { steps: 5 });
	await loomPage.mouse.up();
	await expect(box).toBeVisible();
	await expect.poll(() => loomPage.evaluate(() => getSelection()?.toString())).toContain("别名");

	for (const link of [wiki, box.locator(".cm-live-link", { hasText: "普通链接" })]) {
		await box.press("ControlOrMeta+End");
		await link.click();
		await expect(loomPage.locator(".cm-content").getByRole("heading", { name: "结尾" })).toBeInViewport({ timeout: 10_000 });
		await sourceRow.click();
	}

	// Looking and clicking left the file as it was.
	expect(await readFile(source, "utf8")).toBe(text);
});

test("lists, task boxes, quotes and rules render live and a task box click edits the text", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(60000);
	const file = join(root, "块.md");
	const original = "- 苹果\n  - 红的\n- [ ] 买菜\n- [x] 做饭\n\n1. 第一\n2. 第二\n\n> 引用一\n> > 嵌套\n\n---\n\n末行\n";
	await writeFile(file, original);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "块.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 块.md" });
	await box.click();
	await box.press("ControlOrMeta+End");

	await expect(box.locator(".cm-live-bullet")).toHaveCount(2);
	await expect(box.locator(".cm-live-checkbox")).toHaveCount(2);
	await expect(box.locator(".cm-live-checkbox-checked")).toHaveCount(1);
	await expect(box.locator(".cm-live-rule")).toHaveCount(1);
	await expect(box.locator(".cm-live-quote")).toHaveCount(2);
	await expect(box).toContainText("1. 第一");

	// Ticking a box rewrites one character and saves like any other edit.
	await box.locator(".cm-live-checkbox").first().click();
	await expect(box.locator(".cm-live-checkbox-checked")).toHaveCount(2);
	await expect.poll(() => readFile(file, "utf8")).toBe(original.replace("- [ ] 买菜", "- [x] 买菜"));
	await box.locator(".cm-live-checkbox").nth(1).click();
	await expect.poll(() => readFile(file, "utf8")).toBe(original.replace("- [ ] 买菜", "- [x] 买菜").replace("- [x] 做饭", "- [ ] 做饭"));
});

test("code blocks, formulas and diagrams render live and give the source back under the cursor", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(90000);
	const file = join(root, "富.md");
	const original = [
		"# 富内容", "", "能量 $E=mc^2$ 守恒。", "", "$$", "a^2 + b^2 = c^2", "$$", "", "```ts", "const answer = 42;", "```", "",
		"```mermaid", "graph TD; A-->B", "```", "",
		"```mermaid", "flowchart LR", "  A[输入 Markdown] --> B{是不是围栏} --> C[画成代码块或图表] --> D[按普通段落排版]", "```", "", "末行", "",
	].join("\n");
	await writeFile(file, original);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "富.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 富.md" });
	await box.click();
	await box.press("ControlOrMeta+End");

	await expect(box.locator(".cm-live-math:not(.cm-live-math-block) .katex")).toHaveCount(1);
	await expect(box.locator(".cm-live-math-block .katex-display")).toHaveCount(1);
	await expect(box.locator(".cm-live-codeblock")).toHaveCount(3);
	await expect(box.locator(".cm-live-mermaid svg")).toHaveCount(2, { timeout: 20_000 });
	// A wide diagram scales to the page, as it does in the preview: not collapsed to a fraction of it.
	await expect.poll(async () => {
		const widths = await box.locator(".cm-live-mermaid svg").evaluateAll((all) => all.map((svg) => svg.getBoundingClientRect().width));
		const page = (await box.locator(".cm-live-mermaid").last().boundingBox())!.width;
		return widths[1] / page;
	}).toBeGreaterThan(0.9);
	// Once the diagram is drawn, the cursor at the end of the file sits on the last line, not where the
	// placeholder used to end.
	await expect.poll(async () => {
		const cursor = await loomPage.locator(".cm-cursor").first().boundingBox();
		const line = await box.locator(".cm-line").last().boundingBox();
		return cursor && line ? Math.abs(cursor.y + cursor.height / 2 - (line.y + line.height / 2)) : 999;
	}).toBeLessThan(10);

	// A click on the diagram brings its text back, and a click on a formula does the same.
	await box.locator(".cm-live-mermaid").first().click();
	await expect(box.locator(".cm-live-mermaid")).toHaveCount(1);
	await expect(box).toContainText("graph TD; A-->B");
	await box.press("ControlOrMeta+End");
	await expect(box.locator(".cm-live-mermaid svg")).toHaveCount(2, { timeout: 20_000 });
	await box.locator(".cm-live-math-block").click();
	await expect(box).toContainText("a^2 + b^2 = c^2");

	expect(await readFile(file, "utf8")).toBe(original);
});

test("a rendered Markdown code block copies its body without moving the selection", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const library = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(library).toBeTruthy();
	const file = join((await library())!, "copy-code.md");
	const code = "  let value = 1;  \n\n\tconsole.log(value);";
	const original = `# Examples\n\n\`\`\`ts\n${code}\n\`\`\`\n\n> ~~~\n>   quoted();\n>\n> next();\n> ~~~\n\n    indented();\n`;
	await writeFile(file, original);
	await loomPage.locator(".library-sidebar .asset-row").filter({ hasText: "copy-code.md" }).click();
	const box = loomPage.getByRole("textbox", { name: "Edit copy-code.md" });
	const copy = box.getByRole("button", { name: "Copy code", exact: true });
	await expect(copy).toHaveCount(3);
	const opening = box.locator(".cm-live-codeblock-first").first();
	const languageCaption = () => opening.evaluate((line) => getComputedStyle(line, "::after").content);
	await expect(opening).toHaveAttribute("data-code-language", "ts");
	await expect.poll(languageCaption).toBe('"ts"');
	const [lineBox, buttonBox] = await Promise.all([opening.boundingBox(), copy.first().boundingBox()]);
	expect(lineBox).not.toBeNull();
	expect(buttonBox).not.toBeNull();
	expect(buttonBox!.y - lineBox!.y).toBeLessThan(8);
	expect(lineBox!.x + lineBox!.width - buttonBox!.x - buttonBox!.width).toBeLessThan(10);

	const body = box.locator(".cm-live-codeblock").filter({ hasText: "let value" });
	await body.click({ position: { x: 36, y: 8 } });
	await expect(opening).toContainText("```ts");
	await expect.poll(languageCaption).toBe("none");
	await loomPage.keyboard.press("Shift+ArrowRight");
	const selection = () => box.evaluate(() => document.getSelection()?.toString());
	const selected = await selection();
	expect(selected).toHaveLength(1);
	const clipboard = () => electronApp!.evaluate(({ clipboard }) => clipboard.readText());
	await electronApp!.evaluate(({ clipboard }) => clipboard.clear());
	await copy.first().click();
	await expect.poll(clipboard).toBe(code);
	await expect(box.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
	await expect(box).toBeFocused();
	expect(await selection()).toBe(selected);

	await copy.nth(1).click();
	await expect.poll(clipboard).toBe("  quoted();\n\nnext();");
	await copy.nth(2).click();
	await expect.poll(clipboard).toBe("indented();");
	expect(await readFile(file, "utf8")).toBe(original);

	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect.poll(languageCaption).toBe('"ts"');
	await copy.first().focus();
	await loomPage.keyboard.press("Enter");
	await expect.poll(clipboard).toBe(code);
	await loomPage.getByRole("button", { name: "Edit mode", exact: true }).click();
	await loomPage.getByRole("button", { name: "Source mode", exact: true }).click();
	await expect(copy).toHaveCount(0);
});

test("dragging across block and inline code keeps the selection visible", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const library = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(library).toBeTruthy();
	const file = join((await library())!, "code.md");
	const original = "```js\nconst    alpha = 1;\nconst    beta = 2;\n```\n\nBefore `alpha    beta` after\n";
	await writeFile(file, original);
	await loomPage.locator(".library-sidebar .asset-row").filter({ hasText: "code.md" }).click();
	const editor = loomPage.locator(".markdown-editor-input");
	const firstLine = editor.locator(".cm-live-codeblock").filter({ hasText: "alpha" });
	const lastLine = editor.locator(".cm-live-codeblock").filter({ hasText: "beta" });
	await firstLine.click({ position: { x: 16, y: 8 } });
	const first = (await firstLine.boundingBox())!;
	const last = (await lastLine.boundingBox())!;
	// Sample the spaces after `const`, away from both the text and the caret.
	const clip = { x: Math.floor(first.x + 68), y: Math.floor(first.y + first.height / 2), width: 2, height: 2 };
	const sampledPixels = (clip: { x: number; y: number; width: number; height: number }) => capturePixels(electronApp!, clip);
	const unselected = await sampledPixels(clip);
	await loomPage.mouse.move(first.x + 16, first.y + first.height / 2);
	await loomPage.mouse.down();
	await loomPage.mouse.move(last.x + 116, last.y + last.height / 2, { steps: 10 });
	await expect(editor.locator(".cm-selectionBackground").first()).toBeVisible();
	await expect.poll(() => sampledPixels(clip)).not.toBe(unselected);
	await loomPage.mouse.up();
	await expect.poll(() => loomPage.evaluate(() => getSelection()?.toString())).toContain("alpha = 1;\nconst    beta");
	await expect.poll(() => sampledPixels(clip)).not.toBe(unselected);

	const inline = editor.locator(".cm-live-code");
	const pointInCode = (offset: number) => inline.evaluate((element, offset) => {
		const range = document.createRange();
		range.setStart(element.firstChild!, offset);
		range.collapse(true);
		const { x, y, height } = range.getBoundingClientRect();
		return { x, y: y + height / 2 };
	}, offset);
	const inlinePixels = async () => {
		const { x, y } = await pointInCode(7);
		return sampledPixels({ x: Math.floor(x), y: Math.floor(y), width: 2, height: 2 });
	};
	const inlineUnselected = await inlinePixels();
	const start = await pointInCode(1);
	const end = await pointInCode(12);
	await loomPage.mouse.move(start.x, start.y);
	await loomPage.mouse.down();
	await loomPage.mouse.move(end.x, end.y, { steps: 10 });
	await expect.poll(inlinePixels).not.toBe(inlineUnselected);
	await loomPage.mouse.up();
	await expect.poll(() => loomPage.evaluate(() => getSelection()?.toString())).toBe("lpha    bet");
	await expect.poll(inlinePixels).not.toBe(inlineUnselected);
	expect(await readFile(file, "utf8")).toBe(original);
});

test("the selection height stays steady when dragging from inline code into prose", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(60_000);
	const library = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(library).toBeTruthy();
	await writeFile(join((await library())!, "selection-height.md"), "Before\n\n`XXXX`XXXXX\n");
	await loomPage.locator(".library-sidebar .asset-row").filter({ hasText: "selection-height.md" }).click();
	const editor = loomPage.locator(".markdown-editor-input");
	const line = editor.locator(".cm-line").filter({ hasText: "XXXXX" });
	const selectionBounds = () => editor.locator(".cm-selectionBackground, .cm-markdown-inline-selection-fill").evaluateAll((elements) => {
		const rects = elements.filter((element) => getComputedStyle(element).visibility !== "hidden").map((element) => element.getBoundingClientRect());
		return { top: Math.min(...rects.map((rect) => rect.top)), bottom: Math.max(...rects.map((rect) => rect.bottom)) };
	});
	const selected = () => loomPage.evaluate(() => getSelection()?.toString());
	for (const mode of ["edit", "read"]) {
		if (mode === "read") await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
		await editor.locator(".cm-line").filter({ hasText: "Before" }).click();
		const { start, inside, outside, top, bottom } = await line.evaluate((element) => {
			const code = element.querySelector(".cm-live-code")!.firstChild!;
			const prose = [...element.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent === "XXXXX")!;
			const range = document.createRange();
			const character = (node: Node, offset: number) => {
				range.setStart(node, offset);
				range.setEnd(node, offset + 1);
				return range.getBoundingClientRect();
			};
			const first = character(code, 0), last = character(code, 2), next = character(prose, 1);
			return {
				start: { x: first.left + 1, y: first.top + first.height / 2 },
				inside: { x: last.right - 1, y: last.top + last.height / 2 },
				outside: { x: next.right - 1, y: next.top + next.height / 2 },
				top: next.top,
				bottom: next.bottom,
			};
		});
		const highlightEdge = { x: Math.floor(start.x + 2), y: Math.ceil(top + 1), width: 1, height: 1 };
		const unselected = await capturePixels(electronApp!, highlightEdge);
		await loomPage.mouse.move(start.x, start.y);
		await loomPage.mouse.down();
		await loomPage.mouse.move(inside.x, inside.y, { steps: 3 });
		await expect.poll(selected).toBe("XXX");
		await expect.poll(selectionBounds).toEqual({ top, bottom });
		await expect.poll(() => capturePixels(electronApp!, highlightEdge)).not.toBe(unselected);
		const insidePixels = await capturePixels(electronApp!, highlightEdge);
		await loomPage.mouse.move(outside.x, outside.y, { steps: 3 });
		await expect.poll(selected).toBe("XXXX`XX");
		await expect.poll(selectionBounds).toEqual({ top, bottom });
		await expect.poll(() => capturePixels(electronApp!, highlightEdge)).toBe(insidePixels);
		await loomPage.mouse.up();
	}
});

test("a wrapped Markdown selection keeps flat row edges during and after dragging", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(60_000);
	const library = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(library).toBeTruthy();
	const paragraph = "`ConversationImpl.submit` 只是转发；`Submissions.submit` 包一层 `pi.durable.submit` span 后，把整个 `admitSubmission()` 放进**一个 commit**：";
	await writeFile(join((await library())!, "wrapped-selection.md"), paragraph + "\n\nNext paragraph.\n");
	await electronApp!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1480, 880));
	await loomPage.reload();
	await loomPage.locator(".library-sidebar .asset-row").filter({ hasText: "wrapped-selection.md" }).click();
	const line = loomPage.locator(".cm-content > .cm-line").filter({ hasText: "ConversationImpl.submit" });
	await line.evaluate((element) => { element.parentElement!.style.maxWidth = "480px"; });
	const paint = () => line.evaluate((element) => {
		const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		const highlights = [...element.closest(".cm-editor")!.querySelectorAll(".cm-selectionBackground, .cm-markdown-inline-selection-fill")]
			.filter((marker) => getComputedStyle(marker).visibility !== "hidden")
			.map((marker) => marker.getBoundingClientRect())
			.filter((rect) => rect.width > 0 && rect.height > 0);
		type Glyph = { x: number; y: number; left: number; right: number; text: string };
		const rows: Glyph[][] = [];
		for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
			for (let i = 0; i < node.length; i++) {
				range.setStart(node, i);
				range.setEnd(node, i + 1);
				const { left, right, top, bottom, width } = range.getBoundingClientRect();
				if (width <= 1) continue;
				const glyph = { left, right, x: (left + right) / 2, y: (top + bottom) / 2, text: node.data[i]! };
				const row = rows.find(([first]) => Math.abs(first!.y - glyph.y) < 10);
				if (row) row.push(glyph);
				else rows.push([glyph]);
			}
		}
		const unpainted = rows.flat().filter(({ x, y }) => !highlights.some(({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom));
		const bands = rows.map(([first]) => {
			const matching = highlights.filter(({ top, bottom }) => top <= first!.y && bottom >= first!.y);
			if (matching.length !== 1) return null;
			return { top: matching[0]!.top, bottom: matching[0]!.bottom };
		});
		const shape = highlights.map(({ left, right, top, bottom }) => ({ left, right, top, bottom }));
		return { rows, bands, shape, unpainted: unpainted.map((glyph) => glyph.text).join("") };
	});
	const { rows } = await paint();
	expect(rows.length).toBeGreaterThanOrEqual(2);
	const first = rows[0]![0]!;
	const last = rows.at(-1)!.at(-1)!;
	const rowEnd = (row: number) => rows[row]!.at(-2)!;
	const moveTo = ({ right, y }: { right: number; y: number }) => loomPage.mouse.move(right - 1, y, { steps: 3 });
	await loomPage.mouse.move(first.left + 1, first.y);
	await loomPage.mouse.down();
	await moveTo(rowEnd(0));
	await expect.poll(async () => (await paint()).bands[0]).not.toBeNull();
	const firstBand = (await paint()).bands[0];
	await moveTo(rows[1]![3]!);
	await expect.poll(async () => (await paint()).bands[1]).not.toBeNull();
	const secondBand = (await paint()).bands[1];
	await moveTo(rowEnd(1));
	await expect.poll(async () => (await paint()).bands.slice(0, 2)).toEqual([firstBand, secondBand]);
	await moveTo(last);
	await expect.poll(async () => (await paint()).unpainted).toBe("");
	await expect.poll(async () => (await paint()).bands.slice(0, 2)).toEqual([firstBand, secondBand]);
	const throughText = (await paint()).shape;
	const blank = await line.evaluate((element) => {
		const { top, bottom } = element.nextElementSibling!.getBoundingClientRect();
		return { top, bottom };
	});
	await loomPage.mouse.move(last.right - 1, (blank.top + blank.bottom) / 2, { steps: 3 });
	await expect.poll(() => loomPage.evaluate(() => getSelection()?.toString().endsWith("\n"))).toBe(true);
	await expect.poll(async () => (await paint()).shape).toEqual(throughText);
	const next = (await loomPage.locator(".cm-line").filter({ hasText: "Next paragraph." }).boundingBox())!;
	await loomPage.mouse.move(next.x + 45, next.y + next.height / 2, { steps: 3 });
	await expect.poll(() => loomPage.evaluate(() => getSelection()?.toString())).toContain("\n\nNext");
	await expect.poll(async () => (await paint()).bands.slice(0, 2)).toEqual([firstBand, secondBand]);
	await expect.poll(async () => (await paint()).shape.some(({ top, bottom }) => top <= blank.top && bottom >= blank.bottom)).toBe(true);
	await moveTo(last);
	await loomPage.mouse.up();
	await expect.poll(() => loomPage.evaluate(() => getSelection()?.toString())).toBe(paragraph);
	await expect.poll(async () => (await paint()).unpainted).toBe("");
});

test("a selected line with inline code meets the highlights on both sides", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath!;
	const filename = "selection-gap.md";
	const text = "Start here.\n\nThis line includes `inline code`.\n\nEnd here.";
	await writeFile(join(root, filename), text);
	await loomPage.locator(".library-sidebar .asset-row").filter({ hasText: filename }).click();
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	const content = loomPage.locator(".markdown-editor-input .cm-content");
	const middle = content.locator(".cm-line").filter({ hasText: "This line includes" });
	await expect(middle.locator(".cm-live-code")).toBeVisible();
	const start = (await content.getByText("Start here.", { exact: true }).boundingBox())!;
	const end = (await content.getByText("End here.", { exact: true }).boundingBox())!;
	await loomPage.mouse.move(start.x + 1, start.y + start.height / 2);
	await loomPage.mouse.down();
	await loomPage.mouse.move(end.x + 120, end.y + end.height / 2, { steps: 5 });
	await loomPage.mouse.up();
	await expect.poll(() => loomPage.evaluate(() => getSelection()?.toString())).toBe(text);
	await expect.poll(() => middle.evaluate((line) => {
		const { top, bottom } = line.getBoundingClientRect();
		const center = (top + bottom) / 2;
		return [...line.closest(".cm-editor")!.querySelectorAll(".cm-markdown-inline-selection-fill")]
			.map((fill) => fill.getBoundingClientRect())
			.filter((rect) => rect.top < center && rect.bottom > center)
			.map((rect) => [Math.round(rect.top - top), Math.round(bottom - rect.bottom)]);
	})).toEqual([[0, 0]]);
});

test("a selected blank line uses the full paragraph width below a padded code block", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(60_000);
	const library = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(library).toBeTruthy();
	const first = '**写入**：`pi.system` entry（可能 0 条）+ `checkpoint = {phase:"request", attempt, model, thinkingLevel, streamOptions, cutoff}`。';
	const second = "`cutoff` 是本次 commit 的最后一条 entry  重试和恢复时都用它，保证看到的历史与首次请求一致。";
	const paragraph = `${first}\n\n${second}`;
	await writeFile(join((await library())!, "blank-width.md"), "```ts\nconst header = 1;\n```\n\n" + paragraph + "\n");
	await electronApp!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1480, 880));
	await loomPage.reload();
	await loomPage.locator(".library-sidebar .asset-row").filter({ hasText: "blank-width.md" }).click();
	const content = loomPage.locator(".cm-content");
	await content.evaluate((element) => { (element as HTMLElement).style.maxWidth = "520px"; });
	await expect(content.locator(".cm-line").first()).toHaveClass(/cm-live-codeblock/);
	const above = content.locator(".cm-line").filter({ hasText: "streamOptions" });
	const below = content.locator(".cm-line").filter({ hasText: "首次请求一致" });
	const start = (await above.locator(".cm-live-strong").boundingBox())!;
	const end = await below.evaluate((element) => {
		const text = element.lastChild as Text;
		const range = document.createRange();
		range.setStart(text, text.length - 1);
		range.setEnd(text, text.length);
		const { right, top, height } = range.getBoundingClientRect();
		return { x: right - 1, y: top + height / 2 };
	});
	const blankEdges = () => above.evaluate((element) => {
		const { left, right, top, bottom } = element.nextElementSibling!.getBoundingClientRect();
		const center = (top + bottom) / 2;
		return [...element.closest(".cm-editor")!.querySelectorAll(".cm-markdown-inline-selection-fill")]
			.map((marker) => marker.getBoundingClientRect())
			.filter((rect) => rect.top < center && rect.bottom > center)
			.map((rect) => ({ left: rect.left - left, right: right - rect.right }));
	});
	await loomPage.mouse.move(start.x + 1, start.y + start.height / 2);
	await loomPage.mouse.down();
	await loomPage.mouse.move(end.x, end.y, { steps: 4 });
	await expect.poll(blankEdges).toEqual([{ left: 0, right: 0 }]);
	await loomPage.mouse.up();
	await expect.poll(() => loomPage.evaluate(() => getSelection()?.toString())).toBe(paragraph);
	await expect.poll(blankEdges).toEqual([{ left: 0, right: 0 }]);
});

test("scrolling past a code block keeps the same Markdown selection edges", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath!;
	const filename = "scroll-selection.md";
	const selected = "Start here with `inline code`.\nThe selected middle line.\nEnd here.";
	await writeFile(join(root, filename), [
		"```ts\nconst example = 1;\n```\n",
		...Array.from({ length: 30 }, (_, i) => `Line before selection ${i + 1}.`),
		selected,
		...Array.from({ length: 80 }, (_, i) => `Line after selection ${i + 1}.`),
	].join("\n"));
	await loomPage.locator(".library-sidebar .asset-row").filter({ hasText: filename }).click();
	const content = loomPage.locator(".markdown-editor-input .cm-content");
	const scroller = loomPage.locator(".markdown-editor-input .cm-scroller");
	const first = content.locator(".cm-line").first();
	const start = content.locator(".cm-line").filter({ hasText: "Start here with" });
	const end = content.getByText("End here.", { exact: true });
	await scroller.evaluate((element) => { element.scrollTop = 620; });
	await expect(start).toBeInViewport();
	await expect(end).toBeInViewport();
	const from = (await start.boundingBox())!;
	const to = (await end.boundingBox())!;
	await loomPage.mouse.move(from.x + 1, from.y + from.height / 2);
	await loomPage.mouse.down();
	await loomPage.mouse.move(to.x + 120, to.y + to.height / 2, { steps: 5 });
	await loomPage.mouse.up();
	const text = () => loomPage.evaluate(() => getSelection()?.toString());
	await expect.poll(text).toBe(selected);

	const edges = () => content.getByText("The selected middle line.", { exact: true }).evaluateAll(([line]) => {
		if (!line) return [];
		const { left, right, top, bottom } = line.getBoundingClientRect();
		const center = (top + bottom) / 2;
		return [...line.closest(".cm-editor")!.querySelectorAll(".cm-selectionBackground, .cm-markdown-inline-selection-fill")]
			.filter((marker) => getComputedStyle(marker).visibility !== "hidden")
			.map((marker) => marker.getBoundingClientRect())
			.filter((rect) => rect.top < center && rect.bottom > center)
			.map((rect) => [Math.round(rect.left - left), Math.round(right - rect.right)]);
	});
	await scroller.evaluate((element) => { element.scrollTop = 1200; });
	await expect(first).not.toHaveClass(/cm-live-codeblock/);
	await expect.poll(edges).toEqual([[0, 0]]);
	await scroller.evaluate((element) => { element.scrollTop = 0; });
	await expect(first).toHaveClass(/cm-live-codeblock-first/);
	await expect.poll(edges).toEqual([[0, 0]]);
	await expect.poll(text).toBe(selected);
});

test("a rendered list item fills its wrapped selection rows below a padded code block", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const library = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(library).toBeTruthy();
	const first = "- **上下文是重建的**：`readContext()` 从 entry 日志按 head marker 划窗，应用 `edits`、过滤 stop reason、排 tool result 顺序、把 system 消息提前。调度器 `#contexts` 缓存 range，只扫新 entry。";
	await writeFile(join((await library())!, "list-selection.md"), "```ts\nconst header = 1;\n```\n\n" + first + "\n- 下一个列表项。\n");
	const content = loomPage.locator(".cm-content");
	await loomPage.locator(".library-sidebar .asset-row").filter({ hasText: "list-selection.md" }).click();
	await content.evaluate((element) => { element.style.maxWidth = "420px"; });
	await expect(content.locator(".cm-line").first()).toHaveClass(/cm-live-codeblock/);
	const item = content.locator(".cm-line").filter({ hasText: "readContext()" });
	const start = (await item.locator(".cm-live-strong").boundingBox())!;
	const end = (await content.locator(".cm-line").filter({ hasText: "下一个列表项。" }).boundingBox())!;
	const wrappedRowEdges = () => item.evaluate((line) => {
		const { left, right } = line.getBoundingClientRect();
		const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		const rows: number[] = [];
		for (let text = walker.nextNode(); text; text = walker.nextNode()) {
			range.selectNodeContents(text);
			for (const { top, bottom, width } of range.getClientRects()) {
				const center = (top + bottom) / 2;
				if (width > 1 && !rows.some((row) => Math.abs(row - center) < 10)) rows.push(center);
			}
		}
		rows.sort((a, b) => a - b);
		const wrappedRow = rows[1]!;
		return [...line.closest(".cm-editor")!.querySelectorAll(".cm-selectionBackground, .cm-markdown-inline-selection-fill")]
			.filter((marker) => getComputedStyle(marker).visibility !== "hidden")
			.map((marker) => marker.getBoundingClientRect())
			.filter((rect) => rect.top < wrappedRow && rect.bottom > wrappedRow)
			.map((rect) => ({ left: rect.left - left, right: right - rect.right }));
	});
	await loomPage.mouse.move(start.x + 2, start.y + start.height / 2);
	await loomPage.mouse.down();
	await loomPage.mouse.move(end.x + 120, end.y + end.height / 2, { steps: 4 });
	await expect.poll(() => loomPage.evaluate(() => getSelection()?.toString())).toContain("上下文是重建的");
	await expect(item.locator(".cm-live-bullet")).toBeVisible();
	await expect.poll(wrappedRowEdges).toEqual([{ left: 0, right: 0 }]);
	await loomPage.mouse.up();
	await expect(item.locator(".cm-live-bullet")).toHaveCount(0);
	await expect.poll(wrappedRowEdges).toEqual([{ left: 0, right: 0 }]);
});

test("dragging left from Chinese text after inline code keeps the starting character selected", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(60_000);
	const library = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(library).toBeTruthy();
	const sentence = "`admit()` 第一件事就是 `if (tx.hasTableWrite) throw new ReadAfterWrite(...)`  借调用方事务时，准入必须在那个 commit 的**第一次表写之前**。";
	await writeFile(join((await library())!, "inline-selection.md"), `Before\n\n${sentence}\n`);
	await loomPage.locator(".library-sidebar .asset-row").filter({ hasText: "inline-selection.md" }).click();
	const editor = loomPage.getByRole("textbox", { name: "Edit inline-selection.md" });
	const line = editor.locator(".cm-line").filter({ hasText: "借" });
	const characterBounds = (token: string) => line.evaluate((element, token) => {
		const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
		for (let text = walker.nextNode(); text; text = walker.nextNode()) {
			const offset = (text as Text).data.indexOf(token);
			if (offset < 0) continue;
			const range = document.createRange();
			range.setStart(text, offset);
			range.setEnd(text, offset + 1);
			const { left, right, top, height } = range.getBoundingClientRect();
			return { left, right, y: top + height / 2 };
		}
		throw new Error(`Text missing from the line: ${token}`);
	}, token);

	for (const mode of ["edit", "read"]) {
		if (mode === "read") await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
		await editor.locator(".cm-line").filter({ hasText: "Before" }).click();
		const start = await characterBounds("借");
		const end = await characterBounds("ReadAfterWrite");
		await loomPage.mouse.move(start.right - 1, start.y);
		await loomPage.mouse.down();
		await loomPage.mouse.move(end.left + 1, end.y, { steps: 3 });
		await loomPage.mouse.up();
		await expect.poll(() => loomPage.evaluate(() => getSelection()?.toString())).toBe("ReadAfterWrite(...)`  借");
	}
});

test("tables render as tables, edit in their cells and write back only the cell that changed", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(90000);
	const file = join(root, "表.md");
	const table = ["| 名称 | 数量 |", "| :--- | ---: |", "| **苹果** | 3 |", "| 梨   | 12 |"].join("\n");
	const original = ["# 表", "", table, "", "结尾", ""].join("\n");
	await writeFile(file, original);
	await writeFile(join(root, "目标.md"), "# 目标\n");
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "表.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 表.md" });
	const onDisk = () => readFile(file, "utf8");

	// Away from the cursor the table is a table: a header row, a body, and the cell's Markdown rendered.
	await expect(box.locator(".cm-live-table th")).toHaveCount(2);
	await expect(box.locator(".cm-live-table td")).toHaveCount(4);
	await expect(box.locator(".cm-live-table td strong")).toHaveText("苹果");
	expect(await box.locator(".cm-live-table th").first().evaluate((node) => getComputedStyle(node).textAlign)).toBe("left");
	expect(await box.locator(".cm-live-table td").nth(1).evaluate((node) => getComputedStyle(node).textAlign)).toBe("right");

	// A click puts a cell into its text; typing there changes that cell and nothing else.
	const cell = box.locator(".cm-live-table td").first();
	await cell.click();
	await expect(cell).toHaveText("**苹果**");
	await loomPage.keyboard.press("End");
	await loomPage.keyboard.type("干");
	await expect.poll(onDisk).toBe(original.replace("**苹果**", "**苹果**干"));
	// Focus stays in the cell while the table redraws around the edit.
	await loomPage.keyboard.type("!");
	await expect.poll(onDisk).toBe(original.replace("**苹果**", "**苹果**干!"));

	// Enter goes down a row, Tab across, and both leave the first cell showing its result.
	await loomPage.keyboard.press("Enter");
	await expect(box.locator(".cm-live-table td").nth(2)).toBeFocused();
	await expect(box.locator(".cm-live-table td strong")).toHaveText("苹果");
	await loomPage.keyboard.press("Tab");
	await expect(box.locator(".cm-live-table td").nth(3)).toBeFocused();
	await loomPage.keyboard.press("ControlOrMeta+a");
	await loomPage.keyboard.insertText("a | b");
	// A pipe typed in a cell is escaped, so the table keeps its shape.
	await expect.poll(onDisk).toBe(original.replace("**苹果**", "**苹果**干!").replace("12 |", "a \\| b |"));

	// Undo is the file's: it takes the cell's text back.
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect(box.locator(".cm-live-table td").nth(3)).toHaveText("12");
	await expect.poll(onDisk, { timeout: 15_000 }).toBe(original.replace("**苹果**", "**苹果**干!"));

	// A row and a column are added at the end, and the new cell takes the caret.
	await box.locator(".cm-live-table-add-row").click({ force: true });
	await expect(box.locator(".cm-live-table tr")).toHaveCount(4);
	await expect(box.locator(".cm-live-table tr").last().locator("td").first()).toBeFocused();
	await loomPage.keyboard.type("新");
	await box.locator(".cm-live-table-add-column").click({ force: true });
	await expect(box.locator(".cm-live-table th")).toHaveCount(3);
	await expect.poll(async () => (await onDisk()).includes("| 名称 | 数量 |  |")).toBe(true);
	const grown = await onDisk();
	expect(grown).toContain("| :--- | ---: | --- |");
	expect(grown).toContain("| 新 |  |  |");

	// Escape leaves the table for the text after it.
	await loomPage.keyboard.press("Escape");
	await expect(box.locator(".cm-live-table")).toHaveCount(1);

	// From the line after the table, ArrowUp steps into its last row, and ArrowDown from the line before steps
	// into its first, as the arrow keys do through text.
	// Put the caret on a line by clicking it, as a person would.
	await box.locator(".cm-line").filter({ hasText: "结尾" }).click();
	await loomPage.keyboard.press("ArrowUp"); // The blank line between them.
	await loomPage.keyboard.press("ArrowUp"); // Into the last row.
	await expect(box.locator(".cm-live-table tr").last().locator("td").first()).toBeFocused();
	await loomPage.keyboard.press("Escape");
	await box.locator(".cm-line").filter({ hasText: "# 表" }).click();
	await loomPage.keyboard.press("ArrowDown"); // The blank line after the heading.
	await loomPage.keyboard.press("ArrowDown"); // Into the header row.
	await expect(box.locator(".cm-live-table th").first()).toBeFocused();

	const focusedRow = () => loomPage.evaluate(() => (document.activeElement as HTMLElement).dataset.row ?? "none");
	// A click in the space above a table is a click on the table: it goes to the nearest cell and never turns the
	// table into its source. (The strip below and the one at the right are the buttons that add a row or a column.)
	// A click just outside is a click on the text beside it.
	const around = (await box.locator(".cm-live-table").boundingBox())!;
	await box.locator(".cm-line").first().click();
	await loomPage.mouse.click(around.x + 40, around.y + 3);
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	expect(await focusedRow()).toBe("0");
	for (const offset of [-2, around.height + 2]) {
		await box.locator(".cm-line").first().click();
		await loomPage.mouse.click(around.x + 40, around.y + offset);
		await expect(box.locator(".cm-live-table")).toHaveCount(1);
		expect(await focusedRow()).toBe("none");
	}

	// The arrow keys stop at the edges of a table: Up in the first row goes to the text above, Down in the last row
	// to the text below, and neither goes round into the table again.
	await box.locator(".cm-live-table th").first().click();
	await loomPage.keyboard.press("ArrowUp");
	expect(await focusedRow()).toBe("none");
	for (let i = 0; i < 4; i++) await loomPage.keyboard.press("ArrowUp");
	expect(await focusedRow()).toBe("none");
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	await box.locator(".cm-live-table td").last().click();
	await loomPage.keyboard.press("ArrowDown");
	expect(await focusedRow()).toBe("none");
	for (let i = 0; i < 4; i++) await loomPage.keyboard.press("ArrowDown");
	expect(await focusedRow()).toBe("none");
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	await box.locator(".cm-live-table td").last().click();
	await loomPage.keyboard.press("ArrowRight");
	expect(await focusedRow()).toBe("none");

	// Left and right arrows enter the table at its first or last cell, never as source.
	await box.locator(".cm-line").filter({ hasText: "# 表" }).click();
	await loomPage.keyboard.press("End");
	await loomPage.keyboard.press("ArrowRight"); // The blank line.
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	await loomPage.keyboard.press("ArrowRight"); // Into the table.
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	await expect(box.locator(".cm-live-table th").first()).toBeFocused();
	await box.locator(".cm-live-table td").last().click();
	await loomPage.keyboard.press("ArrowRight"); // Out of the last cell, to the text after the table.
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	expect(await focusedRow()).toBe("none");
	await loomPage.keyboard.press("ArrowLeft"); // Back into the last cell.
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	await expect(box.locator(".cm-live-table td").last()).toBeFocused();

	// A selection that runs over the table leaves it drawn: dragging or Shift+arrows never show its source.
	await box.locator(".cm-line").filter({ hasText: "# 表" }).click();
	await loomPage.keyboard.press("End");
	await loomPage.keyboard.press("Shift+ArrowDown");
	await loomPage.keyboard.press("Shift+ArrowDown");
	await loomPage.keyboard.press("Shift+ArrowDown");
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	await box.press("ControlOrMeta+a");
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	const unchanged = await onDisk();
	await box.press("ArrowLeft");
	expect(await onDisk()).toBe(unchanged);
});

test("table cells render links, formulas and missing references, and a narrow column keeps its words whole", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(90000);
	const file = join(root, "格.md");
	const table = [
		"| 链接 | 公式 | 很长的说明 | 代码 | 缺失 |",
		"| --- | :-: | --- | --- | --- |",
		"| [[目标]] | $x^2$ | 这是一段相当长的说明文字，用来看单元格里的文字是不是会按列宽正常换行而不是撑破整张表格的宽度 | `a` | [[不存在]] |",
	].join("\n");
	const original = ["# 格", "", table, "", "结尾有 `code` 一段", ""].join("\n");
	await writeFile(file, original);
	await writeFile(join(root, "目标.md"), "# 目标\n");
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "格.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 格.md" });

	const cells = box.locator(".cm-live-table td");
	await expect(cells).toHaveCount(5);
	// A link to a library file is a link, a missing one is marked, and a formula is typeset.
	await expect(cells.nth(0).locator("a[data-asset-id] .markdown-file-link-extension")).toHaveText("md");
	await expect(cells.nth(1).locator(".katex")).toHaveCount(1);
	await expect(cells.nth(3).locator("code")).toHaveText("a");
	// Inline code in a cell has the same light background and type as in the text.
	const codeLook = (locator: import("@playwright/test").Locator) => locator.evaluate((node) => {
		const style = getComputedStyle(node);
		return { background: style.backgroundColor, family: style.fontFamily };
	});
	const inCell = await codeLook(cells.nth(3).locator("code"));
	expect(inCell.background).not.toBe("rgba(0, 0, 0, 0)");
	await expect(box.locator(".cm-live-code").first()).toBeVisible();
	expect(inCell).toEqual(await codeLook(box.locator(".cm-live-code").first()));
	await expect(cells.nth(4).locator(".markdown-broken-reference")).toHaveText("不存在");
	// A narrow column keeps a short word on one line, and the cell is as wide as its word.
	for (const header of await box.locator(".cm-live-table th").all()) {
		const size = await header.evaluate((node) => {
			const range = document.createRange();
			range.selectNodeContents(node);
			const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
			return { lines, fits: node.scrollWidth <= node.clientWidth + 1 };
		});
		expect(size, await header.innerText()).toEqual({ lines: 1, fits: true });
	}
	// Editing a cell shows its source in the same type at the same size, and nothing around it moves.
	const look = () => box.locator(".cm-live-table th, .cm-live-table td").evaluateAll((all) => all.map((cell) => {
		const rect = cell.getBoundingClientRect();
		const style = getComputedStyle(cell);
		return { size: style.fontSize, family: style.fontFamily, width: Math.round(rect.width), height: Math.round(rect.height) };
	}));
	const resting = await look();
	await cells.nth(2).click();
	await expect(cells.nth(2)).toBeFocused();
	expect(await look()).toEqual(resting);
	await cells.nth(0).click({ position: { x: 2, y: 10 } });
	await expect(cells.nth(0)).toBeFocused();
	expect(await look()).toEqual(resting);
	// Clicking a formula, code or a missing reference puts the cell into source editing.
	for (const index of [1, 3, 4]) {
		await box.locator(".cm-line").filter({ hasText: "结尾" }).click();
		await expect(cells.nth(index).locator("a, code, .katex-html, .markdown-broken-reference").first()).toBeVisible();
		await cells.nth(index).locator("a, code, .katex-html, .markdown-broken-reference").first().click();
		await expect(cells.nth(index)).toBeFocused();
	}
	await cells.nth(0).locator("a").click({ modifiers: ["Alt"] });
	await expect(cells.nth(0)).toHaveText("[[目标]]");
	await box.locator(".cm-line").filter({ hasText: "结尾" }).click();
	await cells.nth(0).locator("a").click();
	await expect(loomPage.getByRole("textbox", { name: "Edit 目标.md" })).toBeVisible();
	expect(await readFile(file, "utf8")).toBe(original);
});

test("clicking the text between two tables keeps both drawn", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(90000);
	const original = [
		"## 表格", "", "| 元素 | 写法 |", "| :--- | :---: |", "| 代码块 | a |", "", "对齐试一下：左列靠左。", "", "| 左 | 中 |", "| :--- | :---: |", "| a | b |", "", "结尾", "",
	].join("\n");
	const file = join(root, "二.md");
	await writeFile(file, original);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "二.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 二.md" });
	await expect(box.locator(".cm-live-table")).toHaveCount(2);

	// Every point from the bottom of the first table to the top of the second, in three columns: a click there is
	// a click on the text or on the blank lines, and never opens a table.
	const tables = await box.locator(".cm-live-table").evaluateAll((all) => all.map((table) => table.getBoundingClientRect()).map((rect) => ({ top: rect.top, bottom: rect.bottom, left: rect.left })));
	for (const x of [2, 120, 300]) {
		for (let y = Math.ceil(tables[0].bottom); y < tables[1].top; y += 4) {
			await box.locator(".cm-line").first().click();
			await loomPage.mouse.click(tables[0].left + x, y);
			await expect(box.locator(".cm-live-table"), `click at ${x},${Math.round(y - tables[0].bottom)}`).toHaveCount(2);
		}
	}
	// Holding Right through the text between them goes into each table by its cells and out again, and neither
	// table is ever shown as source on the way.
	await box.locator(".cm-line").filter({ hasText: "## 表格" }).click();
	await loomPage.keyboard.press("End");
	const seen = new Set<string>();
	for (let i = 0; i < 160; i++) {
		await loomPage.keyboard.press("ArrowRight");
		expect(await box.locator(".cm-live-table").count(), `after ${i + 1} presses`).toBe(2);
		seen.add(await loomPage.evaluate(() => { const a = document.activeElement as HTMLElement; return a.dataset.row !== undefined ? `${a.tagName}${a.dataset.row},${a.dataset.column}` : "text"; }));
	}
	expect(seen.has("TH0,0")).toBe(true);
	expect(seen.has("TD1,1")).toBe(true);
	expect(await readFile(file, "utf8")).toBe(original);
});

test("a table at the start or end of the file gets a blank line when the caret leaves it", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(90000);
	const table = ["| 名称 | 数量 |", "| :--- | ---: |", "| 苹果 | 3 |"].join("\n");
	const first = join(root, "头.md");
	const last = join(root, "尾.md");
	const only = join(root, "单表.md");
	await writeFile(first, `${table}\n\n中间`);
	await writeFile(last, `中间\n\n${table}`);
	await writeFile(only, `${table}\n`);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	const focusedRow = () => loomPage.evaluate(() => (document.activeElement as HTMLElement).dataset.row ?? "none");
	const open = async (name: string) => {
		await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: name }).first().click();
		const box = loomPage.getByRole("textbox", { name: `Edit ${name}` });
		// The caret starts at the top of the file, which is inside a table that begins there: move it out first.
		await box.locator(".cm-line").filter({ hasText: "中间" }).click();
		await expect(box.locator(".cm-live-table")).toHaveCount(1);
		return box;
	};

	// Nothing is above the table: Up in its first row adds a line there and the caret goes onto it.
	let box = await open("头.md");
	await box.locator(".cm-live-table th").first().click();
	await loomPage.keyboard.press("ArrowUp");
	expect(await focusedRow()).toBe("none");
	await expect.poll(() => readFile(first, "utf8")).toBe(`\n${table}\n\n中间`);
	await loomPage.keyboard.type("上");
	await expect.poll(() => readFile(first, "utf8")).toBe(`上\n${table}\n\n中间`);
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	// A table with a line above it gets no extra one.
	await box.locator(".cm-live-table th").first().click();
	await loomPage.keyboard.press("ArrowUp");
	await loomPage.keyboard.type("!");
	await expect.poll(() => readFile(first, "utf8")).toBe(`上!\n${table}\n\n中间`);

	// Nothing is below it either.
	box = await open("尾.md");
	await box.locator(".cm-live-table td").last().click();
	await loomPage.keyboard.press("ArrowDown");
	expect(await focusedRow()).toBe("none");
	// A blank line, then the line for the caret: text on the line right after a table would be one more row of it.
	await expect.poll(() => readFile(last, "utf8"), { timeout: 15_000 }).toBe(`中间\n\n${table}\n\n`);
	await loomPage.keyboard.type("下");
	await expect.poll(() => readFile(last, "utf8")).toBe(`中间\n\n${table}\n\n下`);
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	// Undo takes the added line away with the text typed on it.
	await loomPage.keyboard.press("ControlOrMeta+z");
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(() => readFile(last, "utf8")).toBe(`中间\n\n${table}`);

	const tableBlock = box.locator(".cm-live-table");
	const clickBelowTable = async () => {
		const bounds = (await tableBlock.boundingBox())!;
		const y = bounds.y + bounds.height + 12;
		const cursor = loomPage.locator(".cm-cursor-primary");
		const caretTop = () => cursor.evaluate((node) => node.getBoundingClientRect().top);
		await loomPage.mouse.move(bounds.x + 80, y);
		await loomPage.mouse.down();
		let beforeRelease: number;
		try {
			await expect.poll(() => cursor.evaluate((node, y) => {
				const { top, bottom } = node.getBoundingClientRect();
				return top <= y && y < bottom;
			}, y)).toBe(true);
			beforeRelease = await caretTop();
		} finally {
			await loomPage.mouse.up();
		}
		await expect.poll(caretTop).toBe(beforeRelease);
		return y;
	};
	const clickY = await clickBelowTable();
	await expect(box).toBeFocused();
	await loomPage.keyboard.type("后文");
	await expect.poll(() => readFile(last, "utf8")).toBe(`中间\n\n${table}\n\n后文`);
	await expect.poll(() => box.locator(".cm-line").filter({ hasText: "后文" }).evaluate((node, y) => {
		const { top, bottom } = node.getBoundingClientRect();
		return top <= y && y < bottom;
	}, clickY)).toBe(true);
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(() => readFile(last, "utf8")).toBe(`中间\n\n${table}\n\n`);
	await loomPage.keyboard.press("Backspace");
	await expect(tableBlock).toHaveCount(0);
	await expect.poll(() => readFile(last, "utf8")).toBe("中间\n\n");
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect(tableBlock).toHaveCount(1);
	await expect.poll(() => readFile(last, "utf8")).toBe(`中间\n\n${table}\n\n`);
	await box.locator(".cm-line").filter({ hasText: "中间" }).click();
	await clickBelowTable();

	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "单表.md" }).first().click();
	box = loomPage.getByRole("textbox", { name: "Edit 单表.md" });
	await box.locator(".cm-live-table td").last().click();
	await loomPage.keyboard.press("ArrowDown");
	await expect(box).toBeFocused();
	await expect.poll(() => readFile(only, "utf8")).toBe(`${table}\n\n`);
	await loomPage.keyboard.press("Backspace");
	await expect(box.locator(".cm-live-table")).toHaveCount(0);
	await expect.poll(() => readFile(only, "utf8")).toBe("");
});

test("clicking below a trailing rendered block puts the caret on a new paragraph", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(90000);
	const fixtures = [
		{ name: "画板嵌入.md", source: "![[board.canvas]]", selector: ".cm-wiki-embed .markdown-canvas-embed" },
		{ name: "笔记嵌入.md", source: "![[excerpt.md]]\n", selector: ".cm-wiki-embed .markdown-note-embed-content p", clickEmptyLine: true },
		{ name: "网页嵌入.md", source: "![[page.html]]", selector: ".cm-wiki-embed webview" },
		{ name: "图片.md", source: "![图](picture.svg)\n\n", selector: ".cm-live-image" },
		{ name: "公式.md", source: "$$\nx^2\n$$", selector: ".cm-live-math-block" },
		{ name: "图表.md", source: "```mermaid\ngraph TD; A-->B\n```", selector: ".cm-live-mermaid svg" },
		{ name: "代码.md", source: "```js\nconst answer = 42;\n```", selector: ".cm-live-codeblock-last.cm-live-fence" },
		{ name: "分隔线.md", source: "---", selector: ".cm-live-rule" },
	];
	await Promise.all([
		...fixtures.map(({ name, source }) => writeFile(join(root, name), `前文\n\n${source}`)),
		writeFile(join(root, "board.canvas"), '{"nodes":[],"edges":[]}'),
		writeFile(join(root, "excerpt.md"), "嵌入内容"),
		writeFile(join(root, "page.html"), "<!doctype html><title>页面</title><p>网页内容</p>"),
		writeFile(join(root, "picture.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32"/></svg>'),
	]);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);

	for (const { name, source, selector, clickEmptyLine } of fixtures) {
		await loomPage.locator(".library-sidebar .asset-row").filter({ hasText: name }).click();
		const box = loomPage.getByRole("textbox", { name: `Edit ${name}` });
		const widget = box.locator(selector);
		await expect(widget).toBeVisible();
		const clickBelow = async () => {
			const { x, y, width, height } = (await box.boundingBox())!;
			await loomPage.mouse.click(x + width / 2, y + height + 10);
		};
		if (clickEmptyLine) {
			await box.locator(".cm-line").last().click();
		} else {
			await clickBelow();
		}
		await expect(box).toBeFocused();
		const emptyLines = box.locator(".cm-line:has(> br:only-child)");
		await expect(emptyLines, name).toHaveCount(2); // The blank line above the block and the new line below it.
		if (name === fixtures[0].name) {
			await loomPage.keyboard.press("Backspace");
			await expect.poll(() => readFile(join(root, name), "utf8")).toBe(`前文\n\n${source}`);
			await expect(widget).toBeVisible();
			await loomPage.keyboard.press("ControlOrMeta+z");
			await expect(emptyLines).toHaveCount(2);
		}
		await loomPage.keyboard.type("后文");
		await expect.poll(() => readFile(join(root, name), "utf8"), { message: name }).toBe(`前文\n\n${source.trimEnd()}\n\n后文`);
		await expect(emptyLines, name).toHaveCount(1);
		await expect(widget).toBeVisible();
	}
});

test("up and down move by line even when the caret's formula source wraps the line", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(90000);
	await writeFile(join(root, "行.md"), ["第一行", "", "单元格里也能放行内代码和公式：$\\sqrt{2}\\approx1.414$、`npm run dev`。", "", "末行", ""].join("\n"));
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "行.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 行.md" });
	const lineOfCaret = async () => {
		await loomPage.waitForTimeout(120);
		return loomPage.evaluate(() => {
			const selection = getSelection();
			const node = selection?.anchorNode;
			const line = (node instanceof Element ? node : node?.parentElement)?.closest(".cm-line");
			return line ? [...document.querySelectorAll(".cm-content > .cm-line")].indexOf(line) : -1;
		});
	};
	const target = box.locator(".cm-line").filter({ hasText: "npm run dev" });
	const placeInFormula = async () => {
		const rect = (await target.boundingBox())!;
		await loomPage.mouse.click(rect.x + 232, rect.y + 12);
		expect(await lineOfCaret()).toBe(2);
		// The source of the formula is showing and the line has gone onto two rows.
		await expect(box.locator(".cm-live-math-source")).toHaveCount(1);
	};

	// Down from inside the formula goes to the next line, not to the end of this one.
	await placeInFormula();
	await loomPage.keyboard.press("ArrowDown");
	expect(await lineOfCaret()).toBe(3);
	await loomPage.keyboard.press("ArrowDown");
	expect(await lineOfCaret()).toBe(4);
	// Up from the line below, back through it.
	await loomPage.keyboard.press("ArrowUp");
	expect(await lineOfCaret()).toBe(3);
	await loomPage.keyboard.press("ArrowUp");
	expect(await lineOfCaret()).toBe(2);
	await loomPage.keyboard.press("ArrowUp");
	expect(await lineOfCaret()).toBe(1);
	// Up from inside the formula goes to the line above.
	await placeInFormula();
	await loomPage.keyboard.press("ArrowUp");
	expect(await lineOfCaret()).toBe(1);
});

test("up and down stop on a line that is only inline code", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(90000);
	await writeFile(join(root, "码.md"), ["上一行文字", "", "` dsadsa `", "", "**粗体一行**", "", "下一行文字", ""].join("\n"));
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "码.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 码.md" });
	const lineOfCaret = async () => {
		await loomPage.waitForTimeout(120);
		return loomPage.evaluate(() => {
			const selection = getSelection();
			const node = selection?.anchorNode;
			const line = (node instanceof Element ? node : node?.parentElement)?.closest(".cm-line");
			return line ? [...document.querySelectorAll(".cm-content > .cm-line")].indexOf(line) : -1;
		});
	};
	// Line by line down: the blank line, the line of code, the blank line, the bold line, and so on.
	await box.locator(".cm-line").first().click();
	const down: number[] = [];
	for (let i = 0; i < 6; i++) {
		await loomPage.keyboard.press("ArrowDown");
		down.push(await lineOfCaret());
	}
	expect(down).toEqual([1, 2, 3, 4, 5, 6]);
	const up: number[] = [];
	for (let i = 0; i < 6; i++) {
		await loomPage.keyboard.press("ArrowUp");
		up.push(await lineOfCaret());
	}
	expect(up).toEqual([5, 4, 3, 2, 1, 0]);
	// A hidden mark takes no room: the code sits where the line starts, as it did before.
	await box.locator(".cm-line").first().click();
	const marks = await box.locator(".cm-live-hidden").evaluateAll((all) => all.map((mark) => mark.getBoundingClientRect().width));
	expect(Math.max(...marks)).toBeLessThan(1);
});

test("rows, columns and alignment change from a table's context menu", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(120000);
	const table = ["| 名称 | 数量 |", "| :--- | ---: |", "| 苹果 | 3 |", "| 梨 | 12 |"].join("\n");
	const file = join(root, "菜.md");
	// The table is the first thing in the file, so the caret starts inside it.
	await writeFile(file, `${table}\n\n结尾\n`);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "菜.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 菜.md" });
	const onDisk = () => readFile(file, "utf8");
	const lines = async () => (await box.locator(".cm-line").allInnerTexts()).join("\n");
	const choose = (label: string) => electronApp!.evaluate(({ Menu }, wanted) => {
		Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
			this.items.find((item) => item.label === wanted && item.enabled)?.click();
			options?.callback?.();
		};
	}, label);

	// Opening the file with the caret in the table leaves it drawn.
	await expect(box.locator(".cm-live-table")).toHaveCount(1);
	await expect(box.locator(".cm-live-table td")).toHaveCount(4);

	// Alignment is set from the menu, on the column of the cell, and written in the delimiter row alone.
	await choose("Align center");
	await box.locator(".cm-live-table td").first().click({ button: "right" });
	await expect(box.locator(".cm-live-table th").first()).toHaveCSS("text-align", "center");
	await expect.poll(onDisk).toBe(`| 名称 | 数量 |\n| :-: | ---: |\n| 苹果 | 3 |\n| 梨 | 12 |\n\n结尾\n`);
	await expect(box.locator(".cm-live-table td").first()).toHaveCSS("text-align", "center");
	await expect(box.locator(".cm-live-table td").nth(1)).toHaveCSS("text-align", "right");
	// The other column is untouched by it, and the choice the column already has takes the alignment off.
	await choose("Align right");
	await box.locator(".cm-live-table td").nth(1).click({ button: "right" });
	await expect.poll(onDisk).toBe(`| 名称 | 数量 |\n| :-: | --- |\n| 苹果 | 3 |\n| 梨 | 12 |\n\n结尾\n`);
	await choose("Align left");
	await box.locator(".cm-live-table td").nth(1).click({ button: "right" });
	await expect.poll(onDisk).toBe(`| 名称 | 数量 |\n| :-: | :--- |\n| 苹果 | 3 |\n| 梨 | 12 |\n\n结尾\n`);
	await choose("Align center");
	await box.locator(".cm-live-table td").first().click({ button: "right" });
	await expect.poll(onDisk).toBe(`| 名称 | 数量 |\n| --- | :--- |\n| 苹果 | 3 |\n| 梨 | 12 |\n\n结尾\n`);
	await choose("Align right");
	await box.locator(".cm-live-table td").nth(1).click({ button: "right" });
	await choose("Align left");
	await box.locator(".cm-live-table td").first().click({ button: "right" });
	await expect.poll(onDisk).toBe(`| 名称 | 数量 |\n| :--- | ---: |\n| 苹果 | 3 |\n| 梨 | 12 |\n\n结尾\n`);
	// The menu marks the alignment the column has.
	const marked = async (cell: import("@playwright/test").Locator) => {
		await electronApp!.evaluate(({ Menu }) => {
			Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
				(globalThis as unknown as { __marked: string }).__marked = this.items.filter((item) => item.checked).map((item) => item.label).join("|");
				options?.callback?.();
			};
		});
		await cell.click({ button: "right" });
		return electronApp!.evaluate(() => (globalThis as unknown as { __marked: string }).__marked);
	};
	expect(await marked(box.locator(".cm-live-table td").first())).toBe("Align left");
	expect(await marked(box.locator(".cm-live-table td").nth(1))).toBe("Align right");
	// There is no way back to a source view of the table: no button, no menu entry.
	await expect(box.locator(".cm-live-table-source")).toHaveCount(0);
	await loomPage.keyboard.press("ControlOrMeta+/");
	await expect(box.locator(".cm-live-table")).toHaveCount(1);

	// The context menu: a row above and below, a column left and right.
	const second = box.locator(".cm-live-table td").nth(2); // 梨, row 2
	await choose("Insert row above");
	await second.click({ button: "right" });
	await expect.poll(onDisk).toBe(`| 名称 | 数量 |\n| :--- | ---: |\n| 苹果 | 3 |\n|  |  |\n| 梨 | 12 |\n\n结尾\n`);
	await choose("Insert row below");
	await box.locator(".cm-live-table td").nth(0).click({ button: "right" });
	await expect.poll(onDisk).toBe(`| 名称 | 数量 |\n| :--- | ---: |\n| 苹果 | 3 |\n|  |  |\n|  |  |\n| 梨 | 12 |\n\n结尾\n`);
	await choose("Insert column to the left");
	await box.locator(".cm-live-table th").first().click({ button: "right" });
	await expect(box.locator(".cm-live-table th")).toHaveCount(3);
	await choose("Insert column to the right");
	await box.locator(".cm-live-table th").last().click({ button: "right" });
	await expect(box.locator(".cm-live-table th")).toHaveCount(4);

	// Delete them again. One column at a time, each checked against the file.
	await expect(box.locator(".cm-live-table th")).toHaveCount(4);
	await choose("Delete column");
	await box.locator(".cm-live-table th").last().click({ button: "right" });
	await expect(box.locator(".cm-live-table th")).toHaveCount(3);
	await box.locator(".cm-live-table th").first().click({ button: "right" });
	await expect(box.locator(".cm-live-table th")).toHaveCount(2);
	await expect(box.locator(".cm-live-table th").first()).toHaveText("名称");
	// Two empty rows and the two of ours: delete the empty ones, each time from a cell of that row.
	await choose("Delete row");
	await box.locator(".cm-live-table td").nth(2).click({ button: "right" }); // row 2, one of the empty ones
	await expect(box.locator(".cm-live-table td")).toHaveCount(6);
	await box.locator(".cm-live-table td").nth(2).click({ button: "right" });
	await expect(box.locator(".cm-live-table td")).toHaveCount(4);
	await expect.poll(onDisk).toBe(`| 名称 | 数量 |\n| :--- | ---: |\n| 苹果 | 3 |\n| 梨 | 12 |\n\n结尾\n`);

	// The menu says what is possible: no row to delete at the header, and the last column stays.
	const offered = async (cell: import("@playwright/test").Locator) => {
		await electronApp!.evaluate(({ Menu }) => {
			Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
				(globalThis as unknown as { __menu: string }).__menu = this.items.filter((item) => item.enabled && item.label).map((item) => item.label).join("|");
				options?.callback?.();
			};
		});
		await cell.click({ button: "right" });
		return electronApp!.evaluate(() => (globalThis as unknown as { __menu: string }).__menu);
	};
	expect(await offered(box.locator(".cm-live-table th").first())).not.toContain("Delete row");
	expect(await offered(box.locator(".cm-live-table th").first())).toContain("Delete column");
	expect(await offered(box.locator(".cm-live-table td").first())).toContain("Delete row");
	expect(await onDisk()).toBe(`| 名称 | 数量 |\n| :--- | ---: |\n| 苹果 | 3 |\n| 梨 | 12 |\n\n结尾\n`);
	await choose("Delete column");
	await box.locator(".cm-live-table th").first().click({ button: "right" });
	await expect(box.locator(".cm-live-table th")).toHaveCount(1);
	expect(await offered(box.locator(".cm-live-table th").first())).not.toContain("Delete column");
});

test("a selection that reaches into a table takes the whole table, which shows as selected and never deletes half of it", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(120000);
	const table = ["| 名称 | 数量 |", "| :--- | ---: |", "| 苹果 | 3 |", "| 梨 | 12 |"].join("\n");
	const original = ["上文一行", "", table, "", "下文一行", ""].join("\n");
	const file = join(root, "选.md");
	await writeFile(file, original);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "选.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 选.md" });
	const above = box.locator(".cm-line").filter({ hasText: "上文一行" });
	const tableBox = box.locator(".cm-live-table");
	const onDisk = () => readFile(file, "utf8");
	await expect(tableBox).toHaveCount(1);
	const background = () => tableBox.locator("table").evaluate((node) => getComputedStyle(node).backgroundColor);
	const resting = await background();

	// Drag from the text above into the middle of the table: the table is in the selection, as a whole.
	const start = (await above.boundingBox())!;
	const target = (await tableBox.boundingBox())!;
	await loomPage.mouse.move(start.x + 20, start.y + 8);
	await loomPage.mouse.down();
	await loomPage.mouse.move(target.x + 60, target.y + target.height / 2, { steps: 8 });
	await loomPage.mouse.up();
	await expect(tableBox).toHaveClass(/cm-live-table-selected/);
	await expect.poll(background).not.toBe(resting);
	// The header and the body are one colour, and no caret is drawn along the table.
	const headBackground = await tableBox.locator("th").first().evaluate((node) => getComputedStyle(node).backgroundColor);
	expect(headBackground).toBe("rgba(0, 0, 0, 0)");
	await expect(loomPage.locator(".cm-cursor")).toHaveCount(0);
	await expect(tableBox).toHaveCount(1);
	// Deleting takes the table and the selected text, and leaves no half of it.
	await loomPage.keyboard.press("Delete");
	await expect.poll(onDisk).toBe("上\n\n下文一行\n");
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect(tableBox).toHaveCount(1);
	await expect.poll(onDisk, { timeout: 15_000 }).toBe(original);

	// Shift+Down from the line above does the same, one step at a time.
	await above.click();
	await loomPage.keyboard.press("End");
	for (let i = 0; i < 2; i++) await loomPage.keyboard.press("Shift+ArrowDown");
	await expect(tableBox).toHaveCount(1);
	await expect(tableBox).toHaveClass(/cm-live-table-selected/);
	await loomPage.keyboard.press("Delete");
	// From the end of the line above, the selection holds the line break, the blank line and the table.
	await expect.poll(onDisk).toBe("上文一行\n下文一行\n");
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect(tableBox).toHaveCount(1);
	await expect.poll(onDisk, { timeout: 15_000 }).toBe(original);

	// A selection that stays in the text beside the table does not take it, and it is not marked.
	await above.click();
	await loomPage.keyboard.press("Home");
	await loomPage.keyboard.press("Shift+End");
	await expect(tableBox).not.toHaveClass(/cm-live-table-selected/);
	expect(await background()).toBe(resting);

	// The mark goes when the selection does.
	await above.click();
	await loomPage.keyboard.press("ControlOrMeta+a");
	await expect(tableBox).toHaveClass(/cm-live-table-selected/);
	await loomPage.keyboard.press("ArrowLeft");
	await expect(tableBox).not.toHaveClass(/cm-live-table-selected/);
	expect(await onDisk()).toBe(original);
});

test("a drag selection leaves what it sweeps over drawn until the button is let go", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(120000);
	const original = ["开头一行", "", "公式 $x^2$ 和 **粗体** 以及 `代码` 再来 [[目标]] 结束", "", "末尾一行", ""].join("\n");
	const file = join(root, "拖.md");
	await writeFile(file, original);
	await writeFile(join(root, "目标.md"), "# 目标\n");
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "拖.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 拖.md" });
	const middle = box.locator(".cm-line").filter({ hasText: "再来" });
	await expect(box.locator(".cm-live-math")).toHaveCount(1);
	const hiddenMarks = () => box.locator(".cm-live-hidden").count();
	const restingMarks = await hiddenMarks();
	const restingHeight = (await middle.boundingBox())!.height;

	// Press at the start of the opening line and drag through the middle line to the end of the closing one.
	const first = (await box.locator(".cm-line").first().boundingBox())!;
	const line = (await middle.boundingBox())!;
	const last = (await box.locator(".cm-line").filter({ hasText: "末尾一行" }).boundingBox())!;
	await loomPage.mouse.move(first.x + 4, first.y + 8);
	await loomPage.mouse.down();
	await loomPage.mouse.move(line.x + line.width - 10, line.y + 8, { steps: 10 });
	// Mid-drag: the selection is over the formula, the bold text, the code and the link, and all stay drawn.
	await expect(box.locator(".cm-live-math")).toHaveCount(1);
	await expect(box.locator(".cm-live-math-source")).toHaveCount(0);
	expect(await hiddenMarks()).toBe(restingMarks);
	await loomPage.mouse.move(last.x + 40, last.y + 8, { steps: 6 });
	expect(await hiddenMarks()).toBe(restingMarks);
	expect((await middle.boundingBox())!.height).toBe(restingHeight);
	await expect(box.locator(".cm-live-math")).toHaveCount(1);

	// Let go: the selection stands and the elements it covers open to source.
	await loomPage.mouse.up();
	await expect(box.locator(".cm-live-math-source")).toHaveCount(1);
	await expect(box.locator(".cm-live-math")).toHaveCount(0);
	expect(await hiddenMarks()).toBeLessThan(restingMarks);
	expect(await readFile(file, "utf8")).toBe(original);

	// Not for an instant either: from the moment the button goes down, every frame shows the symbols as they were.
	await box.locator(".cm-line").first().click();
	await loomPage.evaluate(() => {
		const lines = Array.from(document.querySelectorAll(".cm-content .cm-line"));
		const target = lines.find((line) => line.textContent?.includes("再来"));
		const count = () => document.querySelectorAll(".cm-content .cm-live-hidden").length;
		const log: number[] = [];
		const note = () => log.push(count());
		(window as unknown as { __frames: number[] }).__frames = log;
		new MutationObserver(note).observe(target!.closest(".cm-content")!, { childList: true, subtree: true, attributes: true });
	});
	const pressedAt = (await middle.locator(".cm-live-strong").first().boundingBox())!;
	await loomPage.mouse.move(pressedAt.x + 2, pressedAt.y + pressedAt.height / 2);
	await loomPage.mouse.down();
	await loomPage.waitForTimeout(120);
	await loomPage.mouse.move(pressedAt.x + 30, pressedAt.y + pressedAt.height / 2, { steps: 6 });
	await loomPage.waitForTimeout(120);
	const seen = await loomPage.evaluate(() => (window as unknown as { __frames: number[] }).__frames);
	await loomPage.mouse.up();
	// While the button was down the number of hidden symbols never changed from what it was at the press.
	expect(new Set(seen).size).toBeLessThanOrEqual(1);

	// The point the drag starts from is not opened either: press inside the bold text and drag away.
	await box.locator(".cm-line").first().click();
	const bold = (await middle.locator(".cm-live-strong, strong, .cm-live-bold").first().boundingBox())!;
	await loomPage.mouse.move(bold.x + bold.width / 2, bold.y + bold.height / 2);
	await loomPage.mouse.down();
	await loomPage.mouse.move(bold.x + bold.width / 2 + 60, bold.y + bold.height / 2, { steps: 6 });
	expect(await hiddenMarks()).toBe(restingMarks);
	expect((await middle.boundingBox())!.height).toBe(restingHeight);
	await loomPage.mouse.up();
	expect(await hiddenMarks()).toBeLessThan(restingMarks);

	// Let go with an edge at the bold text: the symbols around it are in the selection, so copying keeps them whole.
	await box.locator(".cm-line").first().click();
	const boldBox = (await middle.locator(".cm-live-strong").first().boundingBox())!;
	const lineBox = (await middle.boundingBox())!;
	await loomPage.mouse.move(boldBox.x + 2, boldBox.y + boldBox.height / 2);
	await loomPage.mouse.down();
	await loomPage.mouse.move(lineBox.x + lineBox.width - 4, lineBox.y + lineBox.height / 2, { steps: 8 });
	await loomPage.mouse.up();
	// What the browser holds as selected is what copying takes; the hidden symbols are text in it too.
	const picked = await loomPage.evaluate(() => window.getSelection()?.toString() ?? "");
	expect(picked.startsWith("**粗体**")).toBe(true);
	expect(picked.endsWith("结束")).toBe(true);

	// A plain click still opens what it touches at once, and typing during no drag is untouched.
	await box.locator(".cm-line").first().click();
	await expect(box.locator(".cm-live-math")).toHaveCount(1);
	await middle.locator(".katex-html").click();
	await expect(box.locator(".cm-live-math-source")).toHaveCount(1);
});

test("pressing on an element that is already open to source does not close it while the button is down", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(120000);
	const original = ["开头", "", "---", "", "一句 **粗体** 话", "", "结尾", ""].join("\n");
	const file = join(root, "按.md");
	await writeFile(file, original);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "按.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 按.md" });
	await expect(box.locator(".cm-live-rule")).toHaveCount(1);

	// Click the rule: it opens to its `---`. Pressing on that line again keeps it open the whole time.
	// The drawn rule is as tall as its source line, so opening it moves nothing.
	const drawnHeight = (await box.locator(".cm-line:has(.cm-live-rule)").boundingBox())!.height;
	await box.locator(".cm-live-rule").click();
	await expect(box.locator(".cm-live-rule")).toHaveCount(0);
	expect((await box.locator(".cm-line").filter({ hasText: /^---$/ }).boundingBox())!.height).toBeCloseTo(drawnHeight, 1);
	const dashes = box.locator(".cm-line").filter({ hasText: /^---$/ });
	await expect(dashes).toHaveCount(1);
	const at = (await dashes.boundingBox())!;
	for (let round = 0; round < 3; round++) {
		await loomPage.mouse.move(at.x + 6, at.y + at.height / 2);
		await loomPage.mouse.down();
		await loomPage.waitForTimeout(150);
		await expect(box.locator(".cm-live-rule")).toHaveCount(0);
		await loomPage.mouse.up();
		await expect(box.locator(".cm-live-rule")).toHaveCount(0);
	}

	// The same for bold text: open it, press on it, and its symbols stay. The symbols are outside the bold span.
	const line = box.locator(".cm-line").filter({ hasText: "一句" });
	const shown = () => line.evaluate((node) => {
		const copy = node.cloneNode(true) as HTMLElement;
		copy.querySelectorAll(".cm-live-hidden").forEach((hiddenNode) => hiddenNode.remove());
		return copy.textContent ?? "";
	});
	await box.locator(".cm-live-strong").click();
	await expect.poll(shown).toBe("一句 **粗体** 话");
	const bold = (await box.locator(".cm-live-strong").boundingBox())!;
	await loomPage.mouse.move(bold.x + bold.width / 2, bold.y + bold.height / 2);
	await loomPage.mouse.down();
	await loomPage.waitForTimeout(150);
	expect(await shown()).toBe("一句 **粗体** 话");
	await loomPage.mouse.up();
	expect(await shown()).toBe("一句 **粗体** 话");
	expect(await readFile(file, "utf8")).toBe(original);
});

test("rows and columns of a table move by their grips", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(120000);
	const tableMarkdown = ["| 名称 | 数量 | 备注 |", "| :--- | ---: | :---: |", "| 苹果 | 3 | 红 |", "| 梨 | 12 | 黄 |", "| 桃 | 7 | 粉 |"].join("\n");
	const original = `上文\n\n${tableMarkdown}\n\n下文\n`;
	const file = join(root, "移.md");
	await writeFile(file, original);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "移.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 移.md" });
	const onDisk = () => readFile(file, "utf8");
	const cell = (row: number, column: number) => box.locator(`.cm-live-table [data-row="${row}"][data-column="${column}"]`);
	await expect(box.locator(".cm-live-table")).toHaveCount(1);

	// The grips show only from the table's edges: a column's above it, a row's to the left. Over the cells there are none.
	const table = box.locator(".cm-live-table table");
	await expect(box.locator(".cm-live-table-handle-row")).toBeHidden();
	await expect(box.locator(".cm-live-table-handle-column")).toBeHidden();
	await cell(2, 1).hover();
	await expect(box.locator(".cm-live-table-handle-row")).toBeHidden();
	await expect(box.locator(".cm-live-table-handle-column")).toBeHidden();
	const rect = (await table.boundingBox())!;
	const over = (await cell(2, 1).boundingBox())!;
	const headCell = (await cell(0, 1).boundingBox())!;
	// Above the second column, just over the table's top edge.
	await loomPage.mouse.move(headCell.x + headCell.width / 2 + 40, rect.y - 6);
	await expect(box.locator(".cm-live-table-handle-column")).toBeVisible();
	await expect(box.locator(".cm-live-table-handle-row")).toBeHidden();
	// Beside the third row, just left of the table's left edge.
	await loomPage.mouse.move(rect.x - 6, over.y + over.height / 2);
	await expect(box.locator(".cm-live-table-handle-row")).toBeVisible();
	await expect(box.locator(".cm-live-table-handle-column")).toBeHidden();
	// Beside the header there is no row grip.
	await loomPage.mouse.move(rect.x - 6, headCell.y + headCell.height / 2);
	await expect(box.locator(".cm-live-table-handle-row")).toBeHidden();
	// Away from the table there are none.
	await loomPage.mouse.move(5, 5);
	await expect(box.locator(".cm-live-table-handle-column")).toBeHidden();

	// The block behind the "add column" plus stays within the table's height: not above its top line.
	const plus = (await box.locator(".cm-live-table-add-column").boundingBox())!;
	expect(Math.abs(plus.y - rect.y)).toBeLessThan(1.5);
	expect(Math.abs(plus.y + plus.height - (rect.y + rect.height))).toBeLessThan(1.5);
	// It touches the table's right edge, as the "add row" block touches its bottom edge.
	expect(Math.abs(plus.x - (rect.x + rect.width))).toBeLessThan(1.5);
	const below = (await box.locator(".cm-live-table-add-row").boundingBox())!;
	expect(Math.abs(below.y - (rect.y + rect.height))).toBeLessThan(1.5);
	expect(Math.abs(below.x - rect.x)).toBeLessThan(1.5);
	expect(Math.abs(below.x + below.width - (rect.x + rect.width))).toBeLessThan(1.5);
	// The grips are small.
	await loomPage.mouse.move(headCell.x + headCell.width / 2, rect.y - 6);
	const small = (await box.locator(".cm-live-table-handle-column").boundingBox())!;
	expect(small.width).toBeLessThanOrEqual(24);
	expect(small.height).toBeLessThanOrEqual(14);

	// The grips lie outside the cells: the column's above the table and flat, the row's left of it and tall, each
	// centred on its column or row.
	await loomPage.mouse.move(headCell.x + headCell.width / 2, rect.y - 6);
	const columnGrip = (await box.locator(".cm-live-table-handle-column").boundingBox())!;
	expect(columnGrip.y + columnGrip.height).toBeLessThanOrEqual(rect.y);
	expect(columnGrip.width).toBeGreaterThan(columnGrip.height * 1.5);
	expect(Math.abs(columnGrip.x + columnGrip.width / 2 - (headCell.x + headCell.width / 2))).toBeLessThan(3);
	await loomPage.mouse.move(rect.x - 6, over.y + over.height / 2);
	const rowGrip = (await box.locator(".cm-live-table-handle-row").boundingBox())!;
	expect(rowGrip.x + rowGrip.width).toBeLessThanOrEqual(rect.x);
	expect(rowGrip.height).toBeGreaterThan(rowGrip.width * 1.5);
	expect(Math.abs(rowGrip.y + rowGrip.height / 2 - (over.y + over.height / 2))).toBeLessThan(3);
	await loomPage.mouse.move(5, 5);

	// Moves the pointer to a grip the way a hand does: to the table's edge beside the row or column, then onto the grip.
	const reach = async (kind: "row" | "column", index: number) => {
		const edge = (await table.boundingBox())!;
		const target = (await (kind === "row" ? cell(index, 0) : cell(0, index)).boundingBox())!;
		if (kind === "row") await loomPage.mouse.move(edge.x - 6, target.y + target.height / 2);
		else await loomPage.mouse.move(target.x + target.width / 2, edge.y - 6);
		const grip = box.locator(`.cm-live-table-handle-${kind}`);
		await expect(grip).toBeVisible();
		const at = (await grip.boundingBox())!;
		await loomPage.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 4 });
		// Still shown with the pointer on it, though it is no longer beside the edge.
		await expect(grip).toBeVisible();
	};

	// The row or column a grip would move is framed while the pointer is on the grip.
	const frame = box.locator(".cm-live-table-frame");
	await expect(frame).toBeHidden();
	await reach("row", 2);
	await expect(frame).toBeVisible();
	const rowFrame = (await frame.boundingBox())!;
	const rowBox = (await cell(2, 0).boundingBox())!;
	expect(Math.abs(rowFrame.y - rowBox.y)).toBeLessThan(3);
	expect(Math.abs(rowFrame.height - rowBox.height)).toBeLessThan(4);
	expect(rowFrame.width).toBeGreaterThan(rowBox.width * 2);
	await loomPage.mouse.move(5, 5);
	await reach("column", 1);
	await expect(frame).toBeVisible();
	const columnFrame = (await frame.boundingBox())!;
	const columnBox = (await cell(0, 1).boundingBox())!;
	expect(Math.abs(columnFrame.x - columnBox.x)).toBeLessThan(3);
	expect(Math.abs(columnFrame.width - columnBox.width)).toBeLessThan(4);
	expect(columnFrame.height).toBeGreaterThan(columnBox.height * 2);
	await loomPage.mouse.move(5, 5);
	await expect(frame).toBeHidden();

	const drag = async (kind: "row" | "column", index: number, over: import("@playwright/test").Locator, to: "before" | "after") => {
		await reach(kind, index);
		const target = (await over.boundingBox())!;
		await loomPage.mouse.down();
		await loomPage.mouse.move(target.x + target.width / 2, target.y + (to === "before" ? 4 : target.height - 4), { steps: 8 });
		// While it is dragged the frame stays on the row or column that is being moved, not under the pointer.
		await expect(box.locator(".cm-live-table-frame")).toBeVisible();
		await loomPage.mouse.up();
		await expect(box.locator(".cm-live-table-frame")).toBeHidden();
	};

	// Row 1 (苹果) goes below row 3 (桃).
	await drag("row", 1, cell(3, 0), "after");
	await expect.poll(onDisk).toBe(`上文\n\n| 名称 | 数量 | 备注 |\n| :--- | ---: | :---: |\n| 梨 | 12 | 黄 |\n| 桃 | 7 | 粉 |\n| 苹果 | 3 | 红 |\n\n下文\n`);
	// Column 2 (备注) goes to the front, and its alignment with it.
	await drag("column", 2, cell(0, 0), "before");
	await expect.poll(onDisk).toBe(`上文\n\n| 备注 | 名称 | 数量 |\n| :---: | :--- | ---: |\n| 黄 | 梨 | 12 |\n| 粉 | 桃 | 7 |\n| 红 | 苹果 | 3 |\n\n下文\n`);
	await expect(cell(0, 0)).toHaveCSS("text-align", "center");
	await expect(cell(0, 2)).toHaveCSS("text-align", "right");

	// Undo puts each move back with one step.
	await box.locator(".cm-line").filter({ hasText: "下文" }).click();
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(onDisk).toBe(`上文\n\n| 名称 | 数量 | 备注 |\n| :--- | ---: | :---: |\n| 梨 | 12 | 黄 |\n| 桃 | 7 | 粉 |\n| 苹果 | 3 | 红 |\n\n下文\n`);
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(onDisk).toBe(original);

	// The header never takes a row's place: dragging the third row up to it leaves the row first among the others.
	await reach("row", 2);
	const head = (await cell(0, 0).boundingBox())!;
	await loomPage.mouse.down();
	await loomPage.mouse.move(head.x + 20, head.y + 4, { steps: 6 });
	await loomPage.mouse.up();
	await expect.poll(onDisk).toBe(`上文\n\n| 名称 | 数量 | 备注 |\n| :--- | ---: | :---: |\n| 梨 | 12 | 黄 |\n| 苹果 | 3 | 红 |\n| 桃 | 7 | 粉 |\n\n下文\n`);
});

test("dragging from one cell into another picks a block of cells that the menu, Delete and copy act on", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(120000);
	const rows = ["| 名称 | 数量 | 备注 | 价格 |", "| :--- | ---: | :-: | --- |", "| 苹果 | 3 | 红 | 5 |", "| 梨 | 12 | 黄 | 6 |", "| 桃 | 7 | 粉 | 8 |", "| 李 | 9 | 紫 | 4 |"];
	const original = `上文\n\n${rows.join("\n")}\n\n下文\n`;
	const file = join(root, "选.md");
	await writeFile(file, original);
	await electronApp!.evaluate(({ dialog }, path) => {
		const open = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = open;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);
	await loomPage.locator(".library-sidebar, aside").first().locator(".asset-row").filter({ hasText: "选.md" }).first().click();
	const box = loomPage.getByRole("textbox", { name: "Edit 选.md" });
	const onDisk = () => readFile(file, "utf8");
	const cell = (row: number, column: number) => box.locator(`.cm-live-table [data-row="${row}"][data-column="${column}"]`);
	const range = box.locator(".cm-live-table-range");
	const choose = (label: string) => electronApp!.evaluate(({ Menu }, wanted) => {
		Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
			(globalThis as unknown as { __menu: string }).__menu = this.items.filter((item) => item.enabled).map((item) => item.label).join("|");
			this.items.find((item) => item.label === wanted && item.enabled)?.click();
			options?.callback?.();
		};
	}, label);
	const center = async (target: import("@playwright/test").Locator) => {
		const at = (await target.boundingBox())!;
		return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
	};
	const dragTo = async (from: import("@playwright/test").Locator, to: import("@playwright/test").Locator) => {
		const start = await center(from);
		const end = await center(to);
		await loomPage.mouse.move(start.x, start.y);
		await loomPage.mouse.down();
		await loomPage.mouse.move(end.x, end.y, { steps: 8 });
		await loomPage.mouse.up();
	};
	await expect(box.locator(".cm-live-table")).toHaveCount(1);

	// A drag inside one cell is a text selection and picks nothing.
	const one = (await cell(2, 0).boundingBox())!;
	await loomPage.mouse.move(one.x + 8, one.y + one.height / 2);
	await loomPage.mouse.down();
	await loomPage.mouse.move(one.x + one.width - 8, one.y + one.height / 2, { steps: 6 });
	await loomPage.mouse.up();
	await expect(range).toHaveCount(0);

	// Dragged into another cell, the block from one to the other is framed, and the frame is that block's size.
	await dragTo(cell(2, 1), cell(3, 2));
	await expect(range).toHaveCount(1);
	const frame = (await range.boundingBox())!;
	const first = (await cell(2, 1).boundingBox())!;
	const last = (await cell(3, 2).boundingBox())!;
	expect(Math.abs(frame.x - first.x)).toBeLessThan(2);
	expect(Math.abs(frame.y - first.y)).toBeLessThan(2);
	expect(Math.abs(frame.x + frame.width - (last.x + last.width))).toBeLessThan(2);
	expect(Math.abs(frame.y + frame.height - (last.y + last.height))).toBeLessThan(2);
	// No caret is left in a cell, and the file is untouched.
	await expect(box.locator(".cm-live-table td:focus, .cm-live-table th:focus")).toHaveCount(0);
	await expect.poll(onDisk).toBe(original);
	// Dragging back the other way picks the same kind of block.
	await dragTo(cell(3, 2), cell(2, 1));
	const back = (await range.boundingBox())!;
	expect(Math.abs(back.width - frame.width)).toBeLessThan(2);

	// Alignment from the menu is set on every column of the block.
	await choose("Align right");
	await cell(2, 1).click({ button: "right" });
	await expect.poll(onDisk).toBe(original.replace("| :--- | ---: | :-: | --- |", "| :--- | ---: | ---: | --- |"));
	// The menu on a cell outside the block is for that cell's column alone, and drops the block.
	await dragTo(cell(1, 0), cell(2, 1));
	await choose("Align center");
	await cell(4, 3).click({ button: "right" });
	await expect(range).toHaveCount(0);
	await expect.poll(onDisk).toBe(original.replace("| :--- | ---: | :-: | --- |", "| :--- | ---: | ---: | :-: |"));

	// Rows and columns are added as many as the block covers, and deleted with it.
	await dragTo(cell(2, 0), cell(3, 1));
	await choose("Insert row above");
	await cell(2, 0).click({ button: "right" });
	await expect(box.locator(".cm-live-table tr")).toHaveCount(7);
	await dragTo(cell(2, 0), cell(3, 1));
	await choose("Delete row");
	await cell(2, 0).click({ button: "right" });
	await expect(box.locator(".cm-live-table tr")).toHaveCount(5);
	await dragTo(cell(1, 1), cell(1, 2));
	await choose("Insert column to the left");
	await cell(1, 1).click({ button: "right" });
	await expect(box.locator(".cm-live-table th")).toHaveCount(6);
	await dragTo(cell(1, 1), cell(1, 2));
	await choose("Delete column");
	await cell(1, 1).click({ button: "right" });
	await expect(box.locator(".cm-live-table th")).toHaveCount(4);
	await expect.poll(onDisk).toBe(original.replace("| :--- | ---: | :-: | --- |", "| :--- | ---: | ---: | :-: |"));
	// Taking every column at once is not offered.
	await dragTo(cell(1, 0), cell(2, 3));
	await choose("Delete column");
	await cell(1, 0).click({ button: "right" });
	expect(await electronApp!.evaluate(() => (globalThis as unknown as { __menu: string }).__menu)).not.toContain("Delete column");
	await expect.poll(onDisk).toBe(original.replace("| :--- | ---: | :-: | --- |", "| :--- | ---: | ---: | :-: |"));

	// Copying gives the block as a Markdown table of its own, with the header of those columns on top.
	await dragTo(cell(3, 1), cell(4, 2));
	await loomPage.keyboard.press("ControlOrMeta+c");
	const copied = await electronApp!.evaluate(({ clipboard }) => clipboard.readText());
	expect(copied).toBe("| 数量 | 备注 |\n| ---: | ---: |\n| 7 | 粉 |\n| 9 | 紫 |");
	await expect.poll(onDisk).toBe(original.replace("| :--- | ---: | :-: | --- |", "| :--- | ---: | ---: | :-: |"));

	// Delete empties the block's cells and nothing else. Undo brings them back in one step.
	await loomPage.keyboard.press("Delete");
	await expect.poll(onDisk).toBe(`上文\n\n| 名称 | 数量 | 备注 | 价格 |\n| :--- | ---: | ---: | :-: |\n| 苹果 | 3 | 红 | 5 |\n| 梨 | 12 | 黄 | 6 |\n| 桃 |  |  | 8 |\n| 李 |  |  | 4 |\n\n下文\n`);
	await expect(range).toHaveCount(0);
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(onDisk).toBe(original.replace("| :--- | ---: | :-: | --- |", "| :--- | ---: | ---: | :-: |"));

	// Pasting: the copied cells go in with the top left at the cell that is pasted on, to the right and down.
	const base = original.replace("| :--- | ---: | :-: | --- |", "| :--- | ---: | ---: | :-: |");
	await dragTo(cell(1, 0), cell(2, 1));
	await loomPage.keyboard.press("ControlOrMeta+c");
	await cell(3, 2).click();
	await loomPage.keyboard.press("ControlOrMeta+v");
	await expect.poll(onDisk).toBe(base.replace("| 桃 | 7 | 粉 | 8 |", "| 桃 | 7 | 苹果 | 3 |").replace("| 李 | 9 | 紫 | 4 |", "| 李 | 9 | 梨 | 12 |"));
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(onDisk).toBe(base);
	// Past the edge, the table grows: here by a column and a row.
	await cell(4, 3).click();
	await loomPage.keyboard.press("ControlOrMeta+v");
	await expect.poll(onDisk).toBe(`上文\n\n| 名称 | 数量 | 备注 | 价格 |  |\n| :--- | ---: | ---: | :-: | --- |\n| 苹果 | 3 | 红 | 5 |  |\n| 梨 | 12 | 黄 | 6 |  |\n| 桃 | 7 | 粉 | 8 |  |\n| 李 | 9 | 紫 | 苹果 | 3 |\n|  |  |  | 梨 | 12 |\n\n下文\n`);
	await expect(box.locator(".cm-live-table tr")).toHaveCount(6);
	await expect(cell(0, 4)).toBeVisible();
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(onDisk).toBe(base);
	await expect(box.locator(".cm-live-table tr")).toHaveCount(5);
	// Pasted on a block of cells, they go in from its top left.
	await dragTo(cell(3, 1), cell(4, 2));
	await loomPage.keyboard.press("ControlOrMeta+v");
	await expect.poll(onDisk).toBe(base.replace("| 桃 | 7 | 粉 | 8 |", "| 桃 | 苹果 | 3 | 8 |").replace("| 李 | 9 | 紫 | 4 |", "| 李 | 梨 | 12 | 4 |"));
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(onDisk).toBe(base);
	// Text from elsewhere, with tabs and line breaks, is cells too.
	await electronApp!.evaluate(({ clipboard }) => clipboard.writeText("a\tb\nc\td"));
	await cell(1, 0).click();
	await loomPage.keyboard.press("ControlOrMeta+v");
	await expect.poll(onDisk).toBe(base.replace("| 苹果 | 3 |", "| a | b |").replace("| 梨 | 12 |", "| c | d |"));
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(onDisk).toBe(base);
	// A single word pasted into a cell is text at the caret, not a cell.
	await electronApp!.evaluate(({ clipboard }) => clipboard.writeText("新"));
	await cell(1, 0).click();
	await loomPage.keyboard.press("ControlOrMeta+v");
	await expect.poll(onDisk).toBe(base.replace("| 苹果 |", "| 苹果新 |"));
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(onDisk).toBe(base);
	// A single word pasted over a block fills it.
	await dragTo(cell(1, 0), cell(2, 1));
	await loomPage.keyboard.press("ControlOrMeta+v");
	await expect.poll(onDisk).toBe(base.replace("| 苹果 | 3 |", "| 新 | 新 |").replace("| 梨 | 12 |", "| 新 | 新 |"));
	await loomPage.keyboard.press("ControlOrMeta+z");
	await expect.poll(onDisk).toBe(base);

	// Escape ends the pick and puts the caret back in the cell it began in.
	await dragTo(cell(2, 0), cell(3, 1));
	await expect(range).toHaveCount(1);
	await loomPage.keyboard.press("Escape");
	await expect(range).toHaveCount(0);
	await expect(cell(2, 0)).toBeFocused();
	// A click elsewhere ends it as well.
	await dragTo(cell(2, 0), cell(3, 1));
	await cell(4, 3).click();
	await expect(range).toHaveCount(0);
	// A drag that leaves the table picks as far as the edge it left from.
	await dragTo(cell(2, 0), box.locator(".cm-line").filter({ hasText: "下文" }));
	await expect(range).toHaveCount(1);
	const out = (await range.boundingBox())!;
	const bottom = (await cell(4, 0).boundingBox())!;
	expect(Math.abs(out.y + out.height - (bottom.y + bottom.height))).toBeLessThan(2);
});
