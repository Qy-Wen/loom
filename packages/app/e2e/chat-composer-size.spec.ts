import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./loom.ts";

const imageFixture = new URL("../../core/tests/fixtures/media/still.png", import.meta.url);

test("the empty chat editor fits its placeholder and only scrolls after its text reaches the height limit", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const editor = page.getByTestId("chat-composer-editor");
	const dimensions = () => editor.evaluate((element) => ({
		height: element.clientHeight,
		overflow: element.scrollHeight - element.clientHeight,
	}));
	await expect(editor).toHaveAttribute("data-empty", "true");
	const { minHeight, lineAndPadding } = await editor.evaluate((element) => {
		const { minHeight, lineHeight, paddingTop, paddingBottom } = getComputedStyle(element);
		return { minHeight: parseFloat(minHeight), lineAndPadding: parseFloat(lineHeight) + parseFloat(paddingTop) + parseFloat(paddingBottom) };
	});
	expect(minHeight).toBeGreaterThanOrEqual(lineAndPadding);
	await expect.poll(async () => (await dimensions()).overflow).toBe(0);
	const emptyHeight = (await dimensions()).height;
	await editor.click();
	await expect.poll(async () => (await dimensions()).overflow).toBe(0);

	await editor.fill("One line");
	await expect.poll(dimensions).toEqual({ height: emptyHeight, overflow: 0 });
	await editor.press("End");
	await editor.press("Shift+Enter");
	await page.keyboard.insertText("Another line");
	await expect.poll(async () => (await dimensions()).height).toBeGreaterThan(emptyHeight);
	await expect.poll(async () => (await dimensions()).overflow).toBe(0);

	await editor.fill(Array.from({ length: 20 }, (_, index) => `Line ${index + 1}`).join("\n"));
	await expect.poll(async () => (await dimensions()).overflow).toBeGreaterThan(0);
	await editor.fill("");
	await expect(editor).toHaveAttribute("data-empty", "true");
	await expect.poll(dimensions).toEqual({ height: emptyHeight, overflow: 0 });
});

test("newline shortcuts move the caret to the next line of an empty chat editor", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const editor = page.getByTestId("chat-composer-editor");
	const height = () => editor.evaluate((element) => element.clientHeight);
	const emptyHeight = await height();
	for (const shortcut of ["Control+Enter", "Meta+Enter", "Shift+Enter"]) {
		await editor.fill("");
		await editor.press(shortcut);
		await expect.poll(height).toBeGreaterThan(emptyHeight);
		await editor.press("Backspace");
		await expect.poll(height).toBe(emptyHeight);
		await editor.press(shortcut);
		await page.keyboard.insertText("Second line");
		const selected = await editor.evaluate((element) => {
			const range = document.createRange();
			range.selectNodeContents(element);
			const selection = window.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
			return selection?.toString() ?? "";
		});
		expect(selected).toBe("\nSecond line");
		expect(await editor.evaluate((element) => [...element.children].map((line) => line.textContent ?? ""))).toEqual(["", "Second line"]);
	}
});

