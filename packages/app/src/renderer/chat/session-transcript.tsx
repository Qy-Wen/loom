import { useMemo } from "react";
import type { Message } from "@ag-ui/core";
import { ChatError } from "@loom/ag-ui-react";
import { ChatView } from "@loom/ag-ui-react/chat-view";
import "@loom/ag-ui-react/markdown.css";
import { displayAssetRefs, storedAssetRefs } from "@loom/agent/composer-asset";
import { isChatErrorMessageId } from "../../shared/chat-error.ts";
import { useLocale } from "../locale.tsx";
import { useAssistantAssetMarkdown } from "./assistant-asset-text.tsx";
import { editableText } from "./chat-content.ts";
import { useChatSession } from "./chat-context.ts";
import { ChatEmptyState } from "./chat-empty.tsx";
import { turnEndReplyIds } from "./chat-turns.ts";
import { useCommandAllows } from "./command-allows.ts";
import type { StoredMessageImage } from "./composer-files.ts";
import { HistoryMessageEditor } from "./history-message-editor.tsx";
import { InlineMessageBody } from "./inline-asset-text.tsx";
import { RunActivity } from "./run-activity.tsx";
import { ToolCallCard } from "./tool-call-views.tsx";
import { useSessionFind } from "./session-find.tsx";

function standaloneImages(content: unknown): StoredMessageImage[] {
	if (!Array.isArray(content)) return [];
	return content.filter((part): part is StoredMessageImage =>
		part?.type === "image" && typeof part.filename === "string"
		&& typeof part.url === "string" && /^loom-asset:\/\/chat-image\/\d+\/\d+\/\d+$/.test(part.url));
}

export function SessionTranscript({ messages, isRunning, libraryRoot, findRequest, onCloseFind }: {
	messages: readonly Message[];
	isRunning: boolean;
	libraryRoot: string;
	findRequest: object | null;
	onCloseFind: () => void;
}) {
	const { threadId, stored, transcript, model, branch } = useChatSession();
	const { allows } = useCommandAllows();
	const { t } = useLocale();
	const markdown = useAssistantAssetMarkdown();
	const turnEnds = useMemo(() => turnEndReplyIds(stored), [stored]);
	const find = useSessionFind(messages, findRequest, onCloseFind);
	const toolProgress = useMemo(() => {
		const map = new Map<string, { startedAt?: number; output?: string }>();
		if (isRunning) for (const message of messages) {
			if (message.role !== "activity" || message.activityType !== "loom.tool_progress" || message.content.hidden === true) continue;
			const { toolCallId, startedAt, text } = message.content;
			if (typeof toolCallId !== "string") continue;
			const progress: { startedAt?: number; output?: string } = {};
			if (typeof startedAt === "number" && Number.isFinite(startedAt)) progress.startedAt = startedAt;
			if (typeof text === "string" && text.length > 0) progress.output = text;
			if (progress.startedAt !== undefined || progress.output !== undefined) map.set(toolCallId, progress);
		}
		return map;
	}, [isRunning, messages]);
	const labels = useMemo(() => ({
		conversation: t.chat.conversation, working: t.chat.working, latest: t.chat.latest,
		earlier: t.chat.earlier, later: t.chat.later, reasoning: t.chat.reasoning, copy: t.common.copy, copied: t.common.copied,
	}), [t]);

	return <ChatView
		messages={messages}
		isRunning={isRunning}
		threadId={threadId}
		historyPageSize={40}
		header={find.header}
		reveal={find.reveal}
		className="loom-chat-view thin-scroll"
		emptyState={<ChatEmptyState />}
		labels={labels}
		slots={{
			markdown,
			userMessage(message, text) {
				const entryId = stored.some((row) => row.role === "user" && row.id === message.id) ? message.id : undefined;
				const record = entryId ? transcript.find((row) => row.id === entryId) : undefined;
				const assets = displayAssetRefs(text, storedAssetRefs(record?.attachments));
				const images = standaloneImages(record?.content);
				if (entryId && branch.editingId === entryId) return {
					replacement: <HistoryMessageEditor
						key={entryId}
						model={model}
						text={text}
						assets={assets}
						images={images}
						busy={branch.busy}
						error={branch.error}
						onCancel={branch.cancelEdit}
						onSend={branch.commitEdit}
					/>,
				};
				return {
					content: assets.length || images.length ? <>
						{images.length > 0 && <div className="session-message-images">
							{images.map(({ filename, url }) => <img key={url} src={url} alt={filename} loading="lazy" />)}
						</div>}
						{text && <InlineMessageBody text={text} assets={assets} />}
					</> : undefined,
					actions: entryId && (images.length > 0 || editableText(text)) && !branch.busy && <button type="button" aria-label={t.common.edit} data-tooltip={t.common.edit} onClick={() => branch.edit(entryId)}>
						<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m14 5 5 5M4 20l4.5-1 11-11a2 2 0 0 0-5-5l-11 11L4 20Z" /></svg>
					</button>,
				};
			},
			assistantMessage(message, text) {
				if (isChatErrorMessageId(message.id)) return {
					replacement: <ChatError label={t.chat.requestFailed} message={text} />,
				};
				if (!turnEnds.has(message.id) || branch.busy) return;
				return {
					actions: <button type="button" aria-label={t.chat.fork} data-tooltip={t.chat.fork} onClick={() => branch.fork(message.id)}>
						<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
							<circle cx="6" cy="18" r="3" /><circle cx="18" cy="6" r="3" />
							<path d="M6 3v12M18 9a9 9 0 0 1-9 9" />
						</svg>
					</button>,
				};
			},
			tool: ({ call, result }) => {
				const progress = toolProgress.get(call.id);
				return <ToolCallCard name={call.function.name} parameters={call.function.arguments} result={result}
					toolCallId={call.id} startedAt={progress?.startedAt} liveOutput={progress?.output} libraryRoot={libraryRoot} allows={allows} />;
			},
			activity: (message) => message.activityType === "loom.tool_progress" ? null : <RunActivity message={message} />,
		}}
	/>;
}
