import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { ElectronApplication, Page } from "playwright";
import { HTML_PREVIEW_LOAD_TIMEOUT, inPreview } from "./html-preview.ts";
import { expect, launchTestElectron, test } from "./loom.ts";

test("an HTML file opened from the tree can be previewed, edited and saved", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	const file = join((await root())!, "report.html");
	await writeFile(file, '<!doctype html><h1>Original report</h1><style>h1 { color: rgb(20, 60, 100); }</style>');
	await page.locator(".library-sidebar .asset-row").filter({ hasText: "report.html" }).click();

	const toolbar = page.getByRole("toolbar", { name: "HTML view" });
	const favorite = toolbar.getByRole("button", { name: "Add to Favorites" });
	const preview = toolbar.getByRole("button", { name: "Preview mode" });
	const edit = toolbar.getByRole("button", { name: "Edit mode" });
	const guest = page.locator('webview[aria-label="Preview report.html"]');
	await expect(toolbar.getByRole("button")).toHaveCount(2);
	await expect(toolbar.getByRole("button").first()).toHaveAccessibleName("Add to Favorites");
	await expect(edit).toHaveAttribute("aria-pressed", "true");
	await edit.hover();
	await expect(edit).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect.poll(() => inPreview(guest, 'document.querySelector("h1")?.textContent'), {
		timeout: HTML_PREVIEW_LOAD_TIMEOUT,
	}).toBe("Original report");
	await expect.poll(() => inPreview(guest, 'getComputedStyle(document.querySelector("h1")).color')).toBe("rgb(20, 60, 100)");

	await favorite.click();
	await expect(toolbar.getByRole("button").first()).toHaveAccessibleName("Remove from Favorites");
	await edit.click();
	await expect(guest).toHaveCount(0);
	await expect(preview).toHaveAttribute("aria-pressed", "false");
	const source = page.getByRole("textbox", { name: "Edit report.html" });
	await expect(source).toBeFocused();
	await expect(page.locator(".source-editor .cm-editor.cm-focused")).toHaveCSS("outline-style", "none");
	await expect(source).toContainText("<h1>Original report</h1>");
	const updated = '<!doctype html><h1>Updated report</h1><script>document.querySelector("h1").dataset.scriptRan = "yes";</script>';
	await source.press("ControlOrMeta+a");
	await page.keyboard.insertText(updated);
	await preview.click();
	await expect.poll(() => inPreview(guest, 'document.querySelector("h1[data-script-ran=yes]")?.textContent'), {
		timeout: HTML_PREVIEW_LOAD_TIMEOUT,
	}).toBe("Updated report");
	await expect.poll(() => readFile(file, "utf8")).toBe(updated);

	await edit.click();
	await expect(source).toContainText("<h1>Updated report</h1>");
	await source.press("ControlOrMeta+z");
	await source.press("ControlOrMeta+s");
	await expect.poll(() => readFile(file, "utf8")).toContain("<h1>Original report</h1>");
});

test("HTML storage is available by default, isolated by file, and survives restarting Loom", async ({ testRoot, unopenedLibraryRoot: root }) => {
	test.skip(Boolean(process.env.LOOM_CDP_URL?.trim()), "isolated Electron required");
	const userData = join(testRoot, "user-data");
	await mkdir(userData);
	const html = `<!doctype html><output id="record"></output><script>
		try { document.querySelector('#record').textContent = localStorage.getItem('record') ?? 'empty'; }
		catch (error) { document.querySelector('#record').textContent = error.name; }
	</script>`;
	await Promise.all([
		writeFile(join(userData, "last-library.json"), JSON.stringify({ rootPath: root })),
		writeFile(join(userData, "general.json"), JSON.stringify({ language: "en", reopenLastLibrary: true })),
		writeFile(join(root, "practice.html"), html),
		writeFile(join(root, "other.html"), html),
		writeFile(join(root, "embed.md"), "![[practice.html]]"),
	]);
	let app: ElectronApplication | undefined;
	let page: Page;
	const open = (name: string) => page.locator(".asset-list .asset-row").filter({ hasText: name }).click();
	const guest = () => page.locator(".workbench webview");
	const record = () => inPreview(guest(), "document.querySelector('#record')?.textContent");
	async function showRecord(expected: string) {
		await expect.poll(record, { timeout: HTML_PREVIEW_LOAD_TIMEOUT }).toBe(expected);
	}
	try {
		app = await launchTestElectron(userData);
		page = await app.firstWindow();
		await open("practice.html");
		await showRecord("empty");
		await inPreview(guest(), "localStorage.setItem('record', 'one answer')");
		await open("other.html");
		await showRecord("empty");
		await inPreview(guest(), "localStorage.setItem('record', 'another answer')");
		await open("embed.md");
		await showRecord("one answer");

		await app.close();
		app = undefined;
		app = await launchTestElectron(userData);
		page = await app.firstWindow();
		await open("practice.html");
		await showRecord("one answer");
		await open("other.html");
		await showRecord("another answer");
	} finally { await app?.close(); }
});

