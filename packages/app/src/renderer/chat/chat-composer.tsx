import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChatError, ComposerForm } from "@loom/ag-ui-react";
import { contentWithPlacedAssets } from "@loom/agent/attachments";
import { failureShownInHistory, formatChatError } from "../../shared/chat-error.ts";
import type { AssetRefAttachment, ComposerReference, ComposerImageInput } from "@loom/agent";
import type { QueuedChatMessage, RecalledChatDraft, SessionCompactionResult } from "../../shared/ipc.ts";
import { assetRefBlocks, displayAssetRefs, storedAssetRefs, stripInlineAssetRefs } from "@loom/agent/composer-asset";
import { AssetThumbnail, type AssetPreview } from "../assets/asset-thumbnail.tsx";
import { useLocale } from "../locale.tsx";
import { AgentPermissionSelect } from "./agent-permission.tsx";
import { ChatViewContext, ComposerActionsContext, useChatSession, type PendingEdit } from "./chat-context.ts";
import { editableText, placedChips } from "./chat-content.ts";
import { AddFilesButton, ComposerTextArea } from "./chat-composer-input.tsx";
import { ComposerImageNotice, ComposerImagePreviews, ComposerImageThumbnail, useComposerDraft } from "./composer-draft.tsx";
import { asDraftImage, composerAttachmentError, draftImageInputs } from "./composer-files.ts";
import { ContextIndicator } from "./chat-context-usage.tsx";
import { SessionModelSelect } from "./chat-model-select.tsx";
import { hasImageAsset } from "./image-support.ts";
import { focusInlineEditor, readInlineEditor, rememberComposerAsset } from "./inline-asset-text.tsx";

