import type { Message, ToolCall } from "@ag-ui/core";
import type { LoomTranscriptMessage } from "@loom/agent";
import { CHAT_ERROR_ID_PREFIX, formatChatError } from "./chat-error.ts";
import { toolResultParts } from "./tool-result-content.ts";

export function toolResultMetadata(isError: unknown, durationMs: unknown): Message["metadata"] {
	const duration = typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : undefined;
	if (isError !== true && duration === undefined) return undefined;
	return { ...(isError === true ? { "loom.toolError": true } : {}), ...(duration === undefined ? {} : { "loom.toolDurationMs": duration }) };
}

export function toolResultContent(content: unknown): string {
	return Array.isArray(content) && toolResultParts(content) ? JSON.stringify({ content }) : transcriptText(content);
}

export function transcriptText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return content == null ? "" : String(content);
	return content
		.map((part) => {
			if (typeof part === "string") return part;
			if (typeof part !== "object" || part === null) return "";
			const record = part as { text?: unknown };
			return typeof record.text === "string" ? record.text : "";
		})
		.join("");
}

/** Non-redacted thinking text. Signatures stay on the transcript and are not copied. */
function visibleThinking(content: unknown): string {
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => {
			if (typeof part !== "object" || part === null) return "";
			const record = part as { type?: unknown; thinking?: unknown; redacted?: unknown };
			if (record.type !== "thinking" || record.redacted === true || typeof record.thinking !== "string") return "";
			return record.thinking;
		})
		.filter((text) => text.trim().length > 0)
		.join("\n\n");
}

function assistantToolCalls(content: unknown): ToolCall[] {
	if (!Array.isArray(content)) return [];
	const calls: ToolCall[] = [];
	for (const part of content) {
		if (typeof part !== "object" || part === null) continue;
		const record = part as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
		if (record.type !== "toolCall" || typeof record.id !== "string" || typeof record.name !== "string") continue;
		calls.push({
			id: record.id,
			type: "function",
			function: {
				name: record.name,
				arguments: typeof record.arguments === "string" ? record.arguments : JSON.stringify(record.arguments ?? {}),
			},
		});
	}
	return calls;
}

function assistantStop(message: LoomTranscriptMessage): string | undefined {
	return typeof message.stopReason === "string" ? message.stopReason : undefined;
}

function isIncompleteTerminalAssistant(message: LoomTranscriptMessage): boolean {
	const stop = assistantStop(message);
	return message.role === "assistant" && (stop === "error" || stop === "aborted" || stop === "deferred");
}

/** Failed or cancelled assistant rows with nothing to show. Retries persist one of these per attempt. */
function isBlankTerminalAssistant(message: LoomTranscriptMessage): boolean {
	if (!isIncompleteTerminalAssistant(message)) return false;
	if (transcriptText(message.content).trim()) return false;
	if (visibleThinking(message.content)) return false;
	return true;
}

function pushAssistant(out: Message[], message: LoomTranscriptMessage, id: string): void {
	const thinking = visibleThinking(message.content);
	if (thinking) out.push({ id: `${id}-thinking`, role: "reasoning", content: thinking });
	const toolCalls = isIncompleteTerminalAssistant(message) ? [] : assistantToolCalls(message.content);
	out.push({
		id,
		role: "assistant",
		content: transcriptText(message.content),
		...(toolCalls.length ? { toolCalls } : {}),
	});
}

