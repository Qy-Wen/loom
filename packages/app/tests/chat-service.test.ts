import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { BACKGROUND_CONTEXT as context, CompactionTask, defineExtension, hook } from "@loom/agent/durable";
import type { LoomTool } from "@loom/agent";
import { ChatService } from "../src/main/chat/chat-service.ts";
import { testChatRuntime } from "./fixtures/test-chat-runtime.ts";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { AssetRefAttachment, ComposerImageInput } from "@loom/agent";

test("unset conversations pick current defaults on open or send without overwriting explicit selections", async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-default-model-"));
	const faux = fauxProvider();
	const models = createModels(); models.setProvider(faux.provider);
	let selection: { provider: string; modelId: string; thinkingLevel: "off" } | undefined;
	const service = new ChatService({ models, chatDefault: async () => selection });
	try {
		await service.openLibrary(path);
		const session = await service.createSession();
		assert.equal(session.model, undefined);
		selection = { provider: faux.models[0].provider, modelId: faux.models[0].id, thinkingLevel: "off" };
		assert.deepEqual((await service.openSession(session.id)).model, selection);
		const unselected = await service.requireRuntime().createConversation({}, context);
		faux.setResponses([fauxAssistantMessage("automatic model reply")]);
		const turn = await (await service.prepareTurn(String(unselected.id), "send before opening")).submit();
		assert.equal((await service.waitForTurn(turn)).status, "done");
		assert.deepEqual((await service.getSession(String(unselected.id))).model, selection);
		selection = undefined;
		assert.equal((await service.openSession(session.id)).model?.modelId, faux.models[0].id);
	} finally { await service.close(); await rm(path, { recursive: true, force: true }); }
});

test("an edited conversation and its specialist use the local library despite an inherited cwd", { timeout: 10_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "loom-chat-local-cwd-"));
	const faux = fauxProvider();
	const models = createModels(); models.setProvider(faux.provider);
	const chat = new ChatService({ models, chatDefault: { provider: faux.models[0].provider, modelId: faux.models[0].id, thinkingLevel: "off" } });
	try {
		await writeFile(join(root, "local-note.txt"), "Text from this machine");
		await chat.openLibrary(root);
		const session = await chat.createSession();
		const source = await chat.conversation(session.id);
		const newSessionCwd = (await source.agent(context)).cwd;
		const legacyCwd = "/Users/test/old-library";
		await source.configure({ cwd: legacyCwd }, context);
		const editedEntry = await source.commit(async (tx) => {
			await tx.appendEntry(source.id, { kind: "test.user", model: [{ role: "user", content: "first", timestamp: 1 }] });
			return tx.appendEntry(source.id, { kind: "test.user", model: [{ role: "user", content: "second", timestamp: 2 }] });
		}, context);
		await source.configure({ cwd: null }, context);
		const edited = await chat.branchBefore(session.id, String(editedEntry.id));
		const branch = await chat.conversation(edited.id);
		assert.equal((await branch.agent(context)).cwd, legacyCwd);

		const readLocalNote = () => fauxAssistantMessage(fauxToolCall("read", { path: "local-note.txt" }), { stopReason: "toolUse" });
		faux.setResponses([
			readLocalNote(),
			fauxAssistantMessage(fauxToolCall("run_create_agent", { goal: "Read the local note" }), { stopReason: "toolUse" }),
			readLocalNote(),
			fauxAssistantMessage("Specialist done"),
			fauxAssistantMessage("Done"),
		]);
		const turn = await (await chat.prepareTurn(edited.id, "Read the local note")).submit();
		assert.equal((await chat.waitForTurn(turn)).status, "done");
		const [child] = (await branch.commit((tx) => tx.scanConversations({ ownerConversationId: branch.id }, 1), context)).items;
		assert.ok(child);
		for (const id of [edited.id, String(child.id)]) {
			const result = (await chat.getSession(id)).messages.find((message) => message.role === "toolResult" && message.toolName === "read");
			assert.match(JSON.stringify(result?.content ?? ""), /Text from this machine/);
		}
		assert.equal(newSessionCwd, undefined);
	} finally { await chat.close(); await rm(root, { recursive: true, force: true }); }
});