/** Enter while a run is active queues a follow-up. Empty input keeps Stop; text or an asset restores Send. */
export function FollowUpInput({ onSubmitMessage, isRunning, onStop, queued, onResumeQueue, onDismissQueued }: {
	onSubmitMessage: (text: string) => Promise<unknown>;
	isRunning: boolean;
	onStop: () => void;
	queued: readonly QueuedChatMessage[];
	onResumeQueue: () => Promise<unknown>;
	onDismissQueued: (id: string) => void;
}) {
	const { t } = useLocale();
	const { threadId, branch, runError, pendingEdit, editSubmitted, draftRequest, draftApplied, stored, transcript, usage, model, onModelChanged } = useChatSession();
	const { connecting, threadReady } = useContext(ChatViewContext);
	const { value, setValue: onChange, assets, images, setImages, removeImage, actions, dropHandlers, editorRef, error: attachmentError, setError: setAttachmentError, read } = useComposerDraft({ acceptsReferences: branch.editingId === null });
	const [recalled, setRecalled] = useState<{ threadId: string; draft: RecalledChatDraft }[]>([]);
	const [recalling, setRecalling] = useState(false);
	const [compactionFeedback, setCompactionFeedback] = useState<{ result: SessionCompactionResult } | { error: string } | null>(null);
	const pendingCompactions = useRef(new Set<string>());
	const [compactionEpoch, setCompactionEpoch] = useState(0);
	const hasAttachments = assets.length > 0 || images.length > 0;
	const hasDraft = editableText(value) || hasAttachments;
	const bareSlash = value.trim() === "/" && !hasAttachments;
	const queuePaused = !isRunning && queued.length > 0;
	const compacting = useMemo(() => pendingCompactions.current.has(threadId), [compactionEpoch, threadId]);
	async function stageAttachments(id: string, chips: ComposerReference[], images: ComposerImageInput[]) {
		const staged = await window.loom.stageComposerAssets(id, chips, images);
		if (images.length > 0 && staged !== true) throw new Error(t.chat.restartToAttach);
	}
	useEffect(() => {
		setCompactionFeedback(null);
	}, [threadId]);
	const submittedEdit = useRef<PendingEdit | null>(null);
	useEffect(() => {
		// A controlled thread switch connects asynchronously. Never send through the old thread's callback.
		if (!pendingEdit || pendingEdit.threadId !== threadId || !threadReady || connecting || isRunning || compacting || submittedEdit.current === pendingEdit) return;
		submittedEdit.current = pendingEdit;
		void (async () => {
			const text = pendingEdit.text;
			const chips = assetRefBlocks(text);
			try {
				await stageAttachments(threadId, chips, pendingEdit.images);
			} catch (cause) {
				editSubmitted(pendingEdit);
				if (activeThread.current !== pendingEdit.threadId) return;
				setAttachmentError(composerAttachmentError(cause, t.chat));
				onChange(text);
				setImages(pendingEdit.images.map(asDraftImage));
				return;
			}
			if (activeThread.current !== pendingEdit.threadId) {
				editSubmitted(pendingEdit);
				return;
			}
			editSubmitted(pendingEdit);
			void onSubmitMessage(contentWithPlacedAssets(text, chips) || "\u200b");
		})();
	}, [pendingEdit, editSubmitted, threadId, threadReady, connecting, isRunning, compacting, onSubmitMessage, onChange, setImages, t.chat]);

	useLayoutEffect(() => {
		// A suggestion replaces an empty draft only. Typed text or attached files are never overwritten.
		if (!draftRequest || draftRequest.threadId !== threadId) return;
		const editor = editorRef.current;
		if (!editor) return;
		if (!readInlineEditor(editor) && !images.length) onChange(draftRequest.text);
		draftApplied(draftRequest);
		requestAnimationFrame(() => {
			const current = editorRef.current;
			if (current?.isConnected) focusInlineEditor(current, current.lastChild);
		});
	}, [draftRequest]);

	useLayoutEffect(() => {
		const entries = recalled.filter((entry) => entry.threadId === threadId);
		if (!entries.length) return;
		const editor = editorRef.current;
		const text = editor ? readInlineEditor(editor) : value;
		const restoredImages = entries.flatMap(({ draft }) => draft.images.map(asDraftImage));
		onChange([text, ...entries.map(({ draft }) => draft.text)].filter(Boolean).join("\n\n"));
		setImages((current) => [...current, ...restoredImages]);
		setRecalled((current) => current.filter((entry) => !entries.includes(entry)));
		requestAnimationFrame(() => {
			if (activeThread.current === threadId && editor?.isConnected) focusInlineEditor(editor, editor.lastChild);
		});
	}, [threadId, recalled]);

	useEffect(() => {
		for (const message of transcript) {
			if (!("attachments" in message)) continue;
			for (const asset of storedAssetRefs(message.attachments)) rememberComposerAsset(asset);
		}
	}, [transcript]);

	const submitting = useRef(false);
	const activeThread = useRef(threadId);
	activeThread.current = threadId;
	const running = useRef(isRunning);
	running.current = isRunning;
	async function recallQueued(id: string) {
		if (recalling || submitting.current) return;
		setRecalling(true);
		try {
			const draft = await window.loom.cancelFollowUp(threadId, id);
			if (!draft) return;
			onDismissQueued(id);
			setRecalled((entries) => [...entries, { threadId, draft }]);
		} catch {
			if (activeThread.current === threadId) setAttachmentError(t.chat.recallQueuedFailed);
		} finally {
			setRecalling(false);
		}
	}
	const deliver = (shortcut?: "/compact") => {
		if (submitting.current || recalling || queuePaused || pendingCompactions.current.has(threadId)) return;
		const { text: raw, assets: assetPayload, images: imagePayload } = read();
		const text = editableText(raw) ? raw : "";
		const hasPayloadAttachments = assetPayload.length > 0 || imagePayload.length > 0;
		if (!text && !hasPayloadAttachments) return;
		if (!threadReady) {
			onChange(raw);
			return;
		}
		const command = hasPayloadAttachments ? "" : raw.trim();
		if (shortcut && (!command.startsWith("/") || !shortcut.startsWith(raw.trimStart()))) return;
		if ((shortcut ?? command) === "/compact") {
			pendingCompactions.current.add(threadId);
			setCompactionEpoch((epoch) => epoch + 1);
			if (shortcut) editorRef.current?.focus();
			setAttachmentError(null);
			setCompactionFeedback(null);
			onChange("");
			void (async () => {
				try {
					const result = await window.loom.compactSession(threadId);
					if (activeThread.current === threadId) setCompactionFeedback({ result });
				} catch (cause) {
					if (activeThread.current === threadId) setCompactionFeedback({ error: formatChatError(cause) });
				} finally {
					pendingCompactions.current.delete(threadId);
					setCompactionEpoch((epoch) => epoch + 1);
				}
			})();
			return;
		}
		if (command === "/") return;
		setCompactionFeedback(null);
		submitting.current = true;
		void (async () => {
			try {
				await stageAttachments(threadId, placedChips(assetPayload), await draftImageInputs(imagePayload));
				if (activeThread.current !== threadId) return;
				setAttachmentError(null);
				const body = contentWithPlacedAssets(text, placedChips(assetPayload));
				const sentImageIds = new Set(imagePayload.map((image) => image.id));
				const clearSent = () => {
					onChange("");
					setImages((current) => current.filter((image) => !sentImageIds.has(image.id)));
				};
				if (!running.current) {
					clearSent();
					void onSubmitMessage(body || "\u200b");
					return;
				}
				await window.loom.followUp(threadId, body, crypto.randomUUID());
				if (activeThread.current === threadId) clearSent();
			} catch (cause) {
				if (activeThread.current !== threadId) return;
				setAttachmentError(cause instanceof Error && cause.message.endsWith("queue_paused") ? t.chat.queuePaused : composerAttachmentError(cause, t.chat));
				onChange(raw);
			} finally {
				submitting.current = false;
			}
		})();
	};

	return (
		<ComposerActionsContext.Provider value={actions}>
		<div className="session-follow-up-slot" {...dropHandlers}>
			{runError !== null && !failureShownInHistory(stored, runError) && (
				<ChatError
					label={t.chat.requestFailed}
					message={runError.trim() === "no_model" ? t.chat.modelRequired
						: runError === "queue_paused" ? t.chat.queuePaused
						: runError === "queue_empty" ? t.chat.queueEmpty : formatChatError(runError)}
				/>
			)}
			{branch?.error && !branch.editingId && <div className="session-branch-note session-branch-error">{branch.error}</div>}
			{attachmentError && <div className="session-branch-note session-branch-error">{attachmentError}</div>}
			{compacting
				? <div className="session-branch-note" role="status">{t.chat.compaction.pending}</div>
				: compactionFeedback && ("error" in compactionFeedback
					? <ChatError label={t.chat.compaction.failed} message={compactionFeedback.error} />
					: <div className="session-branch-note" role="status">{t.chat.compaction[compactionFeedback.result]}</div>)}
			{(images.length > 0 || hasImageAsset(assets)) && <ComposerImageNotice model={model} />}
			{queued.length > 0 && (
				<section className="session-follow-up" aria-label={t.chat.queued}>
					<div className="session-follow-up-header">
						<div className="session-follow-up-label">{queuePaused ? t.chat.queuePaused : t.chat.queued}</div>
						{queuePaused && <button type="button" className="session-follow-up-resume" disabled={!threadReady || recalling || compacting}
							onClick={() => { void onResumeQueue(); }}>{t.chat.resumeQueue}</button>}
					</div>
					<ol>
						{queued.map((item) => {
							const refs = displayAssetRefs(item.text, []);
							const libraryImages = refs.filter((asset): asset is AssetRefAttachment => asset.type === "asset_ref" && asset.assetType === "image")
								.map((asset): AssetPreview => ({ assetId: asset.assetId, filename: asset.path.split("/").pop() || asset.path, type: "image" }));
							const label = stripInlineAssetRefs(item.text).trim() || [...refs.map((ref) => ref.path.split("/").pop() || ref.path), ...item.images.map((image) => image.filename)].join(", ");
							return <li key={item.id}>
								<span>{label}</span>
								{(item.images.length > 0 || libraryImages.length > 0) && <div className="session-follow-up-images">
										{item.images.map((image) => <ComposerImageThumbnail key={image.url} image={image} />)}
									{libraryImages.map((image) => <AssetThumbnail key={image.assetId} asset={image} alt={image.filename} />)}
								</div>}
								<button type="button" className="session-follow-up-remove" aria-label={t.chat.recallQueued} data-tooltip={t.chat.recallQueued} disabled={recalling} onClick={() => void recallQueued(item.id)}>×</button>
							</li>;
						})}
					</ol>
				</section>
			)}
			<ComposerForm
				editor={<>
					<ComposerImagePreviews images={images} onRemove={removeImage} />
					<ComposerTextArea
						value={value}
						onChange={onChange}
						compactAvailable={!hasAttachments && !queuePaused}
						compactDisabled={!threadReady || compacting}
						onCompact={() => deliver("/compact")}
					/>
				</>}
				leading={<AddFilesButton />}
				controls={<div className="session-composer-meta">
					<AgentPermissionSelect />
					<SessionModelSelect sessionId={threadId} model={model} onChange={onModelChanged} disabled={isRunning} />
					<ContextIndicator context={usage} />
				</div>}
				onSubmit={() => deliver()}
				submitDisabled={!hasDraft || !threadReady || bareSlash || compacting || queuePaused || recalling}
				onStop={isRunning && (!hasDraft || bareSlash) ? onStop : undefined}
				labels={{ send: t.chat.send, stop: t.chat.stop }}
			/>
		</div>
		</ComposerActionsContext.Provider>
	);
}
