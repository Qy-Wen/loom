import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator } from "playwright";
import { expect, test } from "./loom.ts";

function sampleFolderTransition(arrow: Locator, hold = false) {
	return arrow.evaluate((button, hold) => new Promise<{
		height: number; fullHeight: number; inert: boolean; rotating: boolean;
	}>((resolve, reject) => {
		const branch = button.parentElement!.nextElementSibling as HTMLElement;
		const observer = new MutationObserver(() => {
			observer.disconnect();
			const motion = branch.getAnimations().find((animation) =>
				animation instanceof CSSTransition && animation.transitionProperty === "height",
			);
			if (!motion) { reject(new Error("Missing folder height transition")); return; }
			motion.pause();
			motion.currentTime = Number(motion.effect!.getComputedTiming().activeDuration) / 2;
			const rotating = button.getAnimations().some((animation) =>
				animation instanceof CSSTransition && animation.transitionProperty === "transform",
			);
			resolve({ height: branch.getBoundingClientRect().height, fullHeight: branch.scrollHeight, inert: branch.inert, rotating });
			if (!hold) motion.play();
		});
		observer.observe(branch, { attributeFilter: ["data-collapsed"] });
		branch.getBoundingClientRect();
		(button as HTMLButtonElement).click();
	}), hold);
}

test("file tree folders animate in both directions and reopen during a collapse", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated library required");
	const rootPath = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	await mkdir(join((await rootPath())!, "parent", "child"), { recursive: true });
	const folder = loomPage.locator(".asset-list .folder-row").filter({ hasText: /^parent$/ });
	const arrow = folder.locator(".folder-chevron");
	const branch = folder.locator("..").locator(":scope > .folder-children");
	const child = branch.locator(".folder-row");
	await loomPage.emulateMedia({ reducedMotion: "reduce" });
	await expect(arrow).toBeVisible();
	if (await arrow.getAttribute("aria-expanded") === "true") await arrow.click();
	await expect(child).toHaveCount(0);
	await loomPage.emulateMedia({ reducedMotion: "no-preference" });

	const expanded = () => branch.evaluate((branch) => Math.round(branch.getBoundingClientRect().height) === branch.scrollHeight);
	const opening = await sampleFolderTransition(arrow);
	expect(opening.height).toBeGreaterThan(0);
	expect(opening.height).toBeLessThan(opening.fullHeight);
	await expect.poll(expanded).toBe(true);

	const closing = await sampleFolderTransition(arrow, true);
	expect(closing.height).toBeGreaterThan(0);
	expect(closing.height).toBeLessThan(closing.fullHeight);
	expect(closing.inert).toBe(true);
	await expect(child).toHaveCount(1);
	await sampleFolderTransition(arrow);
	await expect(arrow).toHaveAttribute("aria-expanded", "true");
	await expect.poll(expanded).toBe(true);
	await expect(child).toBeVisible();

	await loomPage.emulateMedia({ reducedMotion: "reduce" });
	const animations = await arrow.evaluate(async (button) => {
		const branch = button.parentElement!.nextElementSibling!;
		(button as HTMLButtonElement).click();
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		return branch.getAnimations().length;
	});
	expect(animations).toBe(0);
	await expect(child).toHaveCount(0);
});

test("locating a file scrolls to it after its folder expands", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated library required");
	await loomPage.emulateMedia({ reducedMotion: "no-preference" });
	const snapshot = () => loomPage.evaluate(() => window.loom.getLibrarySnapshot());
	await expect.poll(async () => (await snapshot()).rootPath).toBeTruthy();
	const directory = join((await snapshot()).rootPath!, "parent", "child");
	await mkdir(directory, { recursive: true });
	const names = Array.from({ length: 42 }, (_, index) => `${String(index).padStart(2, "0")}.txt`);
	await Promise.all(names.map((name) => writeFile(join(directory, name), "text")));
	await expect.poll(async () => (await snapshot()).assets.length).toBe(names.length);
	const tree = loomPage.locator(".asset-list");
	const arrow = (name: string) => tree.locator(".folder-row").filter({ hasText: new RegExp(`^${name}$`) }).locator(".folder-chevron");
	for (const folder of ["parent", "child"]) {
		const button = arrow(folder);
		await expect(button).toBeVisible();
		if (await button.getAttribute("aria-expanded") === "false") await button.click();
	}
	const name = names.at(-1)!;
	const file = tree.locator(".asset-row").filter({ hasText: name });
	const tab = loomPage.getByRole("tab", { name, exact: true });
	await file.click({ button: "middle" });
	await expect(tab).toBeVisible();
	await arrow("parent").click();
	await expect(file).toHaveCount(0);
	await tab.dblclick();
	await expect(file).toHaveClass(/selected/);
	await expect(file).toBeInViewport({ ratio: 1 });
});