test("normal turns and follow-ups share image/ref preparation; replay never consumes a new draft", async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-chat-input-"));
	const faux = fauxProvider();
	const models = createModels(); models.setProvider(faux.provider);
	const image: ComposerImageInput = { filename: "image.png", mimeType: "image/png", data: "iVBORw0KGgoAAAAA" };
	const chip: AssetRefAttachment = { type: "asset_ref", assetId: "image-1", path: "Inbox/image.png", assetType: "image" };
	let images: ComposerImageInput[] = [image];
	let assets: AssetRefAttachment[] = [chip];
	let consumed = 0;
	const service = new ChatService({ models, chatDefault: { provider: faux.models[0].provider, modelId: faux.models[0].id, thinkingLevel: "off" }, composer: {
		takeImages: async () => { consumed++; return images.splice(0); },
		takeAssets: async () => assets.splice(0),
	} });
	try {
		await service.openLibrary(path);
		const session = await service.createSession();
		faux.setResponses([fauxAssistantMessage("first")]);
		const first = await (await service.prepareTurn(session.id, "\u200blook", { requestId: "first", clientMessageId: "client-first" })).submit();
		assert.equal((await service.waitForTurn(first)).status, "done");
		const initial = await service.getSession(session.id);
		assert.equal(initial.title, "look");
		images = [image]; assets = [chip];
		const replay = await service.prepareTurn(session.id, "", { requestId: "first" });
		assert.equal((await replay.submit()).id, first.id);
		assert.equal(consumed, 1);
		assert.deepEqual((await service.getSession(session.id)).messages, initial.messages);
		faux.setResponses([fauxAssistantMessage("second")]);
		await service.followUp(session.id, "look", "client-followup");
		await (await service.conversation(session.id)).waitForIdle(context);
		const users = (await service.getSession(session.id)).messages.filter((message) => message.role === "user");
		assert.equal(users.length, 2);
		assert.deepEqual(users[0]!.content, users[1]!.content);
		assert.ok(JSON.stringify(users[0]!.content).includes("asset_id: image-1"));
		assert.ok(JSON.stringify(users[0]!.content).includes(image.data));
		assert.equal(users[1]!.clientMessageId, "client-followup");
		assert.equal(consumed, 2);
	} finally { await service.close(); await rm(path, { recursive: true, force: true }); }
});

test("the first message preserves a manual title chosen during turn preparation", { timeout: 10_000 }, async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-chat-manual-title-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const composing = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const service = new ChatService({
		models,
		chatDefault: { provider: faux.models[0].provider, modelId: faux.models[0].id, thinkingLevel: "off" },
		composer: { takeAssets: async () => { composing.resolve(); await resume.promise; return []; } },
	});
	try {
		await service.openLibrary(path);
		const session = await service.createSession();
		const pending = service.prepareTurn(session.id, "This should not become the title");
		await Promise.race([composing.promise, pending]);
		await service.setSessionName(session.id, "  New session  ");
		resume.resolve();
		await pending;
		await service.close();
		await service.openLibrary(path);
		const [restored] = await service.listSessions();
		assert.equal(restored?.id, session.id);
		assert.equal(restored?.title, "New session");
		assert.equal(restored?.titleIsCustom, true);
	} finally { resume.resolve(); await service.close(); await rm(path, { recursive: true, force: true }); }
});

