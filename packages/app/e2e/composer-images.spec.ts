import { copyFile, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { ElectronApplication } from "playwright";
import { expect, saveChatEndpoint, test } from "./loom.ts";

type ContentPart = { type: string; text?: string; image_url?: { url: string } };
type Request = { messages: { role: string; content: string | ContentPart[] }[] };
const fixture = new URL("../../core/tests/fixtures/media/still.png", import.meta.url);

function reply(response: ServerResponse, text: string, finish = true): void {
	if (!response.headersSent) response.writeHead(200, { "content-type": "text/event-stream" });
	const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "composer", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	response.write(chunk({ content: text }, null));
	if (finish) response.end(chunk({}, "stop") + "data: [DONE]\n\n");
}

async function pasteImage(page: Page, data: string, filename = "clipboard.png"): Promise<void> {
	await page.getByTestId("chat-composer-editor").evaluate((editor, { data, filename }) => {
		const file = new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], filename, { type: "image/png" });
		const transfer = new DataTransfer(); transfer.items.add(file);
		editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
	}, { data, filename });
	await expect(page.getByRole("button", { name: `Remove ${filename}`, exact: true })).toBeVisible();
}

async function pickImage(page: Page, app: ElectronApplication, path: string, source: "library" | "external"): Promise<void> {
	if (source === "library") await page.evaluate((path) => window.loom.importComposerFiles([path]), path);
	await app.evaluate(({ dialog }, path) => {
		const original = dialog.showOpenDialog;
		dialog.showOpenDialog = (async () => {
			dialog.showOpenDialog = original;
			return { canceled: false, filePaths: [path] };
		}) as typeof dialog.showOpenDialog;
	}, path);
	await page.getByRole("button", { name: "Add", exact: true }).click();
	await page.getByRole("menuitem", { name: source === "library" ? "Library file" : "External file", exact: true }).click();
}

function lastUser(request: Request) {
	return request.messages.findLast((message) => message.role === "user")!;
}

