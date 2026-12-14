/**
 * Agent / tool-call eval against the in-repo gold tasks.
 *
 *   pnpm --filter @loom/agent eval:agent-tools
 *   pnpm --filter @loom/agent eval:agent-tools:live
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Type } from "typebox";
import { EVAL_FILES } from "../../core/evals/library.ts";
import { contentWithPlacedAssets, implicitSelectionAttachments, foldUserText, type AssetRefAttachment } from "../src/context/attachments.ts";
import { ASSET_REFERENCE_REPLY_INSTRUCTIONS, withAssetReferenceLink } from "../src/context/asset-reference.ts";
import type { EntryRecord, LiveState, LibraryRuntime } from "../src/durable.ts";
import { openEvalAgent, context } from "./runtime.ts";
import type { LoomTool } from "../src/types.ts";
import { answerFromEntries, callsFromEntries, scoreAgentTask, type AgentScore } from "./agent-score.ts";
import { chatFromEnv } from "./compaction-e2e.ts";
import { AGENT_EVAL_TASKS, type AgentEvalTask } from "./tasks.ts";

export type AgentEvalResult = {
	scores: AgentScore[];
	passed: number;
	failed: number;
};

const AGENT_EVAL_SYSTEM_PROMPT =
	"You are Loom, an assistant for a local creative asset workspace. " +
	"The working directory is the asset library the user has open. " +
	"Use run_retrieve_agent to search or inspect the library. Pass the full question in goal, including asset ids from <asset_ref> or <ui_selection> when the task needs them. It returns reference links and passages. You do not have search_assets, deep_search_assets, or inspect_asset. " +
	"A user message may include <asset_ref> blocks for library files the user placed in the text. " +
	"A <system-reminder> after those words is context the app attached, not text they typed. It may contain a <ui_selection> for the file selected in the library. That selection may or may not be related to the task. " +
	"Use those blocks when they say this/the file without naming one. If they name a different path, prefer that. " +
	ASSET_REFERENCE_REPLY_INSTRUCTIONS + " " +
	"Do not use bash, write, or edit for looking up or inspecting a library file that is already identified.";

/** Related words, so the mock "deep" search can match by meaning the way the real vectors would. */
const MOCK_RELATED: ReadonlyArray<readonly string[]> = [
	["bicycle", "bike", "cycle", "two-wheeled", "wheeled", "vehicle"],
	["dock", "pier", "wharf", "waterfront", "quay", "harbor", "harbour", "river", "water"],
];

function expandWords(words: readonly string[]): Set<string> {
	const out = new Set(words);
	for (const group of MOCK_RELATED) if (words.some((word) => group.includes(word))) for (const word of group) out.add(word);
	return out;
}

/**
 * Mock search over the eval library. Simple search (deep = false) is plain full text: every query word must appear in the
 * file's name, path, or text. Deep search ranks by word overlap after expanding related words, and returns the best few,
 * like a vector search that always returns the nearest passages.
 */
function mockSearch(query: string | undefined, deep: boolean, relativePath?: string): { total: number; assets: unknown[] } {
	const words = (query ?? "").toLowerCase().match(/[\p{L}\p{N}-]+/gu) ?? [];
	const wanted = deep ? expandWords(words) : new Set(words);
	const candidates = relativePath === undefined ? EVAL_FILES : EVAL_FILES.filter((file) => file.relativePath === relativePath);
	const scored = candidates.map((file) => {
		const haystack = `${file.relativePath} ${file.text}`.toLowerCase();
		const hits = [...wanted].filter((word) => haystack.includes(word)).length;
		return { file, hits };
	}).filter((row) => deep ? row.hits > 0 : words.every((word) => row.hits > 0 && `${row.file.relativePath} ${row.file.text}`.toLowerCase().includes(word)))
		.sort((a, b) => b.hits - a.hits).slice(0, deep ? 3 : 10);
	const assets = scored.map(({ file }) => withAssetReferenceLink({
		assetId: file.relativePath === "notes/river.md" ? "eval-river" : file.relativePath === "recipes/soup.md" ? "eval-soup" : `eval-${file.relativePath}`,
		relativePath: file.relativePath, filename: file.relativePath.split("/").at(-1), type: "text", properties: [],
		...(deep ? { passage: file.text } : {}),
	}));
	return { total: assets.length, assets };
}