test("a connection from the previous library cannot submit to or cancel the new library", { timeout: 10_000 }, async () => {
	const first = await mkdtemp(join(tmpdir(), "loom-chat-first-"));
	const second = await mkdtemp(join(tmpdir(), "loom-chat-second-"));
	const faux = fauxProvider();
	const models = createModels(); models.setProvider(faux.provider);
	const finish = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	const service = new ChatService({ models, chatDefault: { provider: faux.models[0].provider, modelId: faux.models[0].id, thinkingLevel: "off" } });
	try {
		await service.openLibrary(first);
		const original = await service.createSession();
		const stale = await service.connect(original.id);
		await service.openLibrary(second);
		const current = await service.createSession();
		assert.equal(current.id, original.id, "IDs can collide across library databases");
		faux.setResponses([async () => { started.resolve(); await finish.promise; return fauxAssistantMessage("still running in the new library"); }]);
		const submission = await (await service.prepareTurn(current.id, "new library")).submit();
		await started.promise;
		assert.throws(() => stale.prepareTurn("old draft"), /library changed/);
		await assert.rejects(stale.watch());
		await stale.abort().catch(() => {});
		assert.equal(await service.isRunning(current.id), true);
		finish.resolve();
		assert.equal((await service.waitForTurn(submission)).status, "done");
		assert.deepEqual((await service.getSession(current.id)).messages.filter((message) => message.role === "user").map((message) => message.displayContent), ["new library"]);
	} finally {
		finish.resolve(); await service.close();
		await rm(first, { recursive: true, force: true }); await rm(second, { recursive: true, force: true });
	}
});

test("MCP tools stay shared on live updates without reopening the library", async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-host-mcp-"));
	const publish: LoomTool = { name: "social__publish", description: "Publish", parameters: { type: "object" }, execute: () => "published" };
	const generate: LoomTool = { name: "comfy__generate", description: "Generate", parameters: { type: "object" }, execute: () => "generated" };
	const host = new ChatService({ tools: [generate], models: createModels() });
	const names = (extension: string) => host.requireRuntime().registry.snapshot().extension(extension)?.tools?.map((tool) => tool.name) ?? [];
	try {
		await host.openLibrary(path);
		const owner = host.requireRuntime();
		const session = await host.createSession();
		for (const extension of ["loom.library", "loom.create"]) {
			assert.ok(names(extension).includes("comfy__generate"));
			assert.ok(!names(extension).includes("social__publish"));
		}
		await host.setTools([publish, generate]);
		assert.equal(host.requireRuntime(), owner);
		for (const extension of ["loom.library", "loom.create"]) {
			assert.ok(names(extension).includes("social__publish"));
			assert.ok(names(extension).includes("comfy__generate"));
			assert.equal(owner.registry.snapshot().extension(extension)?.tools?.find((tool) => tool.name === "social__publish")?.replay, "unsafe");
		}
		assert.ok(!names("loom.retrieve").some((name) => name.includes("__")));
		await host.setTools([publish]);
		for (const extension of ["loom.library", "loom.create"]) {
			assert.ok(names(extension).includes("social__publish"));
			assert.ok(!names(extension).includes("comfy__generate"));
		}
		assert.equal((await host.getSession(session.id)).id, session.id);
	} finally { await host.close(); await rm(path, { recursive: true, force: true }); }
});

test("retrieval tools are available to the parent and retrieve specialist across live updates", async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-host-retrieval-"));
	const tools: LoomTool[] = ["search_assets", "inspect_asset"].map((name) => ({ name, description: name, parameters: { type: "object" }, execute: () => "found" }));
	const host = new ChatService({ tools, models: createModels() });
	const names = (extension: string) => host.requireRuntime().registry.snapshot().extension(extension)?.tools?.map((tool) => tool.name) ?? [];
	try {
		await host.openLibrary(path);
		const owner = host.requireRuntime();
		for (const extension of ["loom.library", "loom.retrieve"]) {
			assert.ok(names(extension).includes("search_assets"));
			assert.ok(names(extension).includes("inspect_asset"));
		}
		assert.ok(!names("loom.create").includes("search_assets"));
		assert.ok(names("loom.create").includes("inspect_asset"));
		for (const name of ["read", "edit", "write", "bash"]) assert.ok(names("loom.create").includes(name));
		await host.setTools([tools[1]!]);
		assert.equal(host.requireRuntime(), owner);
		for (const extension of ["loom.library", "loom.retrieve"]) {
			assert.ok(!names(extension).includes("search_assets"));
			assert.ok(names(extension).includes("inspect_asset"));
		}
		assert.ok(names("loom.create").includes("inspect_asset"));
	} finally { await host.close(); await rm(path, { recursive: true, force: true }); }
});

