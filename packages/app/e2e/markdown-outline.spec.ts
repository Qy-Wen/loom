import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./loom.ts";

test("a floating outline stays draggable below the window chrome", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	await page.emulateMedia({ reducedMotion: "reduce" });
	const shell = page.locator(".shell");
	await expect(shell).toBeVisible();
	const root = (await page.evaluate(() => window.loom.getLibrarySnapshot())).rootPath!;
	await writeFile(join(root, "Float.md"), "# Floating outline\n");
	await page.evaluate(() => {
		localStorage.setItem("loom.layout.panels", JSON.stringify({ version: 1, opened: ["outline"], slots: [
			{ id: "outline", tabs: ["outline"], active: "outline", place: { mode: "float", x: 400, y: 0, width: 300, height: 260 }, weight: 1 },
		] }));
	});
	await page.reload();
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "Float.md" }).click();
	const title = page.locator('.work-panel.float[data-panel="outline"] .work-panel-title');
	await expect(title).toBeVisible();
	const chrome = (await page.locator(".window-bar.mac, .window-bar.overlay").first().boundingBox())!;
	const titleTop = async () => (await title.boundingBox())!.y;
	await expect.poll(titleTop).toBeGreaterThanOrEqual(chrome.y + chrome.height);
	const bounds = (await shell.boundingBox())!;
	const dragTitleTo = async (y: number) => {
		await title.hover();
		const titleBox = (await title.boundingBox())!;
		await page.mouse.down();
		try { await page.mouse.move(titleBox.x + titleBox.width / 2, y, { steps: 8 }); }
		finally { await page.mouse.up(); }
	};
	await dragTitleTo(bounds.y + 160);
	await expect.poll(titleTop).toBeGreaterThan(bounds.y + 100);
	await dragTitleTo(bounds.y + 4);
	await expect.poll(titleTop).toBeGreaterThanOrEqual(chrome.y + chrome.height);
	await expect.poll(titleTop).toBeLessThan(bounds.y + 60);
	await title.hover();
});

test("opening and switching to Markdown keeps the current sidebar panel selected", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const folder = (await root())!;
	await Promise.all([
		writeFile(join(folder, "Plain.txt"), "Plain text"),
		writeFile(join(folder, "Note.md"), "# Note heading\n"),
	]);
	const open = (filename: string) => page.locator(".library-sidebar .asset-row").filter({ hasText: filename }).click({ button: "middle" });
	const fileTab = (name: string) => page.getByRole("tab", { name, exact: true });
	const detailTab = page.locator('button[data-tab="details"]');
	const agentTab = page.locator('button[data-tab="agent"]');
	const outlineTab = page.locator('button[data-tab="outline"]');
	const active = /\bactive\b/;

	await open("Plain.txt");
	await detailTab.click();
	await open("Note.md");
	await expect(outlineTab).toBeVisible();
	await expect(detailTab).toHaveClass(active);

	await fileTab("Plain.txt").click();
	await agentTab.click();
	await fileTab("Note.md").click();
	await expect(outlineTab).toBeVisible();
	await expect(agentTab).toHaveClass(active);
	await outlineTab.click();
	await expect(page.getByRole("button", { name: "Note heading", exact: true })).toBeVisible();

	await fileTab("Plain.txt").click();
	await expect(outlineTab).toHaveCount(0);
	await expect(agentTab).toHaveClass(active);
	await fileTab("Note.md").click();
	await expect(outlineTab).toBeVisible();
	await expect(agentTab).toHaveClass(active);
});

test("holding an outline heading keeps the editor focused until the jump", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	await writeFile(join((await root())!, "Focus.md"), "# First heading\n\n## Second heading\n");
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "Focus.md" }).click();
	await page.locator('button[data-tab="outline"]').click();

	const editor = page.getByRole("textbox", { name: "Edit Focus.md" });
	const firstHeading = editor.locator('[data-heading="first heading"]');
	const firstMarker = firstHeading.locator(".cm-live-hidden");
	const outline = page.getByRole("navigation", { name: "Outline" });
	const target = outline.getByRole("button", { name: "Second heading", exact: true });
	await editor.press("ControlOrMeta+Home");
	await expect(firstHeading).toBeVisible();
	await expect(firstMarker).toHaveCount(0);
	await target.hover();
	await page.mouse.down();
	try {
		await expect(editor).toBeFocused();
		await expect(firstMarker).toHaveCount(0);
		await expect(target).not.toHaveAttribute("aria-current", "location");
	} finally {
		await page.mouse.up();
	}
	await expect(editor).toBeFocused();
	await expect(firstMarker).toHaveCount(1);
	await expect(target).toHaveAttribute("aria-current", "location");
	const disclosure = outline.getByRole("button", { name: "Subheadings of First heading" });
	await disclosure.click();
	await expect(disclosure).toHaveAttribute("aria-expanded", "false");
	await expect(editor).toBeFocused();
});