export const MOCK_TOOLS: LoomTool[] = [
	{
		name: "search_assets",
		// Copied verbatim from packages/app/src/main/tools/asset-tools.ts (this package cannot import app); tests/agent-eval.test.ts checks they match.
		description:
			"Simple search of the open local asset library: text over filename, relative path, property values, " +
			"text-file extracts, and image/video/audio captions, plus media type and custom property filters. " +
			"Uses no model and needs no index, so it sees every file, but it only matches the words you type: " +
			"it does not understand meaning and returns whole files, not passages. " +
			"Chinese, Japanese, and Korean are matched by word. A query with no text lists files by type and property. " +
			"Use it to find a file by name or exact wording. To find what a document says, or a passage by meaning, use deep_search_assets. " +
			"Use relativePath for an exact path lookup. Each result includes an asset ID and a copy-ready referenceLink. Use inspect_asset for details.",
		parameters: Type.Object({ query: Type.Optional(Type.String()), type: Type.Optional(Type.String()), relativePath: Type.Optional(Type.String()) }),
		execute: (args) => {
			const { query, relativePath } = args as { query?: string; relativePath?: string };
			return JSON.stringify(mockSearch(query, false, relativePath));
		},
	},
	{
		name: "deep_search_assets",
		description:
			"Deep search of what is inside indexed files: finds the best matching passage by exact words and, when an Embedding model is set, by meaning. " +
			"It only sees files that have been indexed (embed_asset): .md/.txt/.csv/.json files and described images, videos, and audio. " +
			"A file that is not indexed cannot appear; use search_assets for it. " +
			"Full-text and vector matches are fused, then an optional Rerank model reorders the passages. Each file appears once with its best passage. " +
			"Returns asset IDs and copy-ready referenceLink values with the matching passage (and its parent passage for context), plus indexedCount, the number of searchable files. " +
			"If indexedCount is 0 or small, tell the user that few files are indexed, fall back to search_assets, or index files first. " +
			"Type and property filters apply. A query is required.",
		parameters: Type.Object({ query: Type.String({ minLength: 1 }), type: Type.Optional(Type.String()), relativePath: Type.Optional(Type.String()) }),
		execute: (args) => {
			const { query, relativePath } = args as { query: string; relativePath?: string };
			return JSON.stringify({ ...mockSearch(query, true, relativePath), indexedCount: EVAL_FILES.length });
		},
	},
	{
		name: "inspect_asset",
		description: "Inspect one asset by stable assetId. Returns file metadata, custom properties, relations, available write-ups, text-index status, a safe preview reference, and a copy-ready referenceLink. Does not return the full source text.",
		parameters: Type.Object({ assetId: Type.String({ minLength: 1 }) }),
		execute: (args) => {
			const assetId = (args as { assetId: string }).assetId;
			const path = assetId === "eval-soup" ? "recipes/soup.md" : assetId === "eval-river" ? "notes/river.md" : undefined;
			if (!path) throw new Error(`Unknown eval asset: ${assetId}`);
			return JSON.stringify(withAssetReferenceLink({
				kind: "asset_detail", assetId, relativePath: path, filename: path.split("/").at(-1), type: "text", properties: [], links: [],
				textEmbed: { status: "idle" }, imageVlm: { status: "idle" }, videoVlm: { status: "idle" }, audioWriteup: { status: "idle" },
				previewRef: `loom-asset://asset/${assetId}`,
			}));
		},
	},
];

async function listen(server: Server): Promise<string> {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

async function stop(server: Server): Promise<void> {
	server.closeAllConnections();
	await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return content == null ? "" : JSON.stringify(content);
	return content
		.map((part) => {
			if (typeof part === "string") return part;
			if (part && typeof part === "object" && "text" in part) return String((part as { text: unknown }).text ?? "");
			return "";
		})
		.join("\n");
}

function lastUserText(messages: unknown[]): string {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (!message || typeof message !== "object") continue;
		const row = message as { role?: string; content?: unknown };
		if (row.role === "user") return contentText(row.content);
	}
	return "";
}

function hasToolResult(messages: unknown[]): boolean {
	return messages.some((message) => {
		if (!message || typeof message !== "object") return false;
		const role = (message as { role?: string }).role;
		return role === "tool" || role === "toolResult" || role === "function";
	});
}