test("app fork-before switches context and hides deletion without breaking ancestry", { timeout: 10_000 }, async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-host-"));
	const host = new ChatService({ models: createModels() });
	try {
		await host.openLibrary(path);
		const record = await host.createSession();
		await host.setSessionName(record.id, "Project");
		assert.equal(record.context, undefined, "no Chat model means no context indicator");
		const conversation = await host.conversation(record.id);
		const first = await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "test.user", model: [{ role: "user", content: "first", timestamp: 1 }] }), context);
		const second = await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "test.user", model: [{ role: "user", content: "second", timestamp: 2 }] }), context);
		const fork = await host.branchBefore(record.id, String(second.id));
		assert.equal(fork.title, "Project", "an edit replaces the conversation, so the branch keeps its title");
		assert.equal(fork.messages.length, 1);
		assert.equal(fork.messages[0]?.content, "first");
		assert.deepEqual((await host.listSessions()).map((row) => row.id), [fork.id], "the source leaves the list");
		assert.equal((await host.getSession(record.id)).messages.length, 2, "its messages stay readable by id");
		const empty = await host.forkBefore(fork.id, String(first.id));
		assert.equal(empty.messages.length, 0);
		assert.equal(empty.title, "Project（分支）", "a plain fork keeps the suffix and leaves its source listed");
		const through = await host.forkAfter(record.id, String(first.id));
		assert.deepEqual(through.messages.map((message) => message.content), ["first"], "forkAfter keeps the entry itself and stops there");
		assert.equal((await host.forkAfter(record.id, String(second.id))).messages.length, 2);
		await assert.rejects(host.forkAfter(record.id, "999999"), /Entry not found/);
		assert.equal((await host.listSessions()).some((row) => row.id === fork.id), true);
		await host.deleteSession(record.id);
		assert.equal((await host.listSessions()).some((row) => row.id === record.id), false);
		assert.equal((await host.getSession(fork.id)).messages[0]?.content, "first");
		await host.close(); await host.openLibrary(path);
		assert.equal((await host.getSession(fork.id)).messages[0]?.content, "first");
	} finally { await host.close(); await rm(path, { recursive: true, force: true }); }
});

test("compaction and reopen preserve paginated chat history and forks before compacted messages", { timeout: 10_000 }, async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-host-history-"));
	const runtime = await testChatRuntime("http://localhost/v1");
	const host = new ChatService({ models: runtime.models, chatDefault: { provider: runtime.providerId, modelId: runtime.modelId, thinkingLevel: "off" } });
	try {
		await host.openLibrary(path);
		const session = await host.createSession();
		const conversation = await host.conversation(session.id);
		const entries = await conversation.commit(async (tx) => {
			const rows = [];
			for (let i = 0; i < 270; i++) rows.push(await tx.appendEntry(conversation.id, {
				kind: "loom.user", data: { text: `question ${i}` },
				model: [{ role: "user", content: `question ${i}: ${"history ".repeat(200)}`, timestamp: Date.now() + i }],
			}));
			return rows;
		}, context);
		host.requireRuntime().registry.install(defineExtension({ name: "test.summary", hooks: [hook(CompactionTask, {
			beforeCompact: async () => ({ kind: "summary", summary: "Earlier questions summarized." }),
		})] }));
		await conversation.configure({ extensions: { add: [{ name: "test.summary" }] } }, context);
		const beforeUsage = (await host.getSession(session.id)).context!;
		assert.equal(await host.compactSession(session.id), "compacted");
		const active = await conversation.context(context);
		assert.ok(active.head, "a real compaction head must be placed");
		assert.ok(!active.entries.some((entry) => entry.id === entries[1]!.id), "old question must leave model context");
		const afterUsage = (await host.getSession(session.id)).context!;
		assert.ok(afterUsage.tokens! < beforeUsage.tokens!, "UI context must shrink even though history is retained");
		assert.equal(afterUsage.percent, afterUsage.tokens! / afterUsage.window * 100);
		const expectedIds = entries.map((entry) => String(entry.id));
		assert.deepEqual((await host.getSession(session.id)).messages.map((message) => message.id), expectedIds);
		assert.equal((await host.listSessions())[0]?.updatedAt, (await host.getSession(session.id)).updatedAt);
		await host.close(); await host.openLibrary(path);
		assert.deepEqual((await host.getSession(session.id)).messages.map((message) => message.id), expectedIds);
		assert.deepEqual((await host.getSession(session.id)).context, afterUsage);
		const fork = await host.forkBefore(session.id, String(entries[1]!.id));
		assert.deepEqual(fork.messages.map((message) => message.id), expectedIds.slice(0, 1));
		assert.equal(fork.messages[0]?.displayContent, "question 0");
		const empty = await host.forkBefore(session.id, String(entries[0]!.id));
		assert.deepEqual(empty.messages, []);
		await host.deleteSession(session.id);
		await host.close(); await host.openLibrary(path);
		assert.deepEqual((await host.getSession(fork.id)).messages.map((message) => message.id), expectedIds.slice(0, 1));
	} finally { await host.close(); await rm(path, { recursive: true, force: true }); }
});

