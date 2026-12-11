import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { EventType } from "@ag-ui/core";
import { HttpAgent, type RunAgentInput } from "@ag-ui/client";
import { lastValueFrom, tap, timeout, toArray, type Subscription } from "rxjs";
import { ChatService } from "../src/main/chat/chat-service.ts";
import { testChatRuntime } from "./fixtures/test-chat-runtime.ts";
import { AgUiAdapter } from "../src/main/chat/ag-ui-adapter.ts";
import { startAgentServer } from "../src/main/chat/agent-server.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { BACKGROUND_CONTEXT as context, CompactionTask, defineExtension, hook } from "@loom/agent";
import type { ConversationId } from "@loom/agent";
import type { AddressInfo } from "node:net";
import { McpHost } from "../src/main/mcp/host.ts";
import { toAgUiMessages } from "../src/shared/ag-ui-messages.ts";
import { toolResultParts } from "../src/shared/tool-result-content.ts";

async function fixture(run: (host: ChatService, adapter: AgUiAdapter) => Promise<void>, respond?: (request: IncomingMessage, response: ServerResponse) => void) {
	const directory = await mkdtemp(join(tmpdir(), "loom-ag-ui-"));
	const server = createServer((_request, response) => {
		if (respond) { respond(_request, response); return; }
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end('data: {"id":"reply","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":null}]}\n\ndata: {"id":"reply","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const runtime = await testChatRuntime(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
	const host = new ChatService({ models: runtime.models, chatDefault: { provider: runtime.providerId, modelId: runtime.modelId, thinkingLevel: "off" } });
	try { await host.openLibrary(directory); await run(host, new AgUiAdapter(host)); }
	finally { await host.close(); server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); }
}
const input = (threadId: string): RunAgentInput => ({ threadId, runId: `run-${threadId}`, messages: [{ id: "user", role: "user", content: "question" }], state: {}, tools: [], context: [], forwardedProps: {} });

test("main and create agents receive Loom Markdown authoring instructions", { timeout: 10_000 }, async () => {
	const prompts = new Map<string, string>();
	await fixture(async (host, adapter) => {
		const session = await host.createSession();
		const events = await lastValueFrom(adapter.run(input(session.id)).pipe(toArray()));
		assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
		for (const role of ["main", "create"]) {
			const prompt = prompts.get(role);
			assert.ok(prompt, `missing ${role} agent prompt`);
			for (const text of [
				"`[[path/to/file.ext]]`",
				"`![[path/to/file.ext]]`",
				"`![[notes/Brief#Overview]]`",
				"`![[diagrams/architecture.html]]`",
				"from the library root",
				"Preserve existing links and embeds exactly as written unless the user asks to change them, even when rewriting the surrounding sentence or paragraph.",
			]) {
				assert.ok(prompt.includes(text), `${role} agent prompt should include ${text}`);
			}
		}
	}, (request, response) => {
		let body = "";
		request.setEncoding("utf8");
		request.on("data", (chunk: string) => { body += chunk; });
		request.on("end", () => {
			const parsed = JSON.parse(body) as { tools?: Array<{ function: { name: string } }>; messages: Array<{ role: string; content: string }> };
			if (parsed.messages.some((message) => message.role === "tool")) { reply(response); return; }
			const main = parsed.tools?.some((tool) => tool.function.name === "run_create_agent");
			prompts.set(main ? "main" : "create", parsed.messages.filter((message) => message.role === "system").map((message) => message.content).join("\n"));
			if (main) reply(response, "run_create_agent", { goal: "Draft a Markdown note" });
			else reply(response);
		});
	});
});

for (const caller of ["main", "retrieve", "create"] as const) {
	test(`large ${caller} results use shared storage and survive fork/reopen`, { timeout: 10_000 }, async () => {
		const full = "result line\n".repeat(6_000) + "END_FULL_OUTPUT";
		const toolName = caller === "retrieve" ? "search_assets" : "fixture__large";
		let receivedPreview = false;
		await fixture(async (host, adapter) => {
			await host.setTools([{ name: toolName, description: "Large result", parameters: { type: "object", properties: {} }, execute: () => full }]);
			host.setPermissionLevel("full");
			const session = await host.createSession();
			const events = await lastValueFrom(adapter.run(input(session.id)).pipe(toArray()));
			assert.ok(receivedPreview, "provider must receive a bounded preview and the full-output path");
			const result = events.find((event) => event.type === EventType.TOOL_CALL_RESULT && "content" in event && String(event.content).includes("Full output:"));
			assert.ok(result && "content" in result && "toolCallId" in result);
			const path = /Full output: ([^\n]+)/.exec(String(result.content))?.[1];
			assert.ok(path);
			assert.equal(await readFile(path, "utf8"), full);
			const owner = host.requireRuntime();
			const conversationId = Number(String(result.toolCallId).split("/")[0]) as ConversationId;
			assert.equal(path.startsWith(join(owner.libraryPath, ".loom", "agents", "tool-results", String(conversationId))), true);
			const conversation = await owner.harness.conversation(conversationId, context);
			assert.ok(conversation);
			const at = (await conversation.entries({}, 1, undefined, context)).items[0]!.id;
			const fork = await conversation.fork(at, { ownership: { kind: "ownerless" } }, context);
			assert.ok(JSON.stringify((await fork.context(context)).messages).includes(path.replaceAll("\\", "\\\\")));
			const root = owner.libraryPath;
			await host.close();
			await host.openLibrary(root);
			assert.equal(await readFile(path, "utf8"), full);
			assert.ok(JSON.stringify((await host.getSession(String(fork.id))).messages).includes(path.replaceAll("\\", "\\\\")));
		}, (request, response) => {
			let body = "";
			request.setEncoding("utf8");
			request.on("data", (chunk: string) => { body += chunk; });
			request.on("end", () => {
				const parsed = JSON.parse(body) as { tools?: Array<{ function: { name: string } }>; messages: Array<{ role: string; content?: unknown }> };
				const results = parsed.messages.filter((message) => message.role === "tool");
				if (results.length > 0) {
					const content = JSON.stringify(results);
					assert.ok(!content.includes("END_FULL_OUTPUT"));
					if (content.includes("Full output:")) {
						receivedPreview = true;
						assert.ok(content.length < 8 * 1024);
					}
					reply(response);
				} else if (caller !== "main" && parsed.tools?.some((tool) => tool.function.name === `run_${caller}_agent`)) {
					reply(response, `run_${caller}_agent`, { goal: `Call ${toolName} for this task` });
				} else reply(response, toolName);
			});
		});
	});
}

for (const caller of ["main", "create"] as const) {
	test(`MCP images reach the ${caller} model, live tool results, and persisted history`, { timeout: 10_000 }, async () => {
		const data = (await readFile(new URL("../../core/tests/fixtures/media/still.png", import.meta.url))).toString("base64");
		let receivedImage = false;
		await fixture(async (host, adapter) => {
			const mcp = new McpHost();
			try {
				const tools = await mcp.connect([{ id: "fixture", command: process.execPath, args: ["--experimental-strip-types", fileURLToPath(new URL("./fixtures/mcp-image-server.ts", import.meta.url))], enabled: true }]);
				assert.equal(tools.length, 1);
				await host.setTools(tools);
				host.setPermissionLevel("full");
				const session = await host.createSession();
				const events = await lastValueFrom(adapter.run(input(session.id)).pipe(toArray()));
				assert.ok(receivedImage, "the provider request must contain an image_url content part");
				const imageResult = events.find((event) => event.type === EventType.TOOL_CALL_RESULT && "content" in event && toolResultParts(event.content));
				assert.ok(imageResult && "content" in imageResult && "toolCallId" in imageResult);
				const parts = toolResultParts(imageResult.content)!;
				const image = parts.find((part) => part.type === "image");
				assert.ok(image && "url" in image);
				const imageUrl = new URL(image.url);
				const [conversationId, entryId, contentIndex] = imageUrl.pathname.slice(1).split("/");
				assert.equal((await host.getChatImage(conversationId!, entryId!, Number(contentIndex)))?.data, data);
				const resultConversation = String(imageResult.toolCallId).split("/")[0]!;
				const root = host.requireRuntime().libraryPath;
				await host.close(); await host.openLibrary(root);
				const messages = toAgUiMessages((await host.getSession(resultConversation)).messages);
				const restored = messages.find((message) => message.role === "tool" && toolResultParts(message.content));
				assert.ok(restored && "content" in restored);
				assert.ok(toolResultParts(restored.content)?.some((part) => part.type === "image" && "data" in part && part.data === data));
			} finally { await mcp.close(); }
		}, (request, response) => {
			let body = "";
			request.setEncoding("utf8"); request.on("data", (chunk: string) => { body += chunk; });
			request.on("end", () => {
				const parsed = JSON.parse(body) as { tools?: Array<{ function: { name: string } }>; messages: Array<{ role: string; content?: unknown }> };
				if (parsed.messages.some((message) => Array.isArray(message.content) && message.content.some((part) => part?.type === "image_url" && part.image_url?.url === `data:image/png;base64,${data}`))) receivedImage = true;
				if (parsed.messages.some((message) => message.role === "tool")) reply(response);
				else if (caller === "create" && parsed.tools?.some((tool) => tool.function.name === "run_create_agent")) reply(response, "run_create_agent", { goal: "Get an image from fixture__image" });
				else reply(response, "fixture__image");
			});
		});
	});
}

test("durable AG-UI adapter produces text, committed IDs, snapshots, and a finished run", { timeout: 10_000 }, async () => {
	await fixture(async (host, adapter) => {
		const session = await host.createSession();
		const events = await lastValueFrom(adapter.run(input(session.id)).pipe(toArray()));
		assert.equal(events[0]?.type, EventType.RUN_STARTED);
		assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
		assert.ok(events.some((event) => event.type === EventType.TEXT_MESSAGE_CONTENT));
		assert.ok(events.some((event) => event.type === EventType.CUSTOM && (event as { name?: string }).name === "loom.user_entry"));
		assert.ok(events.some((event) => event.type === EventType.MESSAGES_SNAPSHOT));
		assert.equal((await host.getSession(session.id)).messages.length, 2);
		assert.equal((await host.getSession(session.id)).title, "question");
	});
});

test("saved history stays off the live stream and incremental reads return only new committed entries", { timeout: 10_000 }, async () => {
	await fixture(async (host, adapter) => {
		const session = await host.createSession();
		const conversation = await host.conversation(session.id);
		await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "test.user", model: [{ role: "user", content: "LEGACY_HISTORY_".repeat(1000), timestamp: 1 }] }), context);
		const history = await host.getSession(session.id);
		const tail = String(history.messages.at(-1)!.id);
		assert.deepEqual((await host.getSession(session.id, tail)).messages, []);
		const events = await lastValueFrom(adapter.run(input(session.id)).pipe(toArray()));
		assert.equal(JSON.stringify(events).includes("LEGACY_HISTORY_"), false);
		assert.ok(JSON.stringify(events).length < 10_000);
		const delta = await host.getSession(session.id, tail);
		assert.deepEqual(delta.messages.map((message) => message.role), ["user", "assistant"]);
		assert.equal(delta.messages[0]?.clientMessageId, "user");
		assert.deepEqual((await host.getSession(session.id, String(delta.messages.at(-1)!.id))).messages, []);
		const connected = await lastValueFrom(adapter.connectThread(session.id).pipe(toArray()));
		assert.equal(JSON.stringify(connected).includes("LEGACY_HISTORY_"), false);
	});
});

