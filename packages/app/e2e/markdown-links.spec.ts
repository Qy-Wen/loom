import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test } from "./loom.ts";

async function expectHeadingBelowToolbar(heading: Locator): Promise<void> {
	await expect.poll(() => heading.evaluate((element) => {
		const scrollerTop = element.closest(".cm-scroller")!.getBoundingClientRect().top;
		const toolbarBottom = element.closest(".markdown-workbench")!.querySelector(".document-toolbar")!.getBoundingClientRect().bottom;
		return element.getBoundingClientRect().top - Math.max(scrollerTop, toolbarBottom);
	})).toBeGreaterThanOrEqual(12);
	await expect(heading).toBeInViewport({ ratio: 1 });
}

test("links in Markdown reading mode open the file and offscreen headings, and a missing target is marked as an error", async ({ loomPage, electronApp, unopenedLibraryRoot: root }) => {
	test.skip(!electronApp, "isolated Electron required");
	test.setTimeout(45000);
	await mkdir(join(root, "产品"));
	await writeFile(join(root, "脚本.md"), [
		"[[产品/说明]] 和 [另一篇](产品/说明.md)",
		"",
		"缺失：[[待调研]]",
		"",
		"`[[产品/说明]]`",
		"",
		"[[产品/说明#结尾]]",
		"",
		"[[#页脚]]",
		"",
		...Array.from({ length: 80 }, (_, index) => `填充 ${index}\n`),
		"# 页脚",
		"",
		...Array.from({ length: 40 }, (_, index) => `后续 ${index}\n`),
	].join("\n"));
	await writeFile(join(root, "产品", "说明.md"), [
		"# 说明正文", "", ...Array.from({ length: 80 }, (_, index) => `填充 ${index}\n`),
		"# 结尾", "", ...Array.from({ length: 40 }, (_, index) => `后续 ${index}\n`),
	].join("\n"));
	await electronApp!.evaluate(({ dialog }, path) => {
		const original = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = original;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, root);
	await loomPage.evaluate(() => window.loom.openLibrary());
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath).toBe(root);

	const tree = loomPage.locator(".library-sidebar, aside").first();
	await tree.locator(".asset-row").filter({ hasText: "脚本.md" }).first().click();

	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	const body = loomPage.locator(".cm-content");
	await expect(body.locator("[data-asset-id]")).toHaveCount(3);
	const broken = body.locator(".cm-live-broken");
	await expect(broken).toHaveCount(1);
	await expect(broken).toHaveText("待调研");
	await expect(body.locator(".cm-live-code")).toHaveText("[[产品/说明]]");
	await expect(body.locator(".cm-live-code [data-asset-id]")).toHaveCount(0);

	// A missing target is not followed.
	await broken.click();
	await expect(body.getByRole("heading", { name: "说明正文" })).toHaveCount(0);
	await expect(loomPage.getByRole("tablist", { name: "Open files" }).getByRole("tab", { selected: true })).toHaveAccessibleName("脚本.md");

	// A link to a file opens that file.
	await body.locator("[data-asset-id]").first().click();
	await expect(body.getByRole("heading", { name: "说明正文" })).toBeVisible();

	// Ordinary relative Markdown links use the same click-through as wiki links.
	await tree.locator(".asset-row").filter({ hasText: "脚本.md" }).first().click();
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await body.locator("[data-asset-id]").filter({ hasText: "另一篇" }).click();
	await expect(body.getByRole("heading", { name: "说明正文" })).toBeVisible();

	// A link with an anchor opens the file scrolled to that heading.
	await tree.locator(".asset-row").filter({ hasText: "脚本.md" }).first().click();
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await body.locator("[data-anchor][data-asset-id]").filter({ hasText: "结尾" }).click();
	await expect(body).toHaveAttribute("aria-label", "Edit 说明.md");
	await expectHeadingBelowToolbar(body.getByRole("heading", { name: "结尾" }));

	// A link to a heading of the same file scrolls within it.
	await tree.locator(".asset-row").filter({ hasText: "脚本.md" }).first().click();
	await expect(body.getByRole("heading", { name: "页脚" })).not.toBeInViewport();
	await loomPage.getByRole("button", { name: "Reading mode", exact: true }).click();
	await body.locator("[data-anchor]:not([data-asset-id])").click();
	await expectHeadingBelowToolbar(body.getByRole("heading", { name: "页脚" }));
});