test("asset and skill chips highlight when selected and keep a caret stop on the left", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const editor = page.getByTestId("chat-composer-editor");
	const imageData = (await readFile(imageFixture)).toString("base64");
	const lineTexts = () => editor.evaluate((element) => [...element.children].map((line) => (
		[...line.childNodes].map((node) => (
			node instanceof HTMLElement && node.contentEditable === "false"
				? "[chip]"
				: node.nodeName === "BR"
					? "<br>"
					: node.textContent ?? ""
		)).join("")
	)));

	// Asset chip placed on line 2 after an empty line 1.
	await editor.click();
	await editor.press("Shift+Enter");
	await editor.evaluate((element, data) => {
		const file = new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], "still.png", { type: "image/png" });
		const transfer = new DataTransfer();
		transfer.items.add(file);
		element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
	}, imageData);
	const assetChip = editor.locator("[data-asset-id]");
	await expect(assetChip).toHaveCount(1);
	await expect.poll(lineTexts).toEqual(["<br>", "[chip]"]);
	const assetBackground = await assetChip.evaluate((chip) => getComputedStyle(chip).backgroundColor);
	await editor.press("Shift+ArrowLeft");
	await expect(assetChip).toHaveAttribute("data-chip-selected", "");
	await expect(assetChip).not.toHaveCSS("background-color", assetBackground);
	await editor.press("ArrowRight");
	await expect(assetChip).toHaveCSS("background-color", assetBackground);

	// One ArrowLeft lands to the left of the chip on line 2; typing inserts there and Backspace leaves no stray <br>.
	await editor.press("ArrowLeft");
	await page.keyboard.type("L");
	await expect.poll(lineTexts).toEqual(["<br>", "L[chip]"]);
	await editor.press("Backspace");
	await expect.poll(lineTexts).toEqual(["<br>", "[chip]"]);

	// Dragging across the chip selects it. Clicking back on the left clears the selection.
	const chipBox = (await assetChip.boundingBox())!;
	const chipMidY = chipBox.y + chipBox.height / 2;
	await page.mouse.move(chipBox.x - 2, chipMidY);
	await page.mouse.down();
	await page.mouse.move(chipBox.x + chipBox.width + 6, chipMidY, { steps: 8 });
	await page.mouse.up();
	await expect(assetChip).toHaveAttribute("data-chip-selected", "");
	await page.mouse.click(chipBox.x - 2, chipMidY);
	await expect(assetChip).toHaveCSS("background-color", assetBackground);
	await page.keyboard.type("C");
	await expect.poll(lineTexts).toEqual(["<br>", "C[chip]"]);
	await editor.press("Backspace");
	await expect.poll(lineTexts).toEqual(["<br>", "[chip]"]);

	// A second ArrowLeft from the left of the chip moves up to line 1; ArrowDown returns to the left of the chip.
	await editor.press("ArrowLeft");
	await editor.press("ArrowDown");
	await page.keyboard.type("D");
	await expect.poll(lineTexts).toEqual(["<br>", "D[chip]"]);
	await editor.press("Backspace");
	await expect.poll(lineTexts).toEqual(["<br>", "[chip]"]);

	// Moving to line 1 and typing there still works; ArrowUp from an empty line below also lands before the leading chip.
	await editor.press("ArrowLeft");
	await page.keyboard.type("Top");
	await expect.poll(lineTexts).toEqual(["Top", "[chip]"]);
	await editor.press("ArrowDown");
	await editor.press("ArrowRight");
	await page.keyboard.type(" tail");
	await editor.press("Shift+Enter");
	await expect.poll(lineTexts).toEqual(["Top", "[chip] tail", "<br>"]);
	await editor.press("ArrowUp");
	await page.keyboard.type("U");
	await expect.poll(lineTexts).toEqual(["Top", "U[chip] tail", "<br>"]);
	await editor.press("Backspace");
	await expect.poll(lineTexts).toEqual(["Top", "[chip] tail", "<br>"]);

	// Line-start shortcut from after a leading chip jumps before the chip; ArrowDown from there moves to the line below.
	await editor.press("ArrowRight");
	await editor.press("ArrowRight");
	await editor.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
	await page.keyboard.type("H");
	await expect.poll(lineTexts).toEqual(["Top", "H[chip] tail", "<br>"]);
	await editor.press("Backspace");
	await expect.poll(lineTexts).toEqual(["Top", "[chip] tail", "<br>"]);
	await editor.press("ArrowDown");
	await page.keyboard.type("B");
	await expect.poll(lineTexts).toEqual(["Top", "[chip] tail", "B"]);

	// Skill chip placed on line 2 after an empty line 1.
	const root = (await page.evaluate(() => window.loom.getLibrarySnapshot())).rootPath!;
	const skillDir = join(root, ".loom", "agents", "skills", "brand-voice");
	await mkdir(skillDir, { recursive: true });
	await writeFile(join(skillDir, "SKILL.md"), "---\nname: brand-voice\ndescription: Tone guide.\n---\nKeep it short.\n");

	await editor.fill("");
	await editor.click();
	await editor.press("Shift+Enter");
	await page.keyboard.type("/brand");
	await expect(page.getByRole("option", { name: /\/brand-voice/ })).toBeVisible();
	await editor.press("Enter");
	const skillChip = editor.locator(".session-skill-chip");
	await expect(skillChip).toHaveCount(1);
	await expect.poll(lineTexts).toEqual(["<br>", "[chip] "]);
	const skillBackground = await skillChip.evaluate((chip) => getComputedStyle(chip).backgroundColor);
	await editor.press("ControlOrMeta+a");
	await expect(skillChip).toHaveAttribute("data-chip-selected", "");
	await expect(skillChip).not.toHaveCSS("background-color", skillBackground);
	await editor.press("ArrowRight");
	await expect(skillChip).toHaveCSS("background-color", skillBackground);

	await editor.press("ArrowLeft");
	await editor.press("ArrowLeft");
	await page.keyboard.type("X");
	await expect.poll(lineTexts).toEqual(["<br>", "X[chip] "]);
	await editor.press("Backspace");
	await expect.poll(lineTexts).toEqual(["<br>", "[chip] "]);
	await editor.press("ArrowLeft");
	await editor.press("ArrowDown");
	await page.keyboard.type("V");
	await expect.poll(lineTexts).toEqual(["<br>", "V[chip] "]);
	await editor.press("Backspace");
	await editor.press("ArrowLeft");
	await page.keyboard.type("First");
	await expect.poll(lineTexts).toEqual(["First", "[chip] "]);

	// ArrowDown from before a skill chip (which has a trailing space) moves to the line below instead of right of the chip.
	await editor.press("ArrowDown");
	await editor.press("ArrowRight");
	await editor.press("ArrowRight");
	await editor.press("Shift+Enter");
	await expect.poll(lineTexts).toEqual(["First", "[chip] ", "<br>"]);
	await editor.press("ArrowUp");
	await editor.press("ArrowDown");
	await page.keyboard.type("Below");
	await expect.poll(lineTexts).toEqual(["First", "[chip] ", "Below"]);
});