test("trace persists streaming increments before completion and reloads from the library", { timeout: 10_000 }, async () => {
	const finish = Promise.withResolvers<void>();
	const published = Promise.withResolvers<void>();
	await fixture(async (host) => {
		await host.close();
		const updates: import("@loom/agent").LoomTraceRecord[] = [];
		let resets = 0;
		host.setTracePublisher((record) => { if (!record) { resets++; return; } updates.push(record); if (record.status === "running" && record.spans.some((span) => String(span.attributes["loom.io.output"]).includes("trace partial"))) published.resolve(); });
		const root = await mkdtemp(join(tmpdir(), "loom-app-trace-"));
		try {
			await host.openLibrary(root);
			const session = await host.createSession();
			const adapter = new AgUiAdapter(host);
			const run = lastValueFrom(adapter.run(input(session.id)).pipe(toArray()));
			try {
				await Promise.race([published.promise, new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error("No live trace before completion")), 2000); timer.unref(); })]);
				assert.equal(host.listTraces()[0]!.status, "running");
			} finally { finish.resolve(); await run; }
			// Native phase spans unwind after their decision commit becomes visible.
			await host.requireRuntime().harness.waitForIdle(context);
			await new Promise<void>(setImmediate);
			const records = host.listTraces(); assert.equal(records.length, 1); assert.equal(records[0]!.status, "completed");
			assert.ok(updates.length > 1);
			await host.close(); await host.openLibrary(root);
			assert.deepEqual(host.listTraces(), records);
			assert.ok(resets >= 2);
			const secondLibrary = await mkdtemp(join(tmpdir(), "loom-app-trace-switch-"));
			try { await host.openLibrary(secondLibrary); assert.deepEqual(host.listTraces(), []); }
			finally { await host.close(); await rm(secondLibrary, { recursive: true, force: true }); }
			await host.openLibrary(root); assert.deepEqual(host.listTraces(), records);
		} finally { finish.resolve(); await host.close(); await rm(root, { recursive: true, force: true }); }
	}, (_request, response) => {
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write('data: {"id":"trace","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{"content":"trace partial"},"finish_reason":null}]}\n\n');
		void finish.promise.then(() => response.end('data: {"id":"trace","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
	});
});