test("jumping to a Markdown heading stays stable while images above it load", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const root = (await rootPath())!;
	const releaseImage = Promise.withResolvers<void>();
	const server = createServer((request, response) => {
		void releaseImage.promise.then(() => {
			const height = request.url === "/first.svg" ? 300 : 480;
			response.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" });
			response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="${height}"><rect width="100%" height="100%" fill="blue"/></svg>`);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const imageHost = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		const filler = "A paragraph between sections.\n\n".repeat(50);
		await writeFile(join(root, "Source.md"), "[[Target#参考图片]]");
		await writeFile(join(root, "Target.md"), `${filler}![First image][first]\n\n![Image above][image]\n\n## 参考图片\n\n![Image below][image]\n\n${filler}[first]: ${imageHost}/first.svg\n[image]: ${imageHost}/image.svg\n`);
		await page.locator(".library-sidebar .asset-row").filter({ hasText: "Source.md" }).click();
		await page.evaluate(() => {
			const recorder = { offsets: [] as (number | null)[], stopped: false };
			Reflect.set(window, "headingFrames", recorder);
			const sample = () => requestAnimationFrame(() => setTimeout(() => {
				if (recorder.stopped) return;
				const content = document.querySelector('.cm-content[aria-label="Edit Target.md"]');
				if (content) {
					const scroller = content.closest(".cm-scroller")!;
					const heading = content.querySelector('[data-heading="参考图片"]');
					recorder.offsets.push(heading ? Math.round(heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top) : null);
				}
				sample();
			}, 0));
			sample();
		});
		await page.locator('[data-anchor="参考图片"]').click();
		const heading = page.getByRole("heading", { name: "参考图片", exact: true });
		await expectHeadingBelowToolbar(heading);
		const image = page.locator('img.cm-live-image[alt="Image below"]');
		await image.evaluate((element) => { Reflect.set(window, "initialHeadingImage", element); });
		releaseImage.resolve();
		await expect.poll(() => page.locator('img.cm-live-image[alt="First image"]').evaluate((element: HTMLImageElement) => element.style.aspectRatio)).toBe("640 / 300");
		await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.style.aspectRatio)).toBe("640 / 480");
		await expectHeadingBelowToolbar(heading);
		const offsets = await page.evaluate(async () => {
			await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
			const recorder = Reflect.get(window, "headingFrames") as { offsets: (number | null)[]; stopped: boolean };
			recorder.stopped = true;
			return recorder.offsets;
		});
		expect(offsets.length).toBeGreaterThan(0);
		expect(offsets.every((offset) => offset !== null && Math.abs(offset - 20) <= 3), JSON.stringify(offsets)).toBe(true);
		expect(await image.evaluate((element) => element === Reflect.get(window, "initialHeadingImage"))).toBe(true);
		await page.locator(".cm-scroller").hover();
		await page.mouse.wheel(0, 500);
		await expect(heading).not.toBeInViewport();
	} finally {
		releaseImage.resolve();
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("full reference links open in the editor, reading mode and tables", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const root = (await rootPath())!;
	await writeFile(join(root, "Reference source.md"), [
		"[Open guide][guide  note] and [Website][web].",
		"",
		"| Guide |",
		"| --- |",
		"| [Open from table][GUIDE NOTE] |",
		"",
		'[Guide Note]: <Guide Page.md#Details> "Guide title"',
		"[web]: https://example.com/",
	].join("\n"));
	await writeFile(join(root, "Guide Page.md"), "# Guide\n\n## Details\n");
	const openSource = () => page.locator(".library-sidebar .asset-row").filter({ hasText: "Reference source.md" }).click();
	await openSource();
	const source = page.getByRole("textbox", { name: "Edit Reference source.md", exact: true });
	const guide = source.locator('[data-asset-id][data-anchor="details"]').filter({ hasText: /^Open guide$/ });
	await expect(guide).toHaveAttribute("title", "Guide title");
	await expect(source.locator('[data-href="https://example.com/"]')).toHaveText("Website");
	await expect(source).toContainText("[Guide Note]:");
	await guide.click();
	await expect(page.getByRole("textbox", { name: "Edit Guide Page.md", exact: true })).toBeVisible();

	const reading = page.getByRole("button", { name: "Reading mode", exact: true });
	await openSource();
	await reading.click();
	await expect(source).not.toContainText("[Guide Note]:");
	await guide.click();
	await expect(page.getByRole("textbox", { name: "Edit Guide Page.md", exact: true })).toBeVisible();

	await openSource();
	await reading.click();
	const tableLink = source.getByRole("link", { name: "Open from table" });
	await expect(tableLink).toHaveAttribute("data-anchor", "details");
	await tableLink.click();
	await expect(page.getByRole("textbox", { name: "Edit Guide Page.md", exact: true })).toBeVisible();
});

test("short reference links and linked reference images work in Markdown", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const root = (await rootPath())!;
	await copyFile(new URL("../../core/tests/fixtures/media/still.png", import.meta.url), join(root, "Reference image.png"));
	await writeFile(join(root, "References.md"), [
		"[Site][] and [SITE]. [Undefined] stays plain.",
		"",
		"![Picture][photo]",
		"",
		"[![Linked image][photo]][site]",
		"",
		"`[Site][]`",
		"",
		"| Site link |",
		"| --- |",
		"| [Site] |",
		"",
		'[photo]: <Reference image.png> "Image title"',
		"[site]: https://example.com/first",
		"[Site]: https://example.com/second",
	].join("\n"));
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "References.md" }).click();
	const editor = page.getByRole("textbox", { name: "Edit References.md", exact: true });
	const href = "https://example.com/first";
	await expect(editor.locator(`span[data-href="${href}"]`)).toHaveText(["Site", "SITE"]);
	await expect(editor.locator(".cm-live-code")).toHaveText("[Site][]");
	await expect(editor).toContainText("[Undefined]");
	await expect(editor.getByRole("link", { name: "Site", exact: true })).toHaveAttribute("href", href);

	const image = editor.getByRole("img", { name: "Picture", exact: true });
	await expect(image).toHaveAttribute("title", "Image title");
	await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
	await page.evaluate(() => {
		window.open = (url) => {
			const { dataset } = document.documentElement;
			dataset.openedHref = String(url);
			dataset.openedLinkCount = String(Number(dataset.openedLinkCount ?? 0) + 1);
			return null;
		};
	});
	const html = page.locator("html");
	const textLink = editor.locator(`span[data-href="${href}"]`).first();
	const linkedImage = editor.getByRole("img", { name: "Linked image", exact: true });
	await textLink.click();
	await expect(html).toHaveAttribute("data-opened-href", href);
	await expect(html).toHaveAttribute("data-opened-link-count", "1");
	await textLink.click({ modifiers: ["Alt"] });
	await expect(editor.locator(".cm-live-hidden").filter({ hasText: "][]" })).toHaveCount(0);
	await expect(html).toHaveAttribute("data-opened-link-count", "1");

	const bounds = (await textLink.boundingBox())!;
	const y = bounds.y + bounds.height / 2;
	await page.mouse.move(bounds.x + 2, y);
	await page.mouse.down();
	await page.mouse.move(bounds.x + bounds.width - 2, y, { steps: 5 });
	await page.mouse.up();
	await expect(html).toHaveAttribute("data-opened-link-count", "1");

	await linkedImage.click();
	await expect(html).toHaveAttribute("data-opened-link-count", "2");
	await editor.getByRole("link", { name: "Site", exact: true }).click();
	await expect(html).toHaveAttribute("data-opened-link-count", "3");
	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect(editor).not.toContainText("[photo]:");
	await linkedImage.click();
	await expect(html).toHaveAttribute("data-opened-link-count", "4");
});