for (const source of ["paste", "drop", "library", "external"] as const) {
	test(`composer ${source} sends one image, saves it in history, and clears the draft`, async ({ loomPage, electronApp }) => {
		test.skip(Boolean(process.env.LOOM_CDP_URL?.trim()), "isolated user data and library required");
		const data = (await readFile(fixture)).toString("base64");
		const requests: Request[] = [];
		const server = createServer((request, response) => {
			let body = ""; request.setEncoding("utf8"); request.on("data", (chunk: string) => { body += chunk; });
			request.on("end", () => { requests.push(JSON.parse(body)); reply(response, `COMPOSER_${source}_${requests.length}`); });
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const temp = await mkdtemp(join(tmpdir(), "loom-composer-e2e-"));
		try {
			await expect(loomPage.locator(".shell")).toBeVisible();
			await saveChatEndpoint(loomPage, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, { input: ["text", "image"] });
			const before = await loomPage.evaluate(() => window.loom.listSessions());
			await loomPage.getByRole("button", { name: "New session", exact: true }).click();
			await expect(loomPage.getByRole("button", { name: "New session", exact: true })).toBeEnabled();
			const session = (await loomPage.evaluate(() => window.loom.listSessions())).find((row) => !before.some((old) => old.id === row.id))!;
			const root = (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath!;
			const rootEntries = (await readdir(root)).sort();
			const filename = source === "paste" ? "clipboard.png" : `composer-${source}.png`;
			const composer = loomPage.getByTestId("chat-composer-editor");
			const chips = composer.locator("[data-asset-id]");
			if (source === "paste") {
				await pasteImage(loomPage, data);
				const label = loomPage.locator(".session-draft-images").getByText(filename, { exact: true });
				const verticalClearance = await label.evaluate((element) => {
					const range = document.createRange();
					range.selectNodeContents(element);
					const text = range.getBoundingClientRect();
					const box = element.getBoundingClientRect();
					return Math.min(text.top - box.top, box.bottom - text.bottom);
				});
				expect(verticalClearance).toBeGreaterThanOrEqual(0);
			} else {
				const path = join(source === "library" ? root : temp, filename);
				await copyFile(fixture, path);
				if (source === "drop") {
					await loomPage.evaluate(() => {
						const input = document.createElement("input");
						input.type = "file";
						input.hidden = true;
						input.id = "native-drop-source";
						document.body.append(input);
					});
					await loomPage.locator("#native-drop-source").setInputFiles(path);
					await composer.evaluate((editor) => {
						const input = document.querySelector<HTMLInputElement>("#native-drop-source")!;
						const file = input.files![0]!;
						if (!window.loom.pathForFile(file)) throw new Error("Missing native file path");
						const transfer = new DataTransfer();
						transfer.items.add(file);
						editor.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
						input.remove();
					});
				} else await pickImage(loomPage, electronApp!, path, source);
			}
			await expect(chips).toHaveCount(source === "library" ? 1 : 0);
			if (source !== "library") {
				await expect(loomPage.getByRole("button", { name: `Remove ${filename}`, exact: true })).toBeVisible();
				if (source !== "paste") await rm(join(temp, filename));
			}
			const assetId = source === "library" ? await chips.getAttribute("data-asset-id") : null;
			await expect(loomPage.getByRole("status").filter({ hasText: "does not accept images" })).toHaveCount(0);
			await loomPage.getByTestId("chat-composer-editor").press("Enter");
			await expect(loomPage.getByText(`COMPOSER_${source}_1`, { exact: true }).first()).toBeVisible();
			expect(requests).toHaveLength(1);
			expect(lastUser(requests[0]!).content).toEqual(expect.arrayContaining([
				{ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } },
			]));
			const snapshot = await loomPage.evaluate(() => window.loom.getLibrarySnapshot());
			const content = JSON.stringify(lastUser(requests[0]!).content);
			if (assetId) {
				expect(snapshot.assets.some((asset) => asset.assetId === assetId)).toBe(true);
				expect(content).toContain(`asset_id: ${assetId}`);
			} else {
				expect(snapshot.assets.some((asset) => asset.relativePath.endsWith(filename))).toBe(false);
				expect((await readdir(root)).sort()).toEqual(rootEntries);
				expect(content).not.toContain("asset_id:");
				await expect(loomPage.getByTestId("chat-user-message").first().getByRole("img", { name: filename })).toBeVisible();
			}
			const record = await loomPage.evaluate((id) => window.loom.getSession(id), session.id);
			const user = record.messages.find((message) => message.role === "user")!;
			expect(user.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: "image", url: expect.stringContaining("loom-asset://chat-image/") })]));
			expect(JSON.stringify(user.content)).not.toContain(data);
			await loomPage.getByTestId("chat-composer-editor").fill("plain next turn");
			await loomPage.getByTestId("chat-composer-editor").press("Enter");
			await expect(loomPage.getByText(`COMPOSER_${source}_2`, { exact: true }).first()).toBeVisible();
			expect(JSON.stringify(lastUser(requests[1]!).content)).not.toContain("image_url");
			await loomPage.reload();
			await expect(loomPage.getByText(`COMPOSER_${source}_2`, { exact: true }).first()).toBeVisible();
			expect(requests).toHaveLength(2);
			if (source !== "library") {
				const preview = loomPage.getByTestId("chat-user-message").first().getByRole("img", { name: filename });
				await expect(preview).toBeVisible();
				await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
			}
			if (source === "paste") {
				// An image-only question can be edited and resent after reopening history.
				const bubble = loomPage.getByTestId("chat-user-message").first();
				await bubble.hover();
				await bubble.getByRole("button", { name: "Edit", exact: true }).click();
				await expect(loomPage.locator(".session-inline-edit").getByRole("button", { name: "Remove clipboard.png" })).toBeVisible();
				await loomPage.locator(".session-inline-edit").getByRole("button", { name: "Send", exact: true }).click();
				await expect(loomPage.getByText(`COMPOSER_${source}_3`, { exact: true }).first()).toBeVisible();
				expect(lastUser(requests[2]!).content).toEqual(expect.arrayContaining([{ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } }]));
				const editedBubble = loomPage.getByTestId("chat-user-message").first();
				await editedBubble.hover();
				await editedBubble.getByRole("button", { name: "Edit", exact: true }).click();
				const editor = loomPage.locator(".session-inline-edit");
				await editor.locator(".session-asset-chip-remove").click();
				await expect(editor.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
				await editor.getByRole("textbox", { name: "Edit question", exact: true }).fill("edited without image");
				await editor.getByRole("button", { name: "Send", exact: true }).click();
				await expect(loomPage.getByText(`COMPOSER_${source}_4`, { exact: true })).toBeVisible();
				expect(JSON.stringify(lastUser(requests[3]!).content)).not.toContain("image_url");
				expect(JSON.stringify(lastUser(requests[3]!).content)).not.toContain("<asset_ref>");
			}
		} finally {
			await rm(temp, { recursive: true, force: true });
			server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
}

test("a text-only model receives an omitted-image placeholder for a pasted picture", async ({ loomPage }) => {
	test.skip(Boolean(process.env.LOOM_CDP_URL?.trim()), "isolated user data and library required");
	const data = (await readFile(fixture)).toString("base64");
	const requests: Request[] = [];
	const server = createServer((request, response) => {
		let body = ""; request.setEncoding("utf8"); request.on("data", (chunk: string) => { body += chunk; });
		request.on("end", () => { requests.push(JSON.parse(body)); reply(response, "COMPOSER_TEXT_ONLY"); });
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await saveChatEndpoint(loomPage, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
		await loomPage.getByRole("button", { name: "New session", exact: true }).click();
		await expect(loomPage.getByRole("button", { name: "New session", exact: true })).toBeEnabled();
		await expect(loomPage.getByRole("status").filter({ hasText: "does not accept images" })).toHaveCount(0);
		await pasteImage(loomPage, data);
		await expect(loomPage.getByRole("status").filter({ hasText: "does not accept images" })).toBeVisible();
		await loomPage.getByTestId("chat-composer-editor").press("Enter");
		await expect(loomPage.getByText("COMPOSER_TEXT_ONLY", { exact: true })).toBeVisible();
		await expect(loomPage.getByRole("status").filter({ hasText: "does not accept images" })).toHaveCount(0);
		const content = JSON.stringify(lastUser(requests[0]!).content);
		expect(content).not.toContain("asset_id:");
		expect(content).toContain("image omitted: model does not support images");
		expect(content).not.toContain(data);
	} finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
});

test("a stale main process leaves the pasted image and text in the draft", async ({ loomPage, electronApp }) => {
	test.skip(Boolean(process.env.LOOM_CDP_URL?.trim()), "isolated Electron required");
	await electronApp!.evaluate(({ ipcMain }) => {
		ipcMain.removeHandler("loom:stageComposerAssets");
		ipcMain.handle("loom:stageComposerAssets", () => {});
	});
	const editor = loomPage.getByTestId("chat-composer-editor");
	await editor.fill("Describe this image");
	await pasteImage(loomPage, (await readFile(fixture)).toString("base64"));
	await editor.press("Enter");
	await expect(loomPage.getByText("Restart the app to attach a file.", { exact: true })).toBeVisible();
	await expect(editor).toHaveText("Describe this image");
	await expect(loomPage.getByRole("button", { name: "Remove clipboard.png", exact: true })).toBeVisible();
	await expect(loomPage.getByTestId("chat-user-message")).toHaveCount(0);
});

test("queued images can be taken back to a draft or paused and sent later", async ({ loomPage, electronApp }) => {
	test.skip(Boolean(process.env.LOOM_CDP_URL?.trim()), "isolated user data and library required");
	const data = (await readFile(fixture)).toString("base64");
	const requests: Request[] = [];
	const closed: number[] = [];
	const server = createServer((request, response) => {
		let body = ""; request.setEncoding("utf8"); request.on("data", (chunk: string) => { body += chunk; });
		request.on("end", () => {
			requests.push(JSON.parse(body));
			const turn = requests.length;
			response.once("close", () => { closed.push(turn); });
			reply(response, turn === 1 ? "COMPOSER_WORKING" : "COMPOSER_FOLLOWUP_IMAGE", false);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await saveChatEndpoint(loomPage, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, { input: ["text", "image"] });
		await loomPage.getByRole("button", { name: "New session", exact: true }).click();
		await expect(loomPage.getByRole("button", { name: "New session", exact: true })).toBeEnabled();
		const editor = loomPage.getByTestId("chat-composer-editor");
		await editor.fill("start working");
		await editor.press("Enter");
		await expect(loomPage.getByText("COMPOSER_WORKING", { exact: true })).toBeVisible();
		await pasteImage(loomPage, data);
		await editor.press("Enter");
		const queue = loomPage.getByRole("region", { name: "Queued", exact: true });
		const pastedThumbnail = queue.getByRole("img", { name: "clipboard.png" });
		await expect(pastedThumbnail).toBeVisible();
		await expect.poll(() => pastedThumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
		await expect(pastedThumbnail).toHaveCSS("width", "28px");
		await expect(loomPage.getByRole("button", { name: "Remove clipboard.png", exact: true })).toHaveCount(0);
		await editor.fill("Wait behind the image");
		await editor.press("Enter");
		const waitingItem = queue.getByRole("listitem").filter({ hasText: "Wait behind the image" });
		await expect(waitingItem).toBeVisible();
		await expect(editor).toHaveText("");

		const root = (await loomPage.evaluate(() => window.loom.getLibrarySnapshot())).rootPath!;
		const libraryPath = join(root, "queued-library.png");
		await copyFile(fixture, libraryPath);
		await editor.fill("Edit this one");
		await pickImage(loomPage, electronApp!, libraryPath, "library");
		await expect(editor.locator("[data-asset-id]")).toHaveCount(1);
		await pasteImage(loomPage, data, "recalled.png");
		await editor.press("Enter");
		const libraryItem = queue.getByRole("listitem").filter({ hasText: "Edit this one" });
		const libraryThumbnail = libraryItem.getByRole("img", { name: "queued-library.png" });
		await expect(libraryThumbnail).toBeVisible();
		await expect.poll(() => libraryThumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
		await expect(loomPage.getByRole("button", { name: "Remove recalled.png", exact: true })).toHaveCount(0);
		await editor.fill("Existing draft");
		await pasteImage(loomPage, data, "draft.png");
		await libraryItem.getByRole("button", { name: "Take back to edit" }).click();
		await expect(libraryItem).toHaveCount(0);
		await expect.poll(() => editor.evaluate((element) => Array.from(element.children, (line) => line.firstChild?.textContent?.trim()).slice(0, 3)))
			.toEqual(["Existing draft", "", "Edit this one"]);
		await expect(editor.locator("[data-asset-id]")).toHaveCount(1);
		await expect(loomPage.getByRole("button", { name: "Remove recalled.png", exact: true })).toBeVisible();
		await expect(loomPage.getByRole("button", { name: "Remove draft.png", exact: true })).toBeVisible();
		await expect(pastedThumbnail).toBeVisible();
		await editor.fill("");
		await loomPage.getByRole("button", { name: "Remove recalled.png", exact: true }).click();
		await loomPage.getByRole("button", { name: "Remove draft.png", exact: true }).click();
		await loomPage.getByRole("button", { name: "Stop", exact: true }).click();
		await expect.poll(() => closed).toEqual([1]);
		await expect(loomPage.getByText("Queue paused", { exact: true })).toBeVisible();
		await expect(pastedThumbnail).toBeVisible();
		await loomPage.reload();
		await expect(pastedThumbnail).toBeVisible();
		await editor.fill("Keep this draft while the queue resumes");
		await expect(loomPage.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
		expect(requests).toHaveLength(1);
		await loomPage.getByRole("button", { name: "Resume queue", exact: true }).click();
		await expect(loomPage.getByText("COMPOSER_FOLLOWUP_IMAGE", { exact: true })).toBeVisible();
		await expect(pastedThumbnail).toHaveCount(0);
		await expect(waitingItem).toBeVisible();
		expect(requests).toHaveLength(2);
		expect(lastUser(requests[1]!).content).toEqual(expect.arrayContaining([{ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } }]));
		const preview = loomPage.getByTestId("chat-user-message").getByRole("img", { name: "clipboard.png" });
		await expect(preview).toBeVisible();
		await expect(editor).toHaveText("Keep this draft while the queue resumes");
		await editor.fill("");
		await loomPage.getByRole("button", { name: "Stop", exact: true }).click();
		await expect.poll(() => closed).toEqual([1, 2]);
		await expect(loomPage.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
		await expect(loomPage.getByText("Queue paused", { exact: true })).toBeVisible();
		await expect(waitingItem).toBeVisible();
		await expect(preview).toBeVisible();
	} finally {
		server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