test("a turn is refused while context is compacting", { timeout: 10_000 }, async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-host-compact-busy-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const host = new ChatService({ models, chatDefault: { provider: faux.models[0].provider, modelId: faux.models[0].id, thinkingLevel: "off" } });
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	try {
		await host.openLibrary(path);
		const session = await host.createSession();
		const conversation = await host.conversation(session.id);
		await conversation.commit(async (tx) => {
			for (let i = 0; i < 12; i++) await tx.appendEntry(conversation.id, {
				kind: "loom.user", data: { text: `question ${i}` },
				model: [{ role: "user", content: `question ${i}: ${"history ".repeat(2000)}`, timestamp: Date.now() + i }],
			});
		}, context);
		host.requireRuntime().registry.install(defineExtension({ name: "test.hold-compact", hooks: [hook(CompactionTask, {
			beforeCompact: async () => {
				entered.resolve();
				await release.promise;
				return { kind: "summary", summary: "Held summary." };
			},
		})] }));
		await conversation.configure({ extensions: { add: [{ name: "test.hold-compact" }] } }, context);
		const compacting = host.compactSession(session.id);
		await entered.promise;
		await assert.rejects(host.prepareTurn(session.id, "sent during compaction"), /busy/i);
		assert.equal(JSON.stringify(await host.getSession(session.id)).includes("sent during compaction"), false);
		release.resolve();
		assert.equal(await compacting, "compacted");
		faux.setResponses([fauxAssistantMessage("after")]);
		assert.equal((await host.waitForTurn(await (await host.prepareTurn(session.id, "after compaction")).submit())).status, "done");
	} finally {
		release.resolve();
		await host.close();
		await rm(path, { recursive: true, force: true });
	}
});