test("the fixed divider after collapsed favorites stays in place across file display modes", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated library required");
	const rootPath = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	await writeFile(join((await rootPath())!, "favorite.md"), "# Favorite");
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).assets.length).toBe(1);
	await loomPage.evaluate(async () => {
		const { assets } = await window.loom.getLibrarySnapshot();
		await window.loom.setFavorite(assets[0]!.assetId, true);
	});

	const sidebar = loomPage.locator(".library-sidebar");
	const display = sidebar.getByRole("group", { name: "File display", exact: true });
	const divider = sidebar.getByRole("separator", { name: "Resize favorites/tags and file tree", exact: true });
	await expect(sidebar.getByRole("button", { name: "Favorites", exact: true })).toHaveAttribute("aria-expanded", "false");
	await expect(divider).toHaveAttribute("aria-disabled", "true");
	const position = () => divider.evaluate((element) => ({
		y: element.getBoundingClientRect().top,
		heightAbove: element.getAttribute("aria-valuenow"),
	}));
	const listPosition = await position();
	for (const mode of ["Icons", "List"]) {
		await display.getByRole("button", { name: mode, exact: true }).click();
		await expect(divider).toHaveAttribute("aria-disabled", "true");
		await expect.poll(position).toEqual(listPosition);
	}
});