function writeSse(response: import("node:http").ServerResponse, payload: unknown): void {
	response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function finishText(response: import("node:http").ServerResponse, text: string): void {
	response.writeHead(200, { "content-type": "text/event-stream" });
	writeSse(response, {
		id: "eval-text",
		object: "chat.completion.chunk",
		created: 0,
		model: "eval",
		choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
	});
	writeSse(response, {
		id: "eval-text",
		object: "chat.completion.chunk",
		created: 0,
		model: "eval",
		choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
	});
	response.end("data: [DONE]\n\n");
}

function finishTool(response: import("node:http").ServerResponse, name: string, args: Record<string, unknown>): void {
	response.writeHead(200, { "content-type": "text/event-stream" });
	writeSse(response, {
		id: "eval-tool",
		object: "chat.completion.chunk",
		created: 0,
		model: "eval",
		choices: [{
			index: 0,
			delta: {
				role: "assistant",
				tool_calls: [{
					index: 0,
					id: `eval-${name}`,
					type: "function",
					function: { name, arguments: JSON.stringify(args) },
				}],
			},
			finish_reason: null,
		}],
	});
	writeSse(response, {
		id: "eval-tool",
		object: "chat.completion.chunk",
		created: 0,
		model: "eval",
		choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
	});
	response.end("data: [DONE]\n\n");
}

function requestToolNames(body: string): string[] {
	try {
		const tools = (JSON.parse(body) as { tools?: unknown[] }).tools ?? [];
		return tools.flatMap((tool) => {
			if (!tool || typeof tool !== "object") return [];
			const row = tool as { name?: unknown; function?: { name?: unknown } };
			const name = typeof row.function?.name === "string" ? row.function.name : row.name;
			return typeof name === "string" ? [name] : [];
		});
	} catch {
		return [];
	}
}

function stubReply(messages: unknown[], names: readonly string[], response: import("node:http").ServerResponse): void {
	if (hasToolResult(messages)) {
		const user = lastUserText(messages);
		finishText(response, /2\s*\+\s*2/.test(user) ? "4" : "Done.");
		return;
	}
	const user = lastUserText(messages);
	if (names.includes("run_retrieve_agent")) {
		const selected = user.match(/asset_id:\s*(\S+)/i);
		if (selected) {
			finishTool(response, "run_retrieve_agent", { goal: user });
			return;
		}
		if (/find|search|bicycle|dock|river|bike|describes|quote the line/i.test(user)) {
			finishTool(response, "run_retrieve_agent", { goal: user });
			return;
		}
		finishText(response, /2\s*\+\s*2/.test(user) ? "4" : "Ok.");
		return;
	}
	const selected = user.match(/asset_id:\s*(\S+)/i);
	if (names.includes("inspect_asset") && selected) {
		finishTool(response, "inspect_asset", { assetId: selected[1]!.replace(/[>"']+$/, "") });
		return;
	}
	if (names.includes("deep_search_assets") && /what does|say about|mention|describes|quote the line/i.test(user)) {
		finishTool(response, "deep_search_assets", { query: user });
		return;
	}
	if (names.includes("search_assets") && /find|search|bicycle|dock|river|bike/i.test(user)) {
		finishTool(response, "search_assets", { query: user });
		return;
	}
	finishText(response, /2\s*\+\s*2/.test(user) ? "4" : "Ok.");
}

export function startStubChat(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
	const server = createServer((request, response) => {
		let body = "";
		request.setEncoding("utf8");
		request.on("data", (chunk: string) => { body += chunk; });
		request.on("end", () => {
			let messages: unknown[] = [];
			try {
				messages = (JSON.parse(body) as { messages?: unknown[] }).messages ?? [];
			} catch {
				messages = [];
			}
			stubReply(messages, requestToolNames(body), response);
		});
	});
	return listen(server).then((baseUrl) => ({
		baseUrl,
		close: () => stop(server),
	}));
}

/** A real model call that never answers must fail the task with a reason instead of hanging the whole eval. */
const DEFAULT_TASK_TIMEOUT_MS = Number(process.env.LOOM_EVAL_TASK_TIMEOUT_MS) || 120_000;

/** Inspect the latest native state of each conversation instead of reconstructing removed events. */
export function stalledMessage(taskId: string, step: string, states: readonly LiveState[]): string {
	const running = states.flatMap((live) => [...live.tools ?? [], ...live.nestedTools ?? []]).filter((slot) => slot.status !== "done").map((slot) => slot.name);
	return `Eval task "${taskId}" stalled while ${step}: ` +
		(running.length ? `tools still running: ${running.join(", ")}` : "no tool was running, so the model request itself did not finish") + ".";
}

async function withTimeout<T>(work: Promise<T>, ms: number, message: () => string): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message())), ms); }),
		]);
	} finally { if (timer) clearTimeout(timer); }
}