test("closing empty conversations hides them, while sent or inherited history remains archived", { timeout: 10_000 }, async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-host-empty-close-"));
	const host = new ChatService({ models: createModels() });
	try {
		await host.openLibrary(path);
		const empty = await host.createSession();
		await host.setSessionName(empty.id, "Named but unused");
		const blank = await host.conversation(empty.id);
		await blank.commit((tx) => tx.appendEntry(blank.id, { kind: "test.system", model: [{ role: "system", content: "internal prompt", timestamp: 1 }] }), context);
		await host.archiveSession(empty.id);
		assert.equal((await host.listSessions()).some((row) => row.id === empty.id), false);

		const used = await host.createSession();
		const conversation = await host.conversation(used.id);
		const first = await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "loom.user", data: { text: "sent" }, model: [{ role: "user", content: "sent", timestamp: 2 }] }), context);
		const second = await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "loom.user", data: { text: "next" }, model: [{ role: "user", content: "next", timestamp: 3 }] }), context);
		const fork = await host.forkBefore(used.id, String(second.id));
		const emptyFork = await host.forkBefore(used.id, String(first.id));
		await host.archiveSession(used.id); await host.archiveSession(fork.id); await host.archiveSession(emptyFork.id);
		assert.deepEqual((await host.listSessions()).map((row) => ({ id: row.id, status: row.status })), [{ id: fork.id, status: "archived" }, { id: used.id, status: "archived" }]);
		await host.close(); await host.openLibrary(path);
		assert.equal((await host.listSessions()).some((row) => row.id === empty.id || row.id === emptyFork.id), false);
		assert.equal((await host.getSession(fork.id)).messages[0]?.displayContent, "sent");
		await host.unarchiveSession(used.id);
		assert.equal((await host.getSession(used.id)).status, "open");
	} finally { await host.close(); await rm(path, { recursive: true, force: true }); }
});

test("instruction edits apply to both existing and subsequently created conversations; model defaults affect new sessions only", async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-host-defaults-"));
	const runtime = await testChatRuntime("http://localhost/v1");
	const host = new ChatService({ models: runtime.models, chatDefault: { provider: runtime.providerId, modelId: runtime.modelId, thinkingLevel: "off" } });
	try {
		await host.openLibrary(path);
		const first = await host.createSession();
		await host.setInstructions("Updated instructions");
		const secondRuntime = await testChatRuntime("http://localhost/v1", { model: "next-model", contextWindow: 64_000, providerId: "test-next", models: runtime.models });
		host.setChatDefault({ provider: secondRuntime.providerId, modelId: secondRuntime.modelId, thinkingLevel: "off" });
		const next = await host.createSession();
		const agent = await (await host.conversation(next.id)).agent(context);
		assert.equal(agent.instructions, "Updated instructions");
		assert.equal(agent.model?.modelId, "next-model");
		assert.deepEqual((await host.getSession(next.id)).context, { tokens: 0, window: 64_000, percent: 0 });
		assert.equal((await (await host.conversation(first.id)).agent(context)).model?.modelId, runtime.modelId);
		// Defaults only steer new conversations; clearing them never rewrites existing ones.
		assert.deepEqual((await host.getSession(first.id)).context, { tokens: 0, window: 128_000, percent: 0 });
	} finally { await host.close(); await rm(path, { recursive: true, force: true }); }
});

test("setSessionModel persists per-conversation selection, rejects while busy, and survives reopen", { timeout: 10_000 }, async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-host-model-"));
	const runtime = await testChatRuntime("http://localhost/v1");
	const host = new ChatService({ models: runtime.models, chatDefault: { provider: runtime.providerId, modelId: runtime.modelId, thinkingLevel: "off" } });
	try {
		await host.openLibrary(path);
		const first = await host.createSession();
		assert.deepEqual((await host.getSession(first.id)).model, { provider: "test-chat", modelId: "demo", thinkingLevel: "off" });
		// A second provider in the same collection; switching affects only this conversation.
		const second = await testChatRuntime("http://localhost/v1", { model: "other", providerId: "test-other", models: runtime.models });
		const record = await host.setSessionModel(first.id, { provider: second.providerId, modelId: second.modelId });
		assert.equal(record.model?.provider, "test-other");
		const fresh = await host.createSession();
		assert.equal((await host.getSession(fresh.id)).model?.provider, "test-chat");
		await host.close(); await host.openLibrary(path);
		assert.equal((await host.getSession(first.id)).model?.modelId, "other");
		assert.equal((await host.getSession(fresh.id)).model?.modelId, "demo");
	} finally { await host.close(); await rm(path, { recursive: true, force: true }); }
});