/** Map persisted pi/Loom transcript messages into AG-UI chat messages. */
export function toAgUiMessages(messages: LoomTranscriptMessage[]): Message[] {
	const out: Message[] = [];
	for (let index = 0; index < messages.length; index++) {
		const message = messages[index]!;
		const id = typeof message.id === "string" && message.id ? message.id : `loom-${index}`;
		if (message.role === "user") {
			out.push({ id, role: "user", content: userBubbleContent(message), ...(typeof message.clientMessageId === "string" && message.clientMessageId ? { metadata: { "loom.clientMessageId": message.clientMessageId } } : {}) });
			continue;
		}
		if (message.role === "assistant" && isBlankTerminalAssistant(message)) {
			let end = index;
			while (end + 1 < messages.length && isBlankTerminalAssistant(messages[end + 1]!)) end++;
			const next = messages[end + 1];
			const recovered = next?.role === "assistant" && !isBlankTerminalAssistant(next);
			if (!recovered) {
				let failure = messages[end]!;
				for (let cursor = end; cursor >= index; cursor--) {
					if (assistantStop(messages[cursor]!) === "error") {
						failure = messages[cursor]!;
						break;
					}
				}
				if (assistantStop(failure) === "error") {
					const failureId = typeof failure.id === "string" && failure.id ? failure.id : `loom-${end}`;
					const detail = typeof failure.errorMessage === "string" ? failure.errorMessage : "";
					out.push({
						id: `${CHAT_ERROR_ID_PREFIX}${failureId}`,
						role: "assistant",
						content: formatChatError(detail),
					});
				}
			}
			index = end;
			continue;
		}
		if (message.role === "assistant") {
			pushAssistant(out, message, id);
			continue;
		}
		if (message.role === "compactionSummary") {
			const summary = typeof message.summary === "string" ? message.summary : "";
			const tokens = typeof message.tokensBefore === "number" ? message.tokensBefore : undefined;
			const note = tokens !== undefined
				? `Context compacted from ~${tokens.toLocaleString()} tokens.`
				: "Context compacted.";
			out.push({ id, role: "assistant", content: `${note}\n\n${summary}` });
			continue;
		}
		if (message.role === "toolResult" || message.role === "tool") {
			const metadata = toolResultMetadata(message.isError, message.durationMs);
			out.push({
				id,
				role: "tool",
				toolCallId: String(message.toolCallId ?? id),
				content: toolResultContent(message.content),
				...(metadata ? { metadata } : {}),
			});
		}
	}
	return out;
}

function userBubbleContent(message: LoomTranscriptMessage): string {
	return transcriptText(message.displayContent ?? message.content).replaceAll("\u200b", "");
}

/** Rename the streamed answer and its reasoning together when durable assigns the entry ID. */
export function adoptMessageId(messages: readonly Message[], fromId: string, entryId: string): Message[] | null {
	if (fromId === entryId || !messages.some((message) => message.id === fromId || message.id === `${fromId}-thinking`)) return null;
	return messages.map((message) => {
		if (message.id === fromId) return { ...message, id: entryId };
		if (message.id === `${fromId}-thinking`) return { ...message, id: `${entryId}-thinking` };
		return message;
	});
}

/** Keep saved rows in order and use shared IDs to place live-only rows. */
export function mergeChatMessages(stored: Message[], live: readonly Message[]): Message[] {
	if (live.length === 0) return stored;
	const committed = new Map(stored.map((message, index) => [message.id, index]));
	stored.forEach((message, index) => {
		const clientId = message.metadata?.["loom.clientMessageId"];
		if (typeof clientId === "string" && !committed.has(clientId)) committed.set(clientId, index);
	});

	// Place each live-only row before the next committed row in the stream, or at the end.
	const before = new Map<number, Message[]>();
	let next = stored.length;
	for (let index = live.length - 1; index >= 0; index--) {
		const message = live[index]!;
		const position = committed.get(message.id);
		if (position !== undefined) {
			next = position;
			continue;
		}
		const rows = before.get(next);
		if (rows) rows.push(message);
		else before.set(next, [message]);
	}

	const byId = new Map(live.map((message) => [message.id, message]));
	const history = stored.map((message) => {
		const current = byId.get(message.id);
		if (message.role !== "assistant" || current?.role !== "assistant") return message;
		// Specialist activity can add child calls to an already committed parent row.
		const calls = new Set(message.toolCalls?.map((call) => call.id));
		const added = current.toolCalls?.filter((call) => !calls.has(call.id)) ?? [];
		return added.length ? { ...message, toolCalls: [...(message.toolCalls ?? []), ...added] } : message;
	});
	return history.flatMap((message, index) => {
		const rows = before.get(index);
		return rows ? [...rows.reverse(), message] : [message];
	}).concat(before.get(stored.length)?.reverse() ?? []);
}