async function runTask(
	owner: LibraryRuntime,
	task: AgentEvalTask,
	timeoutMs: number,
): Promise<AgentScore> {
	const conversation = await owner.createConversation({}, context);
	const entries = new Map<number, EntryRecord>();
	const states = new Map<number, LiveState>();
	const chips: AssetRefAttachment[] = (task.chips ?? []).map((chip) => ({ type: "asset_ref", ...chip }));
	const attachments = implicitSelectionAttachments(chips, task.selection ?? null, []);
	const observation = owner.harness.observeCommits({ advance: (publication) => {
		for (const change of publication.changes) {
			if (change.type === "entry") entries.set(change.value.id, change.value);
			if (change.type === "document" && change.kind === "change" && change.record.kind === "pi.live" && change.conversationId !== undefined) states.set(change.conversationId, change.value as LiveState);
		}
	}, end: () => {} });
	try {
		const step = { value: "submitting the input" };
		const run = async () => {
			const submission = await conversation.submit({ type: "input", content: foldUserText(contentWithPlacedAssets(task.user, chips), attachments) }, context);
			step.value = "waiting for the answer";
			const result = await submission.wait(context);
			if (result.status !== "done") throw new Error(`Eval input ${result.status}`);
		};
		try {
			await withTimeout(run(), timeoutMs, () => stalledMessage(task.id, step.value, [...states.values()]));
		} catch (error) {
			const score = scoreAgentTask(task, callsFromEntries([...entries.values()]), answerFromEntries([...entries.values()]));
			return { ...score, ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	} finally { await conversation.abort(context); observation.detach(); }
	return scoreAgentTask(task, callsFromEntries([...entries.values()]), answerFromEntries([...entries.values()]));
}

async function writeEvalLibrary(root: string): Promise<void> {
	for (const file of EVAL_FILES) {
		const path = join(root, file.relativePath);
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, file.text);
	}
}

export async function runAgentToolsEval(chat: { baseUrl: string; apiKey?: string; model: string }, options: { taskTimeoutMs?: number; only?: readonly string[]; systemPrompt?: string } = {}): Promise<AgentEvalResult> {
	const runtime = await openEvalAgent({ ...chat, model: chat.model || "eval" }, { systemPrompt: options.systemPrompt ?? AGENT_EVAL_SYSTEM_PROMPT, tools: MOCK_TOOLS });
	try {
		await writeEvalLibrary(runtime.library);
		const scores: AgentScore[] = [];
		for (const task of AGENT_EVAL_TASKS.filter((candidate) => !options.only || options.only.includes(candidate.id))) scores.push(await runTask(runtime.owner, task, options.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS));
		return {
			scores,
			passed: scores.filter((score) => score.ok).length,
			failed: scores.filter((score) => !score.ok).length,
		};
	} finally {
		await runtime.close();
	}
}

export async function runStubAgentToolsEval(): Promise<AgentEvalResult> {
	const stub = await startStubChat();
	try {
		return await runAgentToolsEval({ baseUrl: stub.baseUrl, apiKey: "eval", model: "eval" });
	} finally {
		await stub.close();
	}
}

function print(result: AgentEvalResult): void {
	console.log("Agent / tool-call eval\n");
	for (const score of result.scores) {
		const detail = [
			score.missingTools.length ? `missing ${score.missingTools.join(",")}` : "",
			score.forbiddenHits.length ? `forbid ${score.forbiddenHits.join(",")}` : "",
			score.argMisses.length ? `args ${score.argMisses.join(",")}` : "",
			score.answerMisses.length ? `answer ${score.answerMisses.join(",")}` : "",
			score.wrongFirstSearch ? `first search: ${score.wrongFirstSearch}` : "",
		].filter(Boolean).join("; ");
		console.log(`  ${score.id.padEnd(22)} ${score.ok ? "pass" : "fail"}${detail ? `  ${detail}` : ""}`);
		if (score.error) console.log(`    ${score.error}`);
		if (!score.ok) {
			for (const call of score.calls) {
				console.log(`    ${call.name} ${JSON.stringify(call.args)}`);
			}
		}
	}
	console.log(`\n  passed ${result.passed}  failed ${result.failed}`);
}

async function main(): Promise<void> {
	const live = process.argv.includes("--live");
	if (live) {
		const chat = chatFromEnv();
		if (!chat) throw new Error("DEEPSEEK_API_KEY is required for the live agent eval.");
		console.log(`  ${chat.baseUrl}  ${chat.model}\n`);
		const result = await runAgentToolsEval(chat);
		print(result);
		if (result.failed > 0) process.exit(1);
		return;
	}
	const result = await runStubAgentToolsEval();
	print(result);
	if (result.failed > 0) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	await main();
}