test("editing history creates the branch with its chosen model and preserves the source configuration", async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-edit-model-"));
	const runtime = await testChatRuntime("http://localhost/v1");
	const host = new ChatService({ models: runtime.models, chatDefault: { provider: runtime.providerId, modelId: runtime.modelId, thinkingLevel: "off" } });
	try {
		await host.openLibrary(path);
		const source = await host.createSession();
		const conversation = await host.conversation(source.id);
		const entry = await conversation.commit((tx) => tx.appendEntry(conversation.id, { kind: "test.user", model: [{ role: "user", content: "original", timestamp: 1 }] }), context);
		const second = await testChatRuntime("http://localhost/v1", { model: "edited", models: runtime.models, providerId: "edit-provider" });
		const selection = { provider: second.providerId, modelId: second.modelId, thinkingLevel: "off" } as const;
		const branch = await host.branchBefore(source.id, String(entry.id), selection);
		assert.deepEqual(branch.model, selection);
		assert.deepEqual((await host.getSession(source.id)).model, source.model);
		assert.equal((await host.getSession(source.id)).messages.length, 1);
		assert.equal((await host.listSessions()).some((row) => row.id === source.id), false);
		await host.close(); await host.openLibrary(path);
		assert.deepEqual((await host.getSession(branch.id)).model, selection);
	} finally { await host.close(); await rm(path, { recursive: true, force: true }); }
});

test("setSessionModel rejects while a request is streaming", { timeout: 10_000 }, async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-host-model-busy-"));
	// A local server that holds the SSE stream open until released.
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const server = createServer((_request, response) => {
		entered.resolve();
		response.writeHead(200, { "content-type": "text/event-stream" });
		void release.promise.then(() => response.end('data: {"id":"r","object":"chat.completion.chunk","model":"demo","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const runtime = await testChatRuntime(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`);
	const host = new ChatService({ models: runtime.models, chatDefault: { provider: runtime.providerId, modelId: runtime.modelId, thinkingLevel: "off" } });
	try {
		await host.openLibrary(path);
		const session = await host.createSession();
		const conversation = await host.conversation(session.id);
		const submission = await conversation.submit({ type: "input", content: "work" }, context);
		await entered.promise;
		await assert.rejects(() => host.setSessionModel(session.id, { provider: runtime.providerId, modelId: runtime.modelId }), /busy/i);
		release.resolve();
		assert.equal((await submission.wait(context)).status, "done");
		// Settled work no longer blocks the change.
		await host.setSessionModel(session.id, { provider: runtime.providerId, modelId: runtime.modelId, thinkingLevel: "off" });
	} finally {
		release.resolve();
		await host.close();
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await rm(path, { recursive: true, force: true });
	}
});

test("a queued follow-up can be withdrawn by client ID until it is placed", async () => {
	const path = await mkdtemp(join(tmpdir(), "loom-cancel-follow-up-"));
	const faux = fauxProvider();
	const models = createModels(); models.setProvider(faux.provider);
	const service = new ChatService({ models, chatDefault: { provider: faux.models[0].provider, modelId: faux.models[0].id, thinkingLevel: "off" } });
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	try {
		await service.openLibrary(path);
		const session = await service.createSession();
		faux.setResponses([async () => { await gate; return fauxAssistantMessage("first"); }, fauxAssistantMessage("never")]);
		const first = await (await service.prepareTurn(session.id, "start")).submit();
		await service.followUp(session.id, "withdrawn", "client-withdrawn");
		assert.equal(await service.cancelFollowUp(session.id, "unknown"), null);
		assert.deepEqual(await service.cancelFollowUp(session.id, "client-withdrawn"), { text: "withdrawn", images: [] });
		assert.equal(await service.cancelFollowUp(session.id, "client-withdrawn"), null);
		release();
		assert.equal((await service.waitForTurn(first)).status, "done");
		await (await service.conversation(session.id)).waitForIdle(context);
		const users = (await service.getSession(session.id)).messages.filter((message) => message.role === "user");
		assert.equal(users.length, 1);
	} finally { release(); await service.close(); await rm(path, { recursive: true, force: true }); }
});
