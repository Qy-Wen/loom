import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { userTextFromContent } from "@loom/agent/attachments";
import { assetRefBlocks, stripInlineAssetRefs } from "@loom/agent/composer-asset";
import { expect, saveChatEndpoint, test } from "./loom.ts";

test("history editing shares skills and attachment inputs with the composer", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const requests: { role: string; content: unknown }[][] = [];
	const server = createServer(async (request, response) => {
		request.setEncoding("utf8");
		let body = "";
		for await (const chunk of request) body += chunk;
		const { messages } = JSON.parse(body) as { messages: (typeof requests)[number] };
		requests.push(messages);
		const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "history-input", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end(chunk({ content: `EDIT_INPUT_REPLY_${requests.length}` }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await saveChatEndpoint(page, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, { input: ["text", "image"] });
		const root = (await page.evaluate(() => window.loom.getLibrarySnapshot())).rootPath!;
		const skill = join(root, ".loom", "agents", "skills", "review-draft");
		await mkdir(skill, { recursive: true });
		await Promise.all([
			writeFile(join(skill, "SKILL.md"), "---\nname: review-draft\ndescription: Review a draft.\n---\nReview the draft.\n"),
			writeFile(join(root, "dragged.txt"), "Dragged reference\n"),
			writeFile(join(root, "picked.txt"), "Picked reference\n"),
			writeFile(join(root, "selection.md"), "quoted passage\n"),
		]);

		const composer = page.getByTestId("chat-composer-editor");
		await composer.fill("Original question");
		await composer.press("Enter");
		await expect(page.getByText("EDIT_INPUT_REPLY_1", { exact: true })).toBeVisible();
		await composer.fill("Separate follow-up draft");
		const message = page.getByTestId("chat-user-message").filter({ hasText: "Original question" });
		await message.hover();
		await message.getByRole("button", { name: "Edit", exact: true }).click();
		const form = page.locator(".session-inline-edit");
		const editor = form.getByRole("textbox", { name: "Edit question", exact: true });
		await editor.fill("/rev");
		const commands = page.getByRole("listbox", { name: "Chat commands" });
		await expect(commands.getByRole("option", { name: "/review-draft Review a draft." })).toBeVisible();
		await editor.press("Escape");
		await expect(commands).toBeHidden();
		await expect(editor).toBeVisible();
		await editor.fill("/");
		await expect(commands.getByRole("option")).toHaveCount(1);
		await editor.press("Enter");
		await expect(editor.locator(".session-skill-chip")).toHaveText("/review-draft");
		await editor.pressSequentially("Revise this");
		expect(requests).toHaveLength(1);

		const row = (name: string) => page.locator(".library-sidebar .asset-row").filter({ hasText: name });
		await row("dragged.txt").dragTo(editor);
		await expect(editor.getByRole("button", { name: "dragged.txt", exact: true })).toBeVisible();
		await electronApp!.evaluate(({ dialog }, path) => {
			dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
		}, join(root, "picked.txt"));
		await form.getByRole("button", { name: "Add", exact: true }).click();
		await page.getByRole("menuitem", { name: "Library file", exact: true }).click();
		await expect(editor.getByRole("button", { name: "picked.txt", exact: true })).toBeVisible();

		const image = (await readFile(new URL("../../core/tests/fixtures/media/still.png", import.meta.url))).toString("base64");
		await editor.evaluate((target, data) => {
			const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
			const transfer = new DataTransfer();
			transfer.items.add(new File([bytes], "pasted.png", { type: "image/png" }));
			target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
		}, image);
		await expect(form.getByRole("button", { name: "Remove pasted.png", exact: true })).toBeVisible();

		await row("selection.md").click();
		const line = page.getByRole("textbox", { name: "Edit selection.md", exact: true }).getByText("quoted passage", { exact: true });
		await line.click({ clickCount: 2, position: { x: 18, y: 10 } });
		await electronApp!.evaluate(({ Menu }) => {
			Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
				this.items.find((item) => item.label === "Add to chat")?.click();
				options?.callback?.();
			};
		});
		await line.click({ button: "right", position: { x: 18, y: 10 } });
		await expect(editor.getByRole("button", { name: "selection.md · Line 1", exact: true })).toBeVisible();
		await expect(editor).toBeFocused();
		await expect(composer).toHaveText("Separate follow-up draft");

		await form.getByRole("button", { name: "Send", exact: true }).click();
		await expect(page.getByText("EDIT_INPUT_REPLY_2", { exact: true })).toBeVisible();
		const content = requests[1].findLast((message) => message.role === "user")!.content;
		const text = userTextFromContent(content);
		expect(text).toContain('Use the skill "review-draft"');
		expect(stripInlineAssetRefs(text)).toContain("Revise this");
		expect(assetRefBlocks(text)).toEqual(expect.arrayContaining([
			expect.objectContaining({ type: "asset_ref", path: "dragged.txt" }),
			expect.objectContaining({ type: "asset_ref", path: "picked.txt" }),
			expect.objectContaining({ type: "text_selection", path: "selection.md", text: "quoted" }),
		]));
		expect(content).toEqual(expect.arrayContaining([{ type: "image_url", image_url: { url: `data:image/png;base64,${image}` } }]));
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("history editing shares composer styling and applies its model only to the submitted branch", async ({ loomPage }, testInfo) => {
	test.skip(Boolean(process.env.LOOM_CDP_URL?.trim()), "isolated library and settings required");
	const requests: Array<{ model: string; reasoning_effort?: string }> = [];
	const server = createServer((request, response) => {
		let body = "";
		request.setEncoding("utf8"); request.on("data", (chunk: string) => { body += chunk; });
		request.on("end", () => {
			const parsed = JSON.parse(body) as { model: string; reasoning_effort?: string };
			requests.push(parsed);
			const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "history-edit", object: "chat.completion.chunk", model: parsed.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.end(chunk({ content: `HISTORY_MODEL_REPLY_${requests.length}` }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await saveChatEndpoint(loomPage, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
		await loomPage.evaluate(async () => {
			const view = await window.loom.getChatSettings();
			const provider = view.config.providers.find((row) => row.id === "e2e-chat");
			if (provider?.kind !== "custom") throw new Error("Missing provider");
			provider.models.push({ ...provider.models[0]!, id: "current" }, { ...provider.models[0]!, id: "edited", reasoning: true });
			provider.models.push(...Array.from({ length: 20 }, (_, index) => ({ ...provider.models[0]!, id: `extra-${index}` })));
			await window.loom.saveChatSettings(view.config);
		});
		await loomPage.getByRole("button", { name: "New session", exact: true }).click();
		await expect(loomPage.getByRole("button", { name: "New session", exact: true })).toBeEnabled();
		await loomPage.getByRole("textbox").fill("HISTORY_MODEL_QUESTION");
		await loomPage.getByRole("textbox").press("Enter");
		await expect(loomPage.getByText("HISTORY_MODEL_REPLY_1", { exact: true })).toBeVisible();
		const source = (await loomPage.evaluate(() => window.loom.listSessions())).find((row) => row.title === "HISTORY_MODEL_QUESTION")!;
		await loomPage.evaluate((id) => window.loom.setSessionModel(id, { provider: "e2e-chat", modelId: "current", thinkingLevel: "off" }), source.id);
		const sourceRecord = await loomPage.evaluate((id) => window.loom.getSession(id), source.id);
		const before = await loomPage.evaluate(() => window.loom.listSessions());
		const openEditor = async () => {
			const bubble = loomPage.getByTestId("chat-user-message").filter({ hasText: "HISTORY_MODEL_QUESTION" });
			await bubble.hover(); await bubble.getByRole("button", { name: "Edit", exact: true }).click();
			await expect(loomPage.locator(".session-inline-edit").getByRole("button", { name: "Conversation model", exact: true })).toHaveText("current (e2e-chat)");
		};
		const selectModel = async () => {
			await loomPage.locator(".session-inline-edit").getByRole("button", { name: "Conversation model", exact: true }).click();
			const bounds = await loomPage.getByRole("menu", { name: "Conversation model", exact: true }).boundingBox();
			const viewport = await loomPage.evaluate(() => ({ width: innerWidth, height: innerHeight }));
			expect(bounds!.y).toBeGreaterThanOrEqual(8);
			expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height - 8);
			await loomPage.getByRole("menuitemradio", { name: "edited (e2e-chat)", exact: true }).hover();
			await loomPage.getByRole("menu", { name: "Thinking level", exact: true }).getByRole("menuitemradio", { name: "High", exact: true }).click();
		};
		await openEditor();
		await selectModel();
		expect((await loomPage.evaluate((id) => window.loom.getSession(id), source.id)).model).toEqual(sourceRecord.model);
		await loomPage.locator(".session-inline-edit").getByRole("button", { name: "Cancel", exact: true }).click();
		expect(await loomPage.evaluate(() => window.loom.listSessions())).toEqual(before);
		await openEditor();
		await selectModel();
		const styles = await loomPage.evaluate(() => [".session-inline-edit form", '.session-follow-up-slot [data-testid="chat-composer"]'].map((selector) => {
			const style = getComputedStyle(document.querySelector(selector)!);
			return Object.fromEntries(["border", "border-radius", "background-color", "box-shadow"].map((key) => [key, style.getPropertyValue(key)]));
		}));
		expect(styles[0]).toEqual(styles[1]);
		await loomPage.screenshot({ path: testInfo.outputPath("history-editor.png") });
		const enableEdited = (enabled: boolean) => loomPage.evaluate(async (enabled) => {
			const view = await window.loom.getChatSettings();
			view.config.providers.find((row) => row.id === "e2e-chat")!.modelEnabled = { edited: enabled };
			await window.loom.saveChatSettings(view.config);
		}, enabled);
		await enableEdited(false);
		await loomPage.getByRole("textbox", { name: "Edit question", exact: true }).fill("EDITED_MODEL_QUESTION");
		await loomPage.locator(".session-inline-edit").getByRole("button", { name: "Send", exact: true }).click();
		await expect(loomPage.locator(".session-inline-edit").getByRole("alert")).toContainText("disabled");
		expect(await loomPage.evaluate(() => window.loom.listSessions())).toEqual(before);
		await enableEdited(true);
		await loomPage.getByRole("textbox", { name: "Edit question", exact: true }).press("Enter");
		await expect(loomPage.getByText("HISTORY_MODEL_REPLY_2", { exact: true })).toBeVisible();
		expect(requests).toHaveLength(2);
		expect(requests[1]).toMatchObject({ model: "edited", reasoning_effort: "high" });
		// The edit replaces the conversation: the branch is the only listed session, under the same title.
		const listed = (await loomPage.evaluate(() => window.loom.listSessions())).filter((row) => row.title === "HISTORY_MODEL_QUESTION");
		expect(listed).toHaveLength(1);
		const branch = listed[0]!;
		expect(branch.id).not.toBe(source.id);
		expect((await loomPage.evaluate((id) => window.loom.getSession(id), branch.id)).model).toEqual({ provider: "e2e-chat", modelId: "edited", thinkingLevel: "high" });
		const retained = await loomPage.evaluate((id) => window.loom.getSession(id), source.id);
		expect(retained.model).toEqual(sourceRecord.model);
		expect(retained.messages).toEqual(sourceRecord.messages);
		await loomPage.reload();
		await expect(loomPage.getByRole("button", { name: "Conversation model", exact: true })).toHaveText("edited (e2e-chat)");
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("sending an edited history message does not flash empty state, ghost tabs, or missing model controls", async ({ loomPage }) => {
	test.skip(Boolean(process.env.LOOM_CDP_URL?.trim()), "isolated library and settings required");
	let count = 0;
	const server = createServer((request, response) => {
		request.resume();
		request.on("end", () => {
			count++;
			const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: `flash-${count}`, object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.end(chunk({ content: `NO_FLASH_REPLY_${count}` }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await saveChatEndpoint(loomPage, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
		await expect.poll(async () => (await loomPage.evaluate(() => window.loom.listSessions())).length).toBeGreaterThan(0);

		await loomPage.getByRole("textbox").fill("FIRST_EDITABLE_QUESTION");
		await loomPage.getByRole("textbox").press("Enter");
		await expect(loomPage.getByText("NO_FLASH_REPLY_1", { exact: true })).toBeVisible({ timeout: 20_000 });
		const strip = loomPage.getByRole("tablist", { name: "Sessions" });
		const tabs = strip.getByRole("tab");
		await expect(tabs).toHaveCount(1);

		const bubble = loomPage.getByTestId("chat-user-message").filter({ hasText: "FIRST_EDITABLE_QUESTION" });
		await bubble.hover();
		await bubble.getByRole("button", { name: "Edit", exact: true }).click();
		const editor = loomPage.getByRole("textbox", { name: "Edit question", exact: true });
		await editor.fill("EDITED_NO_FLASH_QUESTION");

		await loomPage.evaluate(() => {
			const issues: string[] = [];
			const check = () => {
				if (document.querySelector(".chat-empty")) issues.push("empty-state-flashed");
				if (document.querySelectorAll('[data-testid="chat-user-message"]').length === 0) issues.push("user-message-missing");
				const tabButtons = [...document.querySelectorAll<HTMLButtonElement>('.session-tabs [role="tab"]')];
				if (tabButtons.length !== 1) issues.push(`tab-count:${tabButtons.length}`);
				if (tabButtons.some((tab) => tab.textContent?.includes("（分支）"))) issues.push("branch-suffix-tab");
				if (!document.querySelector('.session-follow-up-slot .session-model-select > button')) issues.push("composer-model-missing");
			};
			const observer = new MutationObserver(check);
			observer.observe(document.querySelector(".agent-content")!, { childList: true, subtree: true, attributes: true, characterData: true });
			check();
			(window as unknown as { __editFlashStop?: () => string[] }).__editFlashStop = () => {
				observer.disconnect();
				return issues;
			};
		});

		await editor.press("Enter");
		await expect(loomPage.getByText("NO_FLASH_REPLY_2", { exact: true })).toBeVisible({ timeout: 20_000 });
		const issues = await loomPage.evaluate(() => (window as unknown as { __editFlashStop?: () => string[] }).__editFlashStop?.() ?? []);
		expect(issues).toEqual([]);
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("editing a long history message keeps its editor in the chat viewport", async ({ loomPage }) => {
	test.skip(Boolean(process.env.LOOM_CDP_URL?.trim()), "isolated user data and library required");
	const answer = Array.from({ length: 60 }, (_, index) => `Reply paragraph ${index + 1}.`).join("\n\n");
	const server = createServer((request, response) => {
		request.resume();
		request.on("end", () => {
			const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "edit-scroll", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.end(chunk({ content: answer }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await saveChatEndpoint(loomPage, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
		const question = Array.from({ length: 200 }, (_, index) => `Question line ${index + 1}`).join("\n");
		const composer = loomPage.getByTestId("chat-composer-editor");
		await composer.fill(question);
		await composer.press("Enter");
		const lastParagraph = loomPage.getByText("Reply paragraph 60.", { exact: true });
		await expect(lastParagraph).toBeInViewport();
		await expect(loomPage.getByRole("button", { name: "Stop", exact: true })).toBeHidden();

		const bubble = loomPage.getByTestId("chat-user-message").first();
		const edit = bubble.getByRole("button", { name: "Edit", exact: true });
		await edit.scrollIntoViewIfNeeded();
		await edit.hover();
		await edit.click();

		const editor = loomPage.getByRole("textbox", { name: "Edit question", exact: true });
		await expect(editor).toBeFocused();
		await expect(editor).toBeInViewport({ ratio: 0.75 });
		await expect(lastParagraph).not.toBeInViewport();
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