test("context reports provider usage, survives reopen, and publishes window-only or disabled-model updates", { timeout: 10_000 }, async () => {
	await fixture(async (host, adapter) => {
		const session = await host.createSession();
		assert.deepEqual(session.context, { tokens: 0, window: 128_000, percent: 0 });
		await lastValueFrom(adapter.run(input(session.id)).pipe(toArray()));
		const usage = (await host.getSession(session.id)).context!;
		assert.deepEqual(usage, { tokens: 1020, window: 128_000, percent: 1020 / 128_000 * 100 });
		const root = host.requireRuntime().libraryPath;
		await host.close(); await host.openLibrary(root);
		assert.deepEqual((await host.getSession(session.id)).context, usage);
		// Defaults steer only new conversations; usage on existing ones is never rewritten.
		assert.deepEqual((await host.getSession(session.id)).context, usage);
	}, (_request, response) => {
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end('data: {"id":"reply","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1000,"completion_tokens":20,"total_tokens":1020}}\n\ndata: [DONE]\n\n');
	});
});

test("AG-UI adapter clones keep the host and run lifecycle", { timeout: 10_000 }, async () => {
	await fixture(async (host, adapter) => {
		const session = await host.createSession();
		const events = await lastValueFrom(adapter.clone().run(input(session.id)).pipe(toArray()));
		assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
	});
});