test("HTML previews require MIDI consent for each preview", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
	await expect.poll(root).toBeTruthy();
	await writeFile(join((await root())!, "practice.html"), "<!doctype html><h1>Piano practice</h1>");
	await electronApp!.evaluate(({ dialog }) => {
		const prompts: string[] = [];
		Reflect.set(dialog, "midiTestPrompts", prompts);
		dialog.showMessageBox = (async (_window, options) => {
			prompts.push(options.message);
			return { response: prompts.length === 1 ? 0 : 1, checkboxChecked: false };
		}) as typeof dialog.showMessageBox;
	});
	const open = () => page.locator(".asset-list .asset-row").filter({ hasText: "practice.html" }).click();
	const guest = page.locator(".html-page-preview webview");
	const prompts = () => electronApp!.evaluate(({ dialog }) => Reflect.get(dialog, "midiTestPrompts") as string[]);
	const request = (sysex: boolean) => inPreview(guest, `navigator.requestMIDIAccess({ sysex: ${sysex} }).then(
		(access) => access.sysexEnabled ? 'SysEx allowed' : 'MIDI allowed', (error) => error.name)`);
	const previewReady = () => expect.poll(() => inPreview(guest, "typeof navigator.requestMIDIAccess"), {
		timeout: HTML_PREVIEW_LOAD_TIMEOUT,
	}).toBe("function");
	await open();
	await previewReady();
	expect(await prompts()).toEqual([]);
	expect(await request(false)).toBe("NotAllowedError");
	expect(await request(true)).toBe("NotAllowedError");
	expect(await prompts()).toEqual(["Allow “practice.html” to use MIDI devices?"]);

	await page.getByRole("button", { name: "Close practice.html", exact: true }).click();
	await open();
	await previewReady();
	expect(await request(false)).toBe("MIDI allowed");
	expect(await request(false)).toBe("MIDI allowed");
	expect(await request(true)).toBe("SysEx allowed");
	expect(await prompts()).toHaveLength(2);
});

test("HTML opens interactively in the workbench with an isolated offline guest", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	let requests = 0;
	const server = createServer((_request, response) => {
		requests++;
		response.writeHead(200, { "Access-Control-Allow-Origin": "*" }).end("Accessible");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	try {
		const root = () => page.evaluate(async () => (await window.loom.getLibrarySnapshot()).rootPath);
		await expect.poll(root).toBeTruthy();
		await writeFile(join((await root())!, "drawing.html"), `<!doctype html>
			<canvas width="20" height="20" style="display:block"></canvas>
			<button id="next">Next drawing</button>
			<button id="check">Check isolation</button>
			<output id="status">Static</output>
			<script>
				const output = document.querySelector("#status");
				const canvas = document.querySelector("canvas");
				const ctx = canvas.getContext("2d");
				requestAnimationFrame(() => {
					ctx.fillStyle = "red";
					ctx.fillRect(0, 0, 20, 20);
					output.textContent = "Drawing ready";
				});
				document.querySelector("#next").addEventListener("click", () => {
					ctx.fillStyle = "blue";
					ctx.fillRect(0, 0, 20, 20);
				});
				canvas.addEventListener("pointermove", () => { canvas.dataset.hovered = "yes"; });
				document.querySelector("#check").addEventListener("click", async () => {
					const popup = window.open("about:blank");
					const network = await fetch("${endpoint}").then(() => "online", () => "blocked");
					output.textContent = [typeof window.loom, typeof window.require, !popup, network].join(" ");
				});
			</script>`);
		await page.locator(".library-sidebar .asset-row").filter({ hasText: "drawing.html" }).click();
		const guest = page.locator('webview[aria-label="Preview drawing.html"]');
		await expect(guest).toBeVisible();
		const output = () => inPreview(guest, 'document.querySelector("output")?.textContent');
		await expect.poll(output, { timeout: HTML_PREVIEW_LOAD_TIMEOUT }).toBe("Drawing ready");
		expect(await electronApp!.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)).toBe(1);

		const src = await guest.getAttribute("src");
		const guestPage = electronApp!.context().pages().find((page) => page.url() === src);
		await guestPage!.mouse.move(15, 15);
		await expect.poll(() => inPreview(guest, 'document.querySelector("canvas").dataset.hovered')).toBe("yes");
		const pixel = () => inPreview(guest, 'Array.from(document.querySelector("canvas").getContext("2d").getImageData(0, 0, 1, 1).data)');
		expect(await pixel()).toEqual([255, 0, 0, 255]);
		await inPreview(guest, 'document.querySelector("#next").click()');
		expect(await pixel()).toEqual([0, 0, 255, 255]);
		await inPreview(guest, 'document.querySelector("#check").click()');
		await expect.poll(output).toBe("undefined undefined true blocked");

		const contentsId = await guest.evaluate((node) => (node as Electron.WebviewTag).getWebContentsId());
		const navigationBlocked = await electronApp!.evaluate(async ({ webContents }, { contentsId, endpoint }) => {
			const contents = webContents.fromId(contentsId);
			if (!contents) throw new Error("HTML preview is missing");
			const blocked = new Promise<boolean>((resolve) => {
				contents.once("will-frame-navigate", (event) => resolve(event.defaultPrevented));
			});
			await contents.executeJavaScript(`setTimeout(() => location.assign(${JSON.stringify(endpoint)}), 0)`);
			return blocked;
		}, { contentsId, endpoint });
		expect(navigationBlocked).toBe(true);

		await page.getByRole("button", { name: "Edit mode" }).click();
		await expect(guest).toHaveCount(0);
		await expect.poll(() => electronApp!.evaluate(({ webContents }, id) => webContents.fromId(id) === undefined, contentsId)).toBe(true);
		expect(requests).toBe(0);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
