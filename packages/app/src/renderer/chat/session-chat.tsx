import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Message } from "@ag-ui/core";
import type { AgentEndpoint } from "../../shared/ipc.ts";
import type { ComposerReference, LoomContextUsage, LoomSessionModel, LoomSessionRecord, LoomTranscriptMessage } from "@loom/agent";
import { mergeChatMessages, toAgUiMessages } from "../../shared/ag-ui-messages.ts";
import { useLocale } from "../locale.tsx";
import { ChatSessionContext, ChatViewContext, useChatSession, type BranchActions, type DraftRequest, type PendingEdit } from "./chat-context.ts";
import { SessionTranscript } from "./session-transcript.tsx";
import { FollowUpInput } from "./chat-composer.tsx";
import { useChatStream } from "./use-chat-stream.ts";
import { useConfirmation } from "../components/confirm-dialog.tsx";

function errorText(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause);
}

export function SessionChat({
	endpoint,
	libraryRoot,
	threadId,
	messages,
	context,
	model,
	composerAttach,
	onComposerAttachApplied,
	onSessionRecord,
	onHistoryChanged,
	onForked,
	onOpenSettings,
	findRequest,
	onCloseFind,
}: {
	endpoint: AgentEndpoint;
	libraryRoot: string;
	threadId: string;
	messages: LoomTranscriptMessage[];
	context: LoomContextUsage | null;
	model: LoomSessionModel | undefined;
	composerAttach: ComposerReference | null;
	onComposerAttachApplied: () => void;
	onSessionRecord: (record: LoomSessionRecord) => void;
	onHistoryChanged: () => void;
	onForked: (record: LoomSessionRecord) => void;
	onOpenSettings: () => void;
	findRequest: object | null;
	onCloseFind: () => void;
}): React.JSX.Element {
	const { t } = useLocale();
	const { confirm } = useConfirmation(threadId);
	const stored = useMemo(() => toAgUiMessages(messages), [messages]);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [pendingEdit, setPendingEdit] = useState<PendingEdit | null>(null);
	const [draftRequest, setDraftRequest] = useState<DraftRequest | null>(null);
	const editingRef = useRef<string | null>(null);
	const activeThread = useRef(threadId);
	activeThread.current = threadId;
	const draftApplied = useCallback((request: DraftRequest) => setDraftRequest((current) => current === request ? null : current), []);
	const editSubmitted = useCallback((edit: PendingEdit) => setPendingEdit((current) => current === edit ? null : current), []);
	const onRecord = useRef(onSessionRecord);
	const onFork = useRef(onForked);
	onRecord.current = onSessionRecord;
	onFork.current = onForked;
	const stream = useChatStream(endpoint, threadId, onHistoryChanged);
	const pendingMessage = useMemo<Message | null>(() => (
		pendingEdit && pendingEdit.threadId === threadId && stream.messages.length === 0
			? { id: `pending-edit-${threadId}`, role: "user", content: pendingEdit.text.replaceAll("\u200b", "") }
			: null
	), [pendingEdit, threadId, stream.messages.length]);
	const visible = useMemo(() => {
		const merged = mergeChatMessages(stored, stream.messages);
		return pendingMessage ? [...merged, pendingMessage] : merged;
	}, [stored, stream.messages, pendingMessage]);

	useEffect(() => {
		editingRef.current = null;
		setEditingId(null);
		setError(null);
		setBusy(false);
		setDraftRequest(null);
	}, [threadId]);

	const actions = useMemo<BranchActions>(() => ({
		busy,
		editingId,
		error,
		edit(entryId) {
			editingRef.current = entryId;
			setEditingId(entryId);
			setError(null);
		},
		cancelEdit() {
			editingRef.current = null;
			setEditingId(null);
			setError(null);
		},
		async fork(entryId) {
			if (!await confirm({
				title: t.chat.forkTitle,
				description: t.chat.forkConfirm,
				confirmLabel: t.chat.forkAction,
			}) || activeThread.current !== threadId) return;
			setBusy(true);
			setError(null);
			try {
				const record = await window.loom.forkAfter(threadId, entryId);
				if (activeThread.current !== threadId) return;
				onFork.current(record);
			} catch (cause) {
				setError(errorText(cause));
			} finally {
				setBusy(false);
			}
		},
		async commitEdit(text, images, model) {
			const entryId = editingRef.current;
			if (!entryId || activeThread.current !== threadId) return;
			setBusy(true);
			setError(null);
			try {
				const record = await window.loom.branchBefore(threadId, entryId, model);
				if (activeThread.current !== threadId) return;
				editingRef.current = null;
				setEditingId(null);
				setPendingEdit({ threadId: record.id, text, images });
				onRecord.current(record);
			} catch (cause) {
				setError(errorText(cause));
			} finally {
				setBusy(false);
			}
		},
	}), [busy, editingId, error, threadId, confirm, t.chat.forkTitle, t.chat.forkConfirm, t.chat.forkAction]);

	const onModelChanged = useCallback(() => { void onHistoryChanged(); }, [onHistoryChanged]);
	const sessionValue = useMemo(() => ({
		threadId, stored, transcript: messages, branch: actions, runError: stream.error, pendingEdit, editSubmitted,
		composerAttach, onComposerAttachApplied, requestDraft: setDraftRequest, draftRequest, draftApplied,
		onOpenSettings, usage: context, model, onModelChanged,
	}), [
		threadId, stored, messages, actions, stream.error, pendingEdit, editSubmitted,
		composerAttach, onComposerAttachApplied, draftRequest, draftApplied,
		onOpenSettings, context, model, onModelChanged,
	]);
	const viewValue = useMemo(() => ({
		messages: visible, connecting: stream.connecting, threadReady: !stream.connecting,
	}), [visible, stream.connecting]);

	return (
		<ChatSessionContext.Provider value={sessionValue}>
			<ChatViewContext.Provider value={viewValue}>
				<div className="session-chat-shell">
					<SessionTranscript key={threadId} messages={visible} isRunning={stream.isRunning || pendingMessage !== null} libraryRoot={libraryRoot} findRequest={findRequest} onCloseFind={onCloseFind} />
					<FollowUpInput onSubmitMessage={stream.send} isRunning={stream.isRunning} onStop={stream.stop}
						queued={stream.queued} onResumeQueue={stream.resumeQueue} onDismissQueued={stream.dismissQueued} />
				</div>
			</ChatViewContext.Provider>
		</ChatSessionContext.Provider>
	);
}