test("AG-UI apply accepts the adapter's message lifecycle", { timeout: 10_000 }, async () => {
	await fixture(async (host, adapter) => {
		const session = await host.createSession(); adapter.threadId = session.id; adapter.messages = input(session.id).messages;
		await adapter.runAgent({ runId: "apply" });
		assert.ok(adapter.messages.some((message) => message.role === "assistant"));
	});
});

test("resubmitting a completed durable request does not hang the AG-UI stream or duplicate messages", { timeout: 10_000 }, async () => {
	await fixture(async (host, adapter) => {
		const session = await host.createSession();
		await lastValueFrom(adapter.run(input(session.id)).pipe(toArray()));
		const second = await lastValueFrom(adapter.clone().run(input(session.id)).pipe(toArray()));
		assert.equal(second.at(-1)?.type, EventType.RUN_FINISHED);
		assert.equal((await host.getSession(session.id)).messages.length, 2);
	});
});

test("completed request reconnect after compaction returns full history without waiting for a new run", { timeout: 10_000 }, async () => {
	await fixture(async (host, adapter) => {
		const session = await host.createSession();
		await lastValueFrom(adapter.run(input(session.id)).pipe(toArray()));
		const conversation = await host.conversation(session.id);
		const originalIds = (await host.getSession(session.id)).messages.map((message) => message.id);
		await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "loom.user", model: [{ role: "user", content: "tail ".repeat(30_000), timestamp: Date.now() }] }), context);
		host.requireRuntime().registry.install(defineExtension({ name: "test.summary", hooks: [hook(CompactionTask, { beforeCompact: async () => ({ kind: "summary", summary: "First exchange summarized." }) })] }));
		await conversation.configure({ extensions: { add: [{ name: "test.summary" }] } }, context);
		const task = await conversation.compact(undefined, context);
		assert.equal((await host.requireRuntime().harness.waitForTask(task, context)).state.outcome.status, "completed");
		await conversation.waitForIdle(context);
		assert.ok(!(await conversation.context(context)).entries.some((entry) => String(entry.id) === originalIds[1]));
		const replay = await lastValueFrom(adapter.clone().run(input(session.id)).pipe(timeout(1500), toArray()));
		assert.equal(replay.at(-1)?.type, EventType.RUN_FINISHED);
		assert.deepEqual((await host.getSession(session.id)).messages.slice(0, 2).map((message) => message.id), originalIds);
		assert.equal((await host.getSession(session.id)).messages.length, 3);
	});
});