test("the Markdown outline tracks headings across the full document and through edits", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const folder = (await root())!;
	const filler = "A paragraph between sections.\r\n\r\n".repeat(80);
	await Promise.all([
		writeFile(join(folder, "Outline.MD"), [
			"---", "title: Metadata", "---", "", "# **Overview**", "", "### Details", "", "First section", "",
			"```md", "# Code example", "```", "", filler, "Another part", "============", "", "## Details", "", "Second section", "",
		].join("\r\n")),
		writeFile(join(folder, "Empty.md"), "A note with only a paragraph."),
		writeFile(join(folder, "Plain.txt"), "# A plain text line"),
	]);
	const open = (filename: string) => page.locator(".library-sidebar .asset-row").filter({ hasText: filename }).click();
	const outline = page.getByRole("navigation", { name: "Outline" });
	const outlineTab = page.locator('button[data-tab="outline"]');
	await expect(outline).toHaveCount(0);
	await open("Outline.MD");
	await outlineTab.click();
	await expect(outline.getByRole("button", { name: "Overview", exact: true })).toBeVisible();
	await expect(outline.getByRole("button", { name: "Another part", exact: true })).toBeVisible();
	await expect(outline.getByRole("button", { name: /Code example|Metadata/ })).toHaveCount(0);
	const details = outline.getByRole("button", { name: "Details", exact: true });
	await expect(details).toHaveCount(2);
	const branch = outline.getByRole("button", { name: "Subheadings of Overview" });
	await branch.press("Space");
	await expect(branch).toHaveAttribute("aria-expanded", "false");
	await expect(details).toHaveCount(1);
	await branch.press("Space");
	await expect(details).toHaveCount(2);

	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	await details.last().press("Enter");
	const section = (text: string) => page.locator(".cm-line").getByText(text, { exact: true });
	await expect(section("Second section")).toBeInViewport();
	await expect(details.last()).toHaveAttribute("aria-current", "location");
	await details.first().click();
	await expect(section("First section")).toBeInViewport();
	await page.locator(".cm-scroller").evaluate((element) => { element.scrollTop = 0; });
	await expect(outline.locator("[aria-current]")).toHaveCount(0);

	await page.getByRole("button", { name: "Edit mode", exact: true }).click();
	await page.getByRole("button", { name: "Source mode", exact: true }).click();
	const editor = page.getByRole("textbox", { name: "Edit Outline.MD" });
	await editor.press("ControlOrMeta+End");
	await page.keyboard.insertText("\n# New heading\n");
	const newHeading = outline.getByRole("button", { name: "New heading", exact: true });
	await expect(newHeading).toBeVisible();
	await editor.press("ControlOrMeta+z");
	await expect(newHeading).toHaveCount(0);

	await open("Empty.md");
	await expect(outline).toHaveText("No headings in this document.");
	await open("Plain.txt");
	await expect(outline).toHaveCount(0);
	await open("Outline.MD");
	await page.locator('button[data-tab="details"]').press("Enter");
	await expect(outline).toBeHidden();
	await outlineTab.press("Enter");
	await expect(details.first()).toBeVisible();
	await expect(details).toHaveCount(2);

	await page.getByRole("button", { name: "Icons", exact: true }).click();
	const tile = page.locator(".browser-tile").filter({ hasText: "Outline.MD" });
	await tile.click();
	await expect(outline).toHaveCount(0);
	await tile.dblclick();
	await outlineTab.click();
	await expect(outline).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(outline).toHaveCount(0);

	await page.evaluate(() => window.loom.saveGeneralSettings({ language: "zh-CN" }));
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
	await tile.dblclick();
	await outlineTab.click();
	const chineseOutline = page.getByRole("navigation", { name: "大纲" });
	await expect(chineseOutline.getByRole("button", { name: "Overview 的子标题" })).toBeVisible();
});
