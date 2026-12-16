import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, saveChatEndpoint, test } from "./loom.ts";

test("assistant citations select referenced lines and keep the current Markdown mode", async ({ loomPage: page, electronApp }) => {
	test.skip(!electronApp, "isolated Electron required");
	const snapshot = () => page.evaluate(() => window.loom.getLibrarySnapshot());
	await expect.poll(async () => (await snapshot()).rootPath).toBeTruthy();
	const root = (await snapshot()).rootPath!;
	const markdownPrefix = ["# Folded section", "", ...Array.from({ length: 70 }, (_, index) => [`Background paragraph ${index}`, ""]).flat()];
	const markdownLine = markdownPrefix.length + 1;
	const markdownQuote = "The cited paragraph starts here.\nThe cited paragraph ends here.";
	const tableLine = markdownLine + 5;
	const tableQuote = "| The cited table row |";
	const textQuote = "This is the cited text line.";
	await Promise.all([
		writeFile(join(root, "report.md"), [...markdownPrefix, markdownQuote, "", "| Table header |", "| --- |", tableQuote, ""].join("\n")),
		writeFile(join(root, "notes.txt"), [...Array(100).fill("Other text"), textQuote].join("\r\n")),
	]);
	await expect.poll(async () => (await snapshot()).assets.filter((asset) => ["report.md", "notes.txt"].includes(asset.filename)).length).toBe(2);
	const assets = (await snapshot()).assets;
	const report = assets.find((asset) => asset.filename === "report.md")!;
	const notes = assets.find((asset) => asset.filename === "notes.txt")!;

	const server = createServer((request, response) => {
		let body = "";
		request.setEncoding("utf8");
		request.on("data", (chunk: string) => { body += chunk; });
		request.on("end", () => {
			const { messages } = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
			const results = messages.filter((message) => message.role === "tool");
			const delta = results.length ? {
				content: results.map(({ content }) => {
					const { offset, referenceLink } = JSON.parse(content) as { offset: number; referenceLink: string };
					return offset === markdownLine
						? referenceLink.replace("[report.md]", `[Lines ${markdownLine}–${markdownLine + 1}]`)
						: referenceLink;
				}).join("\n\n") +
					`\n\n[Open notes](#loom-asset:${notes.assetId})`,
			} : {
				tool_calls: [
					{ assetId: report.assetId, offset: markdownLine, limit: 2 },
					{ assetId: report.assetId, offset: tableLine, limit: 1 },
					{ assetId: notes.assetId, offset: 101, limit: 1 },
				].map((args, index) => ({
					index, id: `read-${index}`, type: "function", function: { name: "read_asset", arguments: JSON.stringify(args) },
				})),
			};
			response.writeHead(200, { "content-type": "text/event-stream" });
			const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "citations", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			response.end(chunk(delta, null) + chunk({}, results.length ? "stop" : "tool_calls") + "data: [DONE]\n\n");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		await saveChatEndpoint(page, `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
		await page.evaluate(() => localStorage.setItem("loom.markdown.defaultFold", "1"));
		await page.getByRole("textbox").fill("Cite the paragraph and the line.");
		await page.getByRole("button", { name: "Send", exact: true }).click();

		const reply = page.getByTestId("chat-assistant-message");
		await reply.getByRole("button", { name: "Open notes", exact: true }).click();
		await expect(page.locator(".text-preview")).toBeVisible();

		const selectedText = () => page.evaluate(() => window.getSelection()?.toString());
		const paragraph = reply.getByRole("button", { name: `report.md · Lines ${markdownLine}–${markdownLine + 1}`, exact: true });
		const table = reply.getByRole("button", { name: `report.md · Line ${tableLine}`, exact: true });
		const markdownEditor = page.locator(".markdown-workbench .cm-editor");
		await paragraph.click();
		await expect(markdownEditor).toHaveClass(/\bcm-markdown-edit\b/);
		await expect(markdownEditor.getByText("The cited paragraph starts here.", { exact: true })).toBeInViewport();
		await expect.poll(selectedText).toBe(markdownQuote);

		await page.locator(".library-sidebar .asset-row").filter({ hasText: "report.md" }).click({ button: "middle" });
		await expect(page.getByRole("tab", { name: "report.md", exact: true })).toHaveAccessibleDescription("Pinned tab");
		await page.getByRole("button", { name: "Reading mode", exact: true }).click();
		await reply.getByRole("button", { name: "Open notes", exact: true }).click();
		await expect(page.locator(".text-preview")).toBeVisible();
		await table.click();
		await expect(markdownEditor).toHaveClass(/\bcm-markdown-read\b/);
		await expect(markdownEditor.getByRole("cell", { name: "The cited table row", exact: true })).toBeInViewport();

		await page.getByRole("button", { name: "Edit mode", exact: true }).click();
		await page.getByRole("button", { name: "Source mode", exact: true }).click();
		await table.click();
		await expect(markdownEditor).toHaveClass(/\bcm-markdown-source\b/);
		await expect(markdownEditor.getByText(tableQuote, { exact: true })).toBeInViewport();
		await expect.poll(selectedText).toBe(tableQuote);

		await reply.getByRole("button", { name: "notes.txt · Line 101", exact: true }).click();
		await expect(page.locator(".cm-content").getByText(textQuote, { exact: true })).toBeInViewport();
		await expect.poll(selectedText).toBe(textQuote);
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