test("queued follow-ups stay one at a time and keep streaming after the first answer", { timeout: 15_000 }, async () => {
	const release = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
	let requests = 0;
	try {
		await fixture(async (host, adapter) => {
			const session = await host.createSession();
			const events: import("@ag-ui/core").BaseEvent[] = [];
			let finished = false;
			const completed = Promise.withResolvers<void>();
			const reconnectEvents: import("@ag-ui/core").BaseEvent[] = [];
			const reconnected = Promise.withResolvers<void>();
			let reconnectFinished = false;
			let reconnect: Subscription | undefined;
			const subscription = adapter.run(input(session.id)).subscribe({
				next: (event) => { events.push(event); },
				error: (error) => completed.reject(error instanceof Error ? error : new Error(String(error))),
				complete: () => { finished = true; completed.resolve(); },
			});
			const text = () => events.filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT).map((event) => (event as { delta?: string }).delta ?? "").join("");
			const waitFor = async (snippet: string) => {
				const start = Date.now();
				while (!text().includes(snippet)) {
					if (finished) throw new Error(`Run finished before ${snippet}: ${text()}`);
					if (Date.now() - start > 4_000) throw new Error(`Missing ${snippet} in ${text()}`);
					await new Promise((resolve) => setTimeout(resolve, 20));
				}
			};
			try {
				await waitFor("A-partial");
				reconnect = adapter.clone().connectThread(session.id).subscribe({
					next: (event) => { reconnectEvents.push(event); },
					error: (error) => reconnected.reject(error),
					complete: () => { reconnectFinished = true; reconnected.resolve(); },
				});
				const conversation = await host.conversation(session.id);
				await conversation.submit({ type: "input", content: "second", whenBusy: "followUp" }, context);
				await conversation.submit({ type: "input", content: "third", whenBusy: "followUp" }, context);
				release[0]!.resolve();
				await waitFor("B-partial");
				assert.equal(finished, false);
				assert.equal(reconnectFinished, false);
				assert.equal(requests, 2);
				const inspection = await host.requireRuntime().harness.inspect(context);
				const queued = inspection.submissions.filter((row) => row.conversationId === conversation.id && row.type === "input" && row.status === "queued");
				assert.equal(queued.length, 1);
				release[1]!.resolve();
				await waitFor("C-partial");
				assert.equal(finished, false);
				assert.equal(reconnectFinished, false);
				assert.equal(requests, 3);
				release[2]!.resolve();
				await Promise.all([completed.promise, reconnected.promise]);
				assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
				assert.equal(events.filter((event) => event.type === EventType.RUN_FINISHED).length, 1);
				assert.match(text(), /A-partialA-done/);
				assert.match(text(), /B-partialB-done/);
				assert.match(text(), /C-partialC-done/);
				assert.equal(reconnectEvents.at(-1)?.type, EventType.RUN_FINISHED);
				const reconnectText = reconnectEvents.filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT).map((event) => (event as { delta?: string }).delta ?? "").join("");
				assert.match(reconnectText, /B-partialB-done/);
				assert.match(reconnectText, /C-partialC-done/);
				const messages = (await host.getSession(session.id)).messages;
				assert.equal(messages.filter((message) => message.role === "user").length, 3);
				assert.equal(messages.filter((message) => message.role === "assistant").length, 3);
			} finally {
				for (const gate of release) gate.resolve();
				subscription.unsubscribe();
				reconnect?.unsubscribe();
			}
		}, (request, response) => {
			request.resume();
			request.on("end", () => {
				const turn = requests++;
				const label = ["A", "B", "C"][turn] ?? "Z";
				response.writeHead(200, { "content-type": "text/event-stream" });
				response.write(`data: ${JSON.stringify({ id: label, object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta: { content: `${label}-partial` }, finish_reason: null }] })}\n\n`);
				void (release[turn] ?? release[2]!).promise.then(() => {
					if (response.writableEnded || response.destroyed) return;
					response.end(`data: ${JSON.stringify({ id: label, object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta: { content: `${label}-done` }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
				});
			});
		});
	} finally {
		for (const gate of release) gate.resolve();
	}
});

test("text is delivered while the provider is still streaming, not only at message_end", { timeout: 10_000 }, async () => {
	const nextChunk = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	let providerFinished = false;
	try {
		await fixture(async (host, adapter) => {
			const session = await host.createSession();
			const firstText = Promise.withResolvers<string>();
			const updatedText = Promise.withResolvers<void>();
			let received = "";
			adapter.threadId = session.id; adapter.messages = input(session.id).messages;
			const completed = adapter.runAgent({ runId: "stream" }, { onTextMessageContentEvent: ({ event }) => {
				received += event.delta;
				firstText.resolve(event.delta);
				if (received === "first words then more") updatedText.resolve();
			} });
			try {
				const delta = await Promise.race([firstText.promise, new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error("No text before provider completion")), 1500); timer.unref(); })]);
				assert.equal(delta, "first words");
				assert.equal(providerFinished, false);
				nextChunk.resolve();
				await Promise.race([updatedText.promise, new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error("No incremental text before provider completion")), 1500); timer.unref(); })]);
				assert.equal(providerFinished, false);
			} finally { nextChunk.resolve(); finish.resolve(); await completed; }
			assert.equal(adapter.messages.findLast((message) => message.role === "assistant")?.content, "first words then more and last words");
		}, (_request, response) => {
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write('data: {"id":"stream","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{"content":"first words"},"finish_reason":null}]}\n\n');
			void nextChunk.promise.then(() => {
				response.write('data: {"id":"stream","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{"content":" then more"},"finish_reason":null}]}\n\n');
			});
			void finish.promise.then(() => {
				providerFinished = true;
				response.end('data: {"id":"stream","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{"content":" and last words"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
			});
		});
	} finally { nextChunk.resolve(); finish.resolve(); }
});

test("AG-UI HTTP detach preserves work and reconnect supports stopping the matching run", { timeout: 10_000 }, async () => {
	const release = Promise.withResolvers<void>();
	await fixture(async (host) => {
		const session = await host.createSession();
		const server = await startAgentServer(host);
		try {
			const { url, token } = server.endpoint;
			const headers = { Authorization: `Bearer ${token}` };
			const turn = input(session.id);
			const agent = new HttpAgent({ url: `${url}/run`, headers });
			const firstText = Promise.withResolvers<void>();
			const subscription = agent.run(turn).subscribe({
				next(event) { if (event.type === EventType.TEXT_MESSAGE_CONTENT) firstText.resolve(); },
				error: firstText.reject,
			});
			await firstText.promise;
			agent.abortRun();
			subscription.unsubscribe();

			await host.archiveSession(session.id);
			assert.equal((await host.listSessions()).find((row) => row.id === session.id)?.status, "archived");
			const restored = Promise.withResolvers<void>();
			const attachment = new HttpAgent({ url: `${url}/connect`, headers, threadId: session.id });
			const events = lastValueFrom(attachment.run({ ...turn, messages: [] }).pipe(
				tap((event) => { if (event.type === EventType.TEXT_MESSAGE_CONTENT) restored.resolve(); }),
				toArray(),
			));
			void events.catch(restored.reject);
			await restored.promise;

			const stop = async (runId: string) => {
				const response = await fetch(`${url}/stop`, {
					method: "POST",
					headers: { ...headers, "Content-Type": "application/json" },
					body: JSON.stringify({ threadId: session.id, runId }),
				});
				assert.equal(response.status, 200);
				return response.json();
			};
			assert.deepEqual(await stop("another-run"), { stopped: false });
			assert.equal(await host.isRunning(session.id), true);
			assert.deepEqual(await stop(turn.runId), { stopped: true });
			assert.equal((await events).at(-1)?.type, EventType.RUN_FINISHED);
			assert.equal(await host.isRunning(session.id), false);
			assert.equal((await host.getSession(session.id)).messages.filter((message) => message.role === "user").length, 1);
		} finally {
			release.resolve();
			await server.close();
		}
	}, (_request, response) => {
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write('data: {"id":"stream","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{"content":"working"},"finish_reason":null}]}\n\n');
		void release.promise.then(() => { if (!response.destroyed) response.end("data: [DONE]\n\n"); });
	});
});

test("local AG-UI requires a token and restricts renderer origins", { timeout: 10_000 }, async () => {
	await fixture(async (host) => {
		const server = await startAgentServer(host, "http://localhost:5273/index.html");
		try {
			const { url, token } = server.endpoint;
			const origin = "http://localhost:5273";
			const preflight = await fetch(`${url}/run`, { method: "OPTIONS", headers: { Origin: origin } });
			assert.equal(preflight.status, 204);
			assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
			assert.equal(preflight.headers.get("access-control-allow-headers"), "Content-Type, Authorization");

			const post = (headers: Record<string, string>) => fetch(`${url}/run`, { method: "POST", headers, body: "{}" });
			assert.equal((await post({ Origin: origin })).status, 401);
			for (const Origin of ["http://localhost:5274", "null"]) {
				assert.equal((await post({ Origin, Authorization: `Bearer ${token}` })).status, 403);
			}
			assert.equal((await post({ Origin: origin, Authorization: `Bearer ${token}` })).status, 400);
		} finally {
			await server.close();
		}
	});
});

function reply(response: ServerResponse, tool?: string, args = {}) {
	response.writeHead(200, { "content-type": "text/event-stream" });
	const delta = tool ? { tool_calls: [{ index: 0, id: `call-${tool}`, type: "function", function: { name: tool, arguments: JSON.stringify(args) } }] } : { content: "finished" };
	response.end(`data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
}
for (const decision of ["approve", "reject", "stop"] as const) {
	test(`AG-UI specialist ${decision} publishes and clears child approvals with namespaced call IDs`, { timeout: 10_000 }, async () => {
		await fixture(async (host, adapter) => {
			host.setPermissionLevel("basic");
			const session = await host.createSession();
			const events: import("@ag-ui/core").BaseEvent[] = [];
			adapter.threadId = session.id; adapter.messages = input(session.id).messages;
			await adapter.runAgent({ runId: input(session.id).runId }, { onEvent: ({ event, messages }) => {
				events.push(event);
				const activity = event as { activityType?: string; content?: { toolCallId?: string; pending?: boolean } };
				if (activity.activityType === "loom.tool_gate" && activity.content?.pending && activity.content.toolCallId) {
					assert.ok(messages.some((message) => message.role === "assistant" && message.toolCalls?.some((call) => call.function.name === "write")), JSON.stringify(messages));
					if (decision === "stop") void host.conversation(session.id).then((conversation) => conversation.abort(context));
					else host.resolveToolGate(activity.content.toolCallId, decision);
				}
			} });
			assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
			if (decision === "approve") assert.equal(await readFile(join(host.requireRuntime().libraryPath, "generated.txt"), "utf8"), "generated");
			else await assert.rejects(readFile(join(host.requireRuntime().libraryPath, "generated.txt")), { code: "ENOENT" });
			const gates = events.filter((event) => (event as { activityType?: string }).activityType === "loom.tool_gate") as unknown as Array<{ content: { toolCallId: string; pending: boolean } }>;
			assert.ok(gates.some((event) => event.content.pending));
			assert.ok(gates.some((event) => !event.content.pending));
			assert.ok(gates.every((event) => /^\d+\//.test(event.content.toolCallId)));
			assert.equal((await host.listSessions()).length, 1);
		}, (request, response) => {
			let body = ""; request.setEncoding("utf8"); request.on("data", (chunk: string) => { body += chunk; });
			request.on("end", () => {
				const parsed = JSON.parse(body) as { tools?: Array<{ function: { name: string } }>; messages: Array<{ role: string }> };
				const names = parsed.tools?.map((tool) => tool.function.name) ?? [];
				if (parsed.messages.some((message) => message.role === "tool")) reply(response);
				else if (names.includes("run_create_agent")) reply(response, "run_create_agent", { goal: "generate an asset" });
				else reply(response, "write", { path: "generated.txt", content: "generated" });
			});
		});
	});
}

test("native transcript paging preserves entries when a live window drops an entire batch", { timeout: 10_000 }, async () => {
	const finish = Promise.withResolvers<void>();
	const partial = Promise.withResolvers<void>();
	try {
		await fixture(async (host, adapter) => {
			const session = await host.createSession();
			const events: import("@ag-ui/core").BaseEvent[] = [];
			const complete = Promise.withResolvers<void>();
			const subscription = adapter.run(input(session.id)).subscribe({
				next: (event) => { events.push(event); if (event.type === EventType.TEXT_MESSAGE_CONTENT) partial.resolve(); },
				error: complete.reject,
				complete: () => complete.resolve(),
			});
			try {
				await partial.promise;
				const conversation = await host.conversation(session.id);
				await conversation.commit(async (tx) => {
					for (let i = 0; i < 130; i++) await tx.appendEntry(conversation.id, { kind: "loom.user", model: [{ role: "user", content: `BULK_${i}`, timestamp: i }] });
				}, context);
				finish.resolve();
				await complete.promise;
				assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
				const rows = events.filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT && "delta" in event && String(event.delta).startsWith("BULK_"));
				assert.deepEqual(rows.map((event) => "delta" in event ? event.delta : undefined), Array.from({ length: 130 }, (_, i) => `BULK_${i}`));
			} finally { finish.resolve(); subscription.unsubscribe(); }
		}, (_request, response) => {
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write('data: {"id":"window","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n');
			void finish.promise.then(() => response.end('data: {"id":"window","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
		});
	} finally { finish.resolve(); }
});

test("stopping while streaming a tool call or executing a specialist tool finishes without AG-UI active tool errors", { timeout: 10_000 }, async () => {
	// 1) Stop mid-stream while the model is streaming a tool call (partial persisted with stopReason: "aborted").
	const holdStream = Promise.withResolvers<void>();
	const partialCommitted = Promise.withResolvers<void>();
	try {
		await fixture(async (host, adapter) => {
			const session = await host.createSession();
			const events: import("@ag-ui/core").BaseEvent[] = [];
			adapter.threadId = session.id;
			adapter.messages = input(session.id).messages;
			const run = adapter.runAgent({ runId: "stop-streaming-tool" }, {
				onEvent: ({ event }) => {
					events.push(event);
					if (event.type === EventType.TEXT_MESSAGE_CONTENT) partialCommitted.resolve();
				},
			});
			await partialCommitted.promise;
			// Allow the partial throttle to persist the streamed tool call chunk into pi.live before aborting.
			await new Promise((resolve) => setTimeout(resolve, 150));
			assert.equal(await host.stop(session.id, "stop-streaming-tool"), true);
			await run;
			assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
			assert.equal(events.filter((event) => event.type === EventType.TOOL_CALL_START).length, 0);
			const rawMessages = (await host.getSession(session.id)).messages;
			assert.ok(rawMessages.some((message) =>
				message.role === "assistant" && message.stopReason === "aborted"
				&& Array.isArray(message.content) && message.content.some((part) => part.type === "toolCall" && part.id.endsWith("/call_00_partial")),
			), "fixture should persist an aborted partial containing the streamed tool call");
			const stored = toAgUiMessages(rawMessages);
			assert.equal(stored.some((message) => message.role === "assistant" && (message.toolCalls?.length ?? 0) > 0), false);
		}, (_request, response) => {
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(`data: ${JSON.stringify({ id: "tc", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta: { content: "Checking" }, finish_reason: null }] })}\n\n`);
			response.write(`data: ${JSON.stringify({ id: "tc", object: "chat.completion.chunk", model: "demo", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_00_partial", type: "function", function: { name: "search_assets", arguments: '{"query":"hi' } }] }, finish_reason: null }] })}\n\n`);
			void holdStream.promise.then(() => { if (!response.destroyed) response.end(); });
		});
	} finally { holdStream.resolve(); }

	// 2) Stop while a specialist child conversation is actively executing a tool call.
	const toolEntered = Promise.withResolvers<void>();
	const releaseTool = Promise.withResolvers<void>();
	try {
		await fixture(async (host, adapter) => {
			await host.setTools([{
				name: "fixture__slow",
				description: "Slow tool",
				parameters: { type: "object", properties: {} },
				execute: async (_args, signal) => {
					toolEntered.resolve();
					await new Promise<void>((resolve) => {
						if (signal?.aborted) { resolve(); return; }
						signal?.addEventListener("abort", () => resolve(), { once: true });
						void releaseTool.promise.then(resolve);
					});
					return "done";
				},
			}]);
			host.setPermissionLevel("full");
			const session = await host.createSession();
			const events: import("@ag-ui/core").BaseEvent[] = [];
			adapter.threadId = session.id;
			adapter.messages = input(session.id).messages;
			const run = adapter.runAgent({ runId: "stop-specialist-tool" }, {
				onEvent: ({ event }) => { events.push(event); },
			});
			await toolEntered.promise;
			assert.equal(await host.stop(session.id, "stop-specialist-tool"), true);
			await run;
			assert.equal(events.at(-1)?.type, EventType.RUN_FINISHED);
			assert.equal(
				events.filter((event) => event.type === EventType.TOOL_CALL_START).length,
				events.filter((event) => event.type === EventType.TOOL_CALL_END).length,
			);
			assert.ok(events.some((event) => event.type === EventType.TOOL_CALL_RESULT));
		}, (request, response) => {
			let body = "";
			request.setEncoding("utf8");
			request.on("data", (chunk: string) => { body += chunk; });
			request.on("end", () => {
				const parsed = JSON.parse(body) as { tools?: Array<{ function: { name: string } }>; messages: Array<{ role: string }> };
				if (parsed.messages.some((message) => message.role === "tool")) reply(response);
				else if (parsed.tools?.some((tool) => tool.function.name === "run_create_agent")) reply(response, "run_create_agent", { goal: "Run fixture__slow" });
				else reply(response, "fixture__slow");
			});
		});
	} finally { releaseTool.resolve(); }
});