test("shortcut folders align and animate with the file tree in both display modes", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated library required");
	await loomPage.emulateMedia({ reducedMotion: "no-preference" });
	const rootPath = () => loomPage.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(rootPath).toBeTruthy();
	const root = (await rootPath())!;
	await mkdir(join(root, "parent", "child"), { recursive: true });
	await writeFile(join(root, "shortcut.md"), "# Shortcut");
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).assets.length).toBe(1);
	await loomPage.evaluate(async () => {
		const { assets } = await window.loom.getLibrarySnapshot();
		const id = assets[0]!.assetId;
		await window.loom.setFavorite(id, true);
		await window.loom.addAssetTag(id, "Picked");
	});

	const shortcuts = loomPage.locator(".library-shortcuts");
	const columns = (button: Locator) => button.evaluate((element) => ({
		icon: element.querySelector("svg")!.getBoundingClientRect().x,
		text: element.querySelector(".asset-name")!.getBoundingClientRect().x,
	}));
	const expectShortcutAlignment = async () => {
		const files = loomPage.locator(".asset-list");
		const rootFolder = await columns(files.getByRole("button", { name: "parent", exact: true }));
		const childFolder = await columns(files.getByRole("button", { name: "child", exact: true }));
		for (const name of ["Favorites", "Tags"]) {
			expect(await columns(shortcuts.getByRole("button", { name, exact: true }))).toEqual(rootFolder);
		}
		expect(await columns(shortcuts.getByRole("button", { name: "Picked", exact: true }))).toEqual(childFolder);
	};
	const expectShortcutMotion = async (arrow: Locator) => {
		const branch = arrow.locator("xpath=../following-sibling::*[1]");
		await expect.poll(() => branch.evaluate((element) => element.getAnimations().length)).toBe(0);
		const closing = await sampleFolderTransition(arrow);
		expect(closing.height).toBeGreaterThan(0);
		expect(closing.height).toBeLessThan(closing.fullHeight);
		expect(closing.inert).toBe(true);
		expect(closing.rotating).toBe(true);
		await expect(branch.locator(":scope > *")).toHaveCount(0);
		const opening = await sampleFolderTransition(arrow);
		expect(opening.height).toBeGreaterThan(0);
		expect(opening.height).toBeLessThan(opening.fullHeight);
		expect(opening.inert).toBe(false);
		expect(opening.rotating).toBe(true);
	};
	for (const name of ["Favorites", "Tags", "Picked"]) {
		const label = shortcuts.getByRole("button", { name, exact: true });
		const row = shortcuts.locator(".shortcut-folder").filter({ has: loomPage.getByRole("button", { name, exact: true }) });
		const arrow = row.locator(".folder-chevron");
		await expect(label).toHaveAttribute("aria-expanded", "false");
		await label.click();
		await expect(label).toHaveAttribute("aria-expanded", "false");
		await label.dblclick();
		await expect(label).toHaveAttribute("aria-expanded", "true");
		await arrow.click();
		await expect(label).toHaveAttribute("aria-expanded", "false");
		await label.press("Enter");
		await expect(label).toHaveAttribute("aria-expanded", "true");
		await expectShortcutMotion(arrow);
	}
	await expect(shortcuts.locator(".favorites .asset-row")).toHaveCount(1);
	await expect(shortcuts.locator(".library-tags .asset-row")).toHaveCount(1);
	const assetGeometry = (row: Locator) => row.evaluate((element) => {
		const thumbnail = element.querySelector(".asset-thumbnail")!.getBoundingClientRect();
		return { rowHeight: element.getBoundingClientRect().height, width: thumbnail.width, height: thumbnail.height };
	});
	const fileGeometry = await assetGeometry(loomPage.locator(".asset-list .asset-row"));
	for (const selector of [".favorites .asset-row", ".library-tags .asset-row"]) {
		expect(await assetGeometry(shortcuts.locator(selector))).toEqual(fileGeometry);
	}
	await expectShortcutAlignment();
	const hoverBar = async (button: Locator) => {
		await button.hover();
		return button.evaluate((element) => ({
			height: element.getBoundingClientRect().height,
			background: getComputedStyle(element).backgroundColor,
		}));
	};
	const folder = loomPage.locator(".asset-list").getByRole("button", { name: "child", exact: true });
	const tag = shortcuts.getByRole("button", { name: "Picked", exact: true });
	expect(await hoverBar(tag)).toEqual(await hoverBar(folder));

	await loomPage.getByRole("group", { name: "File display", exact: true }).getByRole("button", { name: "Icons", exact: true }).click();
	await expectShortcutMotion(shortcuts.locator(".tags-label .folder-chevron"));
	await expectShortcutAlignment();
});

test("expanding tags that fit resizes the shortcuts pane before a frame can show overflow", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated library required");
	const root = (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath!;
	await writeFile(join(root, "tagged.md"), "# tagged");
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).assets.length).toBe(1);
	await loomPage.evaluate(async () => {
		const { assets } = await window.loom.getLibrarySnapshot();
		await window.loom.addAssetTag(assets[0]!.assetId, "Picked");
	});
	await expect(loomPage.locator(".tags-label")).toBeVisible();
	for (const selector of [".tags-label .folder-chevron", ".library-tags .folder-row .folder-chevron"]) {
		const frames = await loomPage.evaluate(async (selector) => {
			const scroller = document.querySelector<HTMLElement>(".library-shortcuts")!;
			const samples: Array<{ height: number; overflow: number }> = [];
			document.querySelector<HTMLButtonElement>(selector)!.click();
			for (let frame = 0; frame < 6; frame++) {
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
				samples.push({ height: scroller.clientHeight, overflow: scroller.scrollHeight - scroller.clientHeight });
			}
			return samples;
		}, selector);
		expect(frames.every((frame) => frame.height > 0 && frame.overflow <= 1), JSON.stringify(frames)).toBe(true);
	}
});