test("a self embed reads and opens like a wiki link", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const root = (await rootPath())!;
	const link = "[[Self#Details|Jump to details]]";
	const filler = "A paragraph between the link and the heading.\n\n".repeat(45);
	await writeFile(join(root, "Self.md"), `!${link}\n\n${link}\n\n${filler}## Details`);
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "Self.md" }).click();
	const editor = page.getByRole("textbox", { name: "Edit Self.md", exact: true });
	const links = editor.locator('.cm-live-wiki[data-asset-id][data-anchor="details"]');
	await expect(links).toHaveText(["Jump to details", "Jump to details"]);
	await page.getByRole("button", { name: "Reading mode", exact: true }).click();
	await expect(links).toHaveText(["Jump to details", "Jump to details"]);
	const heading = editor.locator('[data-heading="details"]');
	await expect(heading).not.toBeInViewport();
	await links.first().click();
	await expect(heading).toBeInViewport();
});

test("file history restores Markdown locations, branches and skips removed files", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const root = (await rootPath())!;
	const filler = "A paragraph between the linked sections.\n\n".repeat(45);
	await writeFile(join(root, "Source.md"), `# Start\n\n${filler}[[Target#Arrival|Go to target]]\n\n${filler}`);
	const targetPath = join(root, "Target.md");
	await writeFile(targetPath, `# Target\n\n${filler}## Arrival\n\n[[#Farther|Go farther]]\n\n${filler}## Farther\n\n${filler}`);
	await writeFile(join(root, "Branch.md"), "# Branch");
	const rows = page.locator(".library-sidebar .asset-row");
	const back = page.getByRole("button", { name: "Back", exact: true });
	const forward = page.getByRole("button", { name: "Forward", exact: true });
	const editor = (file: string) => page.getByRole("textbox", { name: `Edit ${file}.md`, exact: true });
	const sourceLink = editor("Source").locator(".cm-live-wiki").filter({ hasText: "Go to target" });
	const arrival = editor("Target").locator('[data-heading="arrival"]');
	const farther = editor("Target").locator('[data-heading="farther"]');

	await rows.filter({ hasText: "Source.md" }).click();
	await expect(back).toBeDisabled();
	await expect(forward).toBeDisabled();
	const scroller = page.locator(".cm-scroller");
	await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight / 2 - 100; });
	await sourceLink.scrollIntoViewIfNeeded();
	const originalScroll = await scroller.evaluate((element) => element.scrollTop);
	expect(originalScroll).toBeGreaterThan(100);
	await sourceLink.click();
	await expect(arrival).toBeInViewport();
	await editor("Target").locator("[data-anchor]").filter({ hasText: "Go farther" }).click();
	await expect(farther).toBeInViewport();

	await back.click();
	await expect(arrival).toBeInViewport();
	await expect(farther).not.toBeInViewport();
	await back.click();
	await expect(sourceLink).toBeInViewport();
	await expect.poll(async () => Math.abs(await scroller.evaluate((element) => element.scrollTop) - originalScroll)).toBeLessThan(24);
	await expect(back).toBeDisabled();

	const mac = await page.evaluate(() => navigator.userAgent.includes("Mac"));
	// Preserve the scroll position when focusing the editor for the shortcut.
	await editor("Source").evaluate((element) => element.focus({ preventScroll: true }));
	await page.keyboard.press(mac ? "Meta+Alt+ArrowRight" : "Alt+ArrowRight");
	await expect(arrival).toBeInViewport();
	await forward.click();
	await expect(farther).toBeInViewport();
	await expect(forward).toBeDisabled();

	await back.click();
	await rows.filter({ hasText: "Branch.md" }).click();
	await expect(editor("Branch")).toBeVisible();
	await expect(forward).toBeDisabled();
	await rm(targetPath);
	await expect(rows.filter({ hasText: "Target.md" })).toHaveCount(0);
	await back.click();
	await expect(sourceLink).toBeInViewport();
	await expect(sourceLink).toHaveClass(/cm-live-broken/);
	await forward.click();
	await expect(editor("Branch")).toBeVisible();
});

test("file history follows links in the icon preview", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const rootPath = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const root = (await rootPath())!;
	await writeFile(join(root, "First.md"), "[[Second|Next file]]");
	await writeFile(join(root, "Second.md"), "# Destination");
	await page.getByRole("button", { name: "Icons", exact: true }).click();
	await page.locator(".browser-tile").filter({ hasText: "First.md" }).dblclick();
	const preview = page.getByRole("dialog", { name: "File preview" });
	const title = preview.locator(".preview-overlay-title");
	await expect(title).toHaveText("First.md");
	await preview.locator("[data-asset-id]").filter({ hasText: "Next file" }).click();
	await expect(title).toHaveText("Second.md");
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await expect(title).toHaveText("First.md");
	await page.getByRole("button", { name: "Forward", exact: true }).click();
	await expect(title).toHaveText("Second.md");
});
