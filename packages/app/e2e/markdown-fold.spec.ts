import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./loom.ts";

test("an outside Markdown update preserves folds and applies the default to new sections", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const path = join((await root())!, "External folds.md");
	await writeFile(path, "# Document\n\nOriginal introduction\n\n### Closed\n\nOriginal closed body\n\n### Open\n\nOriginal open body\n\n## Manual\n\nOriginal manual body\n");
	await page.evaluate(() => localStorage.setItem("loom.markdown.defaultFold", "3"));
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "External folds.md" }).click();
	const editor = page.getByRole("textbox", { name: "Edit External folds.md" });
	const toggle = (title: string) => editor.getByRole("button", { name: `Section contents of ${title}`, exact: true });
	await expect(toggle("Closed")).toHaveAttribute("aria-expanded", "false");
	await expect(toggle("Open")).toHaveAttribute("aria-expanded", "false");
	await toggle("Open").click();
	await toggle("Manual").click();
	await expect(toggle("Open")).toHaveAttribute("aria-expanded", "true");
	await expect(toggle("Manual")).toHaveAttribute("aria-expanded", "false");

	await writeFile(path, [
		"# Document", "", "Updated introduction", "",
		"### Open", "", "Updated open body", "",
		"### Closed", "", "Updated closed body", "",
		"### Added", "", "New section body", "",
		"## Manual", "", "Updated manual body", "",
	].join("\n"));
	await expect(editor.getByText("Updated introduction")).toBeVisible();
	await expect(editor.getByText("Updated open body")).toBeVisible();
	for (const title of ["Closed", "Added", "Manual"]) await expect(toggle(title)).toHaveAttribute("aria-expanded", "false");
	await expect(editor.getByText("Updated closed body")).toHaveCount(0);
	await expect(editor.getByText("New section body")).toHaveCount(0);
	await expect(editor.getByText("Updated manual body")).toHaveCount(0);
	await toggle("Closed").click();
	await expect(editor.getByText("Updated closed body")).toBeVisible();
});

test("Markdown section folds respect heading levels and reveal navigation targets", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const path = join((await root())!, "Folds.md");
	await writeFile(path, [
		"# Opening", "", "Introduction", "", "### Detail", "", "Nested paragraph", "",
		"| Column |", "| --- |", "| Value |", "", "```md", "# In a fence", "```", "",
		...Array.from({ length: 150 }, (_, i) => `Filler paragraph ${i}\n`),
		"Last match inside the fold", "", "Next section", "============", "", "Outside paragraph", "", "## Empty",
	].join("\n"));
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "Folds.md" }).click();
	const editor = page.getByRole("textbox", { name: "Edit Folds.md" });
	const toggle = (title: string) => editor.getByRole("button", { name: `Section contents of ${title}`, exact: true });
	const text = (line: string) => editor.getByText(line, { exact: true });
	const parent = toggle("Opening");
	const child = toggle("Detail");

	const arrow = child.locator("svg");
	const arrowCenter = () => arrow.locator("path").evaluate((path) => {
		const { x, y, width, height } = path.getBoundingClientRect();
		return { x: x + width / 2, y: y + height / 2 };
	});
	await expect(arrow).toHaveCSS("opacity", "0");
	await editor.getByRole("heading", { name: "Detail", exact: true }).hover();
	await expect(arrow).toHaveCSS("opacity", "1");
	const collapseCenter = await arrowCenter();
	await page.getByRole("toolbar", { name: "Markdown view" }).hover();
	await expect(arrow).toHaveCSS("opacity", "0");
	await parent.focus();
	await page.keyboard.press("Tab");
	await expect(child).toBeFocused();
	await expect(arrow).toHaveCSS("opacity", "1");
	await child.press("Enter");
	await expect(child).toHaveAttribute("aria-expanded", "false");
	await expect(child).toBeFocused();
	await editor.focus();
	await expect(arrow).toHaveCSS("opacity", "1");
	const expandCenter = await arrowCenter();
	expect(expandCenter.x).toBeCloseTo(collapseCenter.x, 1);
	expect(expandCenter.y).toBeCloseTo(collapseCenter.y, 1);
	await expect(text("…")).toHaveCount(0);
	await expect(text("Introduction")).toBeVisible();
	await expect(text("Nested paragraph")).toHaveCount(0);
	await expect(text("Outside paragraph")).toBeVisible();
	await expect(toggle("Empty")).toHaveCount(0);
	await expect(toggle("In a fence")).toHaveCount(0);

	await parent.click();
	await expect(parent).toHaveAttribute("aria-expanded", "false");
	await expect(child).toHaveCount(0);
	await expect(text("Introduction")).toHaveCount(0);
	await expect(editor.getByRole("heading", { name: "Next section", exact: true })).toHaveCount(1);
	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect(parent).toHaveAttribute("aria-expanded", "false");
	await page.locator('button[data-tab="outline"]').click();
	const outline = page.getByRole("navigation", { name: "Outline" });
	await outline.getByRole("button", { name: "Detail", exact: true }).click();
	await expect(parent).toHaveAttribute("aria-expanded", "true");
	await expect(child).toHaveAttribute("aria-expanded", "false");

	await editor.press("ControlOrMeta+f");
	await page.getByRole("textbox", { name: "Find in document" }).fill("Last match inside the fold");
	await expect(text("Last match inside the fold")).toBeInViewport();

	await page.getByRole("button", { name: "Edit mode", exact: true }).click();
	await page.getByRole("button", { name: "Source mode", exact: true }).click();
	await toggle("Next section").click();
	await expect(text("Outside paragraph")).toHaveCount(0);
	await toggle("Next section").press("Space");
	await expect(text("Outside paragraph")).toBeVisible();

	await toggle("Next section").click();
	await expect(text("Outside paragraph")).toHaveCount(0);
	await text("============").click();
	await editor.press("Home");
	await editor.press("Shift+End");
	await page.keyboard.insertText("Plain text");
	await expect(toggle("Next section")).toHaveCount(0);
	await expect(text("Outside paragraph")).toBeVisible();
});