test("favorites/tags and files scroll independently, resize with bounds, and preserve a content-sized preference", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated library required");
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.listSessions())).length).toBe(1);
	const root = (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath!;
	await Promise.all(Array.from({ length: 40 }, (_, i) => writeFile(join(root, `item-${String(i).padStart(2, "0")}.md`), `# item ${i}`)));
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).assets.length).toBe(40);
	await loomPage.evaluate(async () => {
		const { assets } = await window.loom.getLibrarySnapshot();
		// Favorites must fit in the divider's maximum height (window minus the file area's minimum) so the "fit all content" step
		// below can remove the cue; the tag group only needs to be long enough to overflow once expanded.
		for (const asset of assets.slice(0, 12)) await window.loom.addAssetTag(asset.assetId, "Picked");
		for (const asset of assets.slice(0, 8)) await window.loom.setFavorite(asset.assetId, true);
	});
	const sidebar = loomPage.locator(".library-sidebar");
	const top = sidebar.locator(".library-shortcuts"), files = sidebar.locator(".asset-list");
	const favoritesToggle = top.locator(".favorites-label .folder-chevron");
	const separator = sidebar.getByRole("separator", { name: "Resize favorites/tags and file tree", exact: true });
	const height = async () => Number(await separator.getAttribute("aria-valuenow"));
	const scroll = (area: typeof top) => area.evaluate((element) => element.scrollTop);
	const extent = async () => (await sidebar.locator(".library-scroll-regions").evaluate((element) => element.clientHeight)) - (await sidebar.locator(".library-files-header").boundingBox())!.height - (await separator.boundingBox())!.height;
	const ratio = () => loomPage.evaluate(() => Number(localStorage.getItem("loom.library.shortcutFraction")));
	const moreCue = sidebar.locator(".library-shortcuts-more");
	await expect(separator).toBeVisible();
	await expect(separator).toHaveCSS("height", "12px");
	await expect(moreCue).toHaveCount(0); // Folded headings fit; don't suggest that hidden content exists.
	await favoritesToggle.click();
	await expect.poll(async () => Math.abs(await height() - await extent() * 0.4)).toBeLessThanOrEqual(1);
	await expect(moreCue).toBeVisible();
	await expect(moreCue).toHaveCSS("pointer-events", "none");
	await expect(moreCue).toHaveCSS("height", "30px");
	await expect(moreCue.locator("svg")).toHaveCount(0);
	await expect(separator).toHaveAttribute("data-tooltip", "More favorites/tags below. Scroll down or drag the divider.");
	await expect(separator).toHaveAttribute("aria-description", "More favorites/tags below. Scroll down or drag the divider.");
	await expect(top).toHaveCSS("overflow-y", "auto"); await expect(files).toHaveCSS("overflow-y", "auto");
	await expect(top).toHaveCSS("overscroll-behavior-y", "contain");
	const scrollbarStyle = (area: typeof top) => area.evaluate((element) => {
		const width = getComputedStyle(element, "::-webkit-scrollbar").width;
		const thumb = getComputedStyle(element, "::-webkit-scrollbar-thumb");
		return { width, color: thumb.backgroundColor, visibleWidth: parseFloat(width) - parseFloat(thumb.borderLeftWidth) - parseFloat(thumb.borderRightWidth) };
	});
	const expectedScrollbar = { width: "8px", color: "rgb(196, 198, 200)", visibleWidth: 5 };
	// Measure the idle color with the pointer outside both scrollports.
	await loomPage.mouse.move(600, 20);
	expect(await scrollbarStyle(top)).toEqual(expectedScrollbar);
	expect(await scrollbarStyle(files)).toEqual(expectedScrollbar);
	// The custom scrollbar retains working arrow buttons at both ends.
	const fileScrollport = (await files.boundingBox())!;
	await loomPage.mouse.move(fileScrollport.x + fileScrollport.width - 4, fileScrollport.y + fileScrollport.height - 4);
	await loomPage.mouse.click(fileScrollport.x + fileScrollport.width - 4, fileScrollport.y + fileScrollport.height - 4);
	await expect.poll(() => scroll(files)).toBeGreaterThan(0);
	const afterDown = await scroll(files);
	await loomPage.mouse.move(fileScrollport.x + fileScrollport.width - 4, fileScrollport.y + 4);
	await loomPage.mouse.click(fileScrollport.x + fileScrollport.width - 4, fileScrollport.y + 4);
	await expect.poll(() => scroll(files)).toBeLessThan(afterDown);
	await files.evaluate((element) => { element.scrollTop = 0; });
	// The shortcuts pane is not a root import/drop target.
	expect(await top.evaluate((element) => {
		const transfer = new DataTransfer(); transfer.items.add(new File(["hello"], "drop.txt", { type: "text/plain" }));
		const event = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer });
		element.dispatchEvent(event); return event.defaultPrevented;
	})).toBe(false);
	const topBounds = (await top.boundingBox())!;
	await loomPage.mouse.move(topBounds.x + 60, topBounds.y + 60); await loomPage.mouse.wheel(0, 100);
	await expect.poll(() => scroll(top)).toBeGreaterThan(0); expect(await scroll(files)).toBe(0);
	await loomPage.mouse.move(600, 20);
	expect(await scrollbarStyle(top)).toEqual(expectedScrollbar);
	expect(await scrollbarStyle(files)).toEqual(expectedScrollbar);
	await top.evaluate((element) => { element.scrollTop = element.scrollHeight; });
	await expect(moreCue).toHaveCount(0);
	await expect(separator).not.toHaveClass(/has-more/);
	const bottomedTop = await scroll(top);
	await loomPage.mouse.wheel(0, 300); await loomPage.waitForTimeout(150);
	expect(await scroll(files)).toBe(0); // Wheel at the upper boundary cannot chain into the file tree.
	const filesBounds = (await files.boundingBox())!;
	const heading = sidebar.locator(".library-files-heading");
	const headingBounds = (await heading.boundingBox())!;
	await loomPage.mouse.move(filesBounds.x + 60, filesBounds.y + 80); await loomPage.mouse.wheel(0, 200);
	await expect.poll(() => scroll(files)).toBeGreaterThan(0); expect(await scroll(top)).toBe(bottomedTop);
	expect((await heading.boundingBox())!.y).toBe(headingBounds.y); // File tools stay above their scrollport.
	// Navigating a file only scrolls its own region, not the shortcuts above it.
	await files.locator(".asset-row").filter({ hasText: "item-39.md" }).click();
	expect(await scroll(top)).toBe(bottomedTop);
	const initial = await height();
	const handle = (await separator.boundingBox())!;
	await loomPage.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await loomPage.mouse.down();
	await loomPage.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 50, { steps: 6 }); await loomPage.mouse.up();
	await expect.poll(() => height()).toBe(initial + 50);
	await expect(loomPage.locator("body")).not.toHaveClass(/library-resizing-regions/);
	await separator.press("Home"); expect(await height()).toBe(Number(await separator.getAttribute("aria-valuemin")));
	await separator.press("ArrowDown"); await expect(separator).toHaveAttribute("aria-valuenow", "74");
	await separator.press("End");
	// Fractional layout bounds can round the value and maximum to adjacent integers.
	expect(Math.abs(await height() - Number(await separator.getAttribute("aria-valuemax")))).toBeLessThanOrEqual(1);
	expect((await files.boundingBox())!.height).toBeGreaterThanOrEqual(120);
	await top.evaluate((element) => { element.scrollTop = 0; });
	// Expanding the divider to fit all content removes the cue; shrinking it brings the cue back.
	await expect(moreCue).toHaveCount(0);
	await separator.press("Home"); await expect(moreCue).toBeVisible();
	await separator.dblclick(); await expect.poll(() => ratio()).toBe(0.4);
	await separator.press("ArrowDown"); const preferred = await ratio();
	// Collapsing shortcuts releases space, but expanding restores the preferred cap.
	await favoritesToggle.click();
	await expect.poll(() => height()).toBeLessThan(80); expect(await ratio()).toBe(preferred);
	await expect(moreCue).toHaveCount(0);
	// With nothing to adjust, the divider is inert: no resize cursor, not focusable, and dragging does nothing.
	await expect(separator).toHaveClass(/is-fixed/); await expect(separator).toHaveAttribute("aria-disabled", "true");
	await expect(separator).not.toHaveAttribute("tabindex"); await expect(separator).toHaveCSS("cursor", "default");
	await expect(top.locator(".favorites .asset-row")).toHaveCount(0);
	const folded = await height(), fixedBox = (await separator.boundingBox())!;
	await loomPage.mouse.move(fixedBox.x + fixedBox.width / 2, fixedBox.y + fixedBox.height / 2); await loomPage.mouse.down();
	await expect(loomPage.locator("body")).not.toHaveClass(/library-resizing-regions/);
	await loomPage.mouse.move(fixedBox.x + fixedBox.width / 2, fixedBox.y + fixedBox.height / 2 + 80, { steps: 4 }); await loomPage.mouse.up();
	expect(await height()).toBe(folded); expect(await ratio()).toBe(preferred);
	await favoritesToggle.click();
	await expect.poll(async () => Math.abs(await height() - await extent() * preferred)).toBeLessThanOrEqual(1);
	await expect(moreCue).toBeVisible();
	// Window resize and sidebar hiding do not overwrite the stored preference.
	await electronApp!.evaluate(({ BrowserWindow }) => {
		const window = BrowserWindow.getAllWindows()[0]!; const [width] = window.getSize(); window.setSize(width, 500);
	});
	await expect.poll(async () => Math.abs(await height() - await extent() * preferred)).toBeLessThanOrEqual(1);
	await loomPage.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
	await loomPage.getByRole("button", { name: "Expand sidebar", exact: true }).click();
	expect(await ratio()).toBe(preferred);
	await loomPage.reload(); await favoritesToggle.click();
	await expect.poll(async () => Math.abs(await height() - await extent() * preferred)).toBeLessThanOrEqual(1);
	await top.locator(".tags-label .folder-chevron").click();
	await top.getByRole("button", { name: "Expand tag", exact: true }).click();
	await expect(top.locator(".library-tags .asset-row")).toHaveCount(12);
	await expect.poll(() => top.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
	await top.evaluate((element) => { element.scrollTop = 0; });
	await expect(moreCue).toBeVisible();
	await top.evaluate((element) => { element.scrollTop = element.scrollHeight; });
	await expect(moreCue).toHaveCount(0);
	await top.evaluate((element) => { element.scrollTop = 0; });
	await expect(moreCue).toBeVisible();
	await expect.poll(async () => Math.abs(await height() - await extent() * preferred)).toBeLessThanOrEqual(1);
	expect(await ratio()).toBe(preferred);
	const box = (await separator.boundingBox())!;
	await loomPage.mouse.move(box.x + box.width / 2, box.y + 3); await loomPage.mouse.down();
	await loomPage.evaluate(() => window.dispatchEvent(new Event("blur")));
	await expect(loomPage.locator("body")).not.toHaveClass(/library-resizing-regions/); await loomPage.mouse.up();
});

test("without shortcuts the file heading and tree get all space and root dragover still accepts imports", async ({ loomPage, electronApp }) => {
	test.skip(!electronApp, "isolated library required");
	await expect.poll(async () => (await loomPage.evaluate(() => window.loom.listSessions())).length).toBe(1);
	const sidebar = loomPage.locator(".library-sidebar"), files = sidebar.locator(".asset-list");
	await expect(sidebar.locator(".library-shortcuts, .library-region-handle, .library-shortcuts-more")).toHaveCount(0);
	const region = (await sidebar.locator(".library-scroll-regions").boundingBox())!, tree = (await files.boundingBox())!;
	const header = (await sidebar.locator(".library-files-header").boundingBox())!;
	expect(tree.height + header.height).toBe(region.height);
	// OS-file dragover still targets the root of the lower pane.
	await files.evaluate((element) => {
		const transfer = new DataTransfer(); transfer.items.add(new File(["hello"], "drop.txt", { type: "text/plain" }));
		const event = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer });
		element.dispatchEvent(event);
		if (!event.defaultPrevented) throw new Error("root dragover was not accepted");
	});
});
