import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Message } from "@ag-ui/core";
import { ChatError, ComposerForm } from "@loom/ag-ui-react";
import { contentWithPlacedAssets } from "@loom/agent/attachments";
import { failureShownInHistory, formatChatError } from "../../shared/chat-error.ts";
import type { AssetRefAttachment, ComposerReference, ComposerImageInput } from "@loom/agent";
import type { SessionCompactionResult } from "../../shared/ipc.ts";
import { assetRefBlocks, storedAssetRefs, stripInlineAssetRefs } from "@loom/agent/composer-asset";
import { AssetThumbnail, type AssetPreview } from "../assets/asset-thumbnail.tsx";
import { useLocale } from "../locale.tsx";
import { AgentPermissionSelect } from "./agent-permission.tsx";
import { ChatViewContext, ComposerActionsContext, useChatSession, type PendingEdit } from "./chat-context.ts";
import { editableText, placedChips } from "./chat-content.ts";
import { AddFilesButton, ComposerTextArea } from "./chat-composer-input.tsx";
import { ComposerImageNotice, ComposerImagePreviews, ComposerImageThumbnail, useComposerDraft } from "./composer-draft.tsx";
import { asDraftImage, composerAttachmentError, draftImageInputs, type DraftComposerImage } from "./composer-files.ts";
import { ContextIndicator } from "./chat-context-usage.tsx";
import { SessionModelSelect } from "./chat-model-select.tsx";
import { hasImageAsset } from "./image-support.ts";
import { focusInlineEditor, readInlineEditor, rememberComposerAsset } from "./inline-asset-text.tsx";

/** `ready` once the main process has admitted it, i.e. it can be withdrawn. */
type QueuedFollowUp = { id: string; label: string; ready: boolean; images: (DraftComposerImage | AssetPreview)[] };

function reconcileQueued(items: QueuedFollowUp[], messages: readonly Message[]): QueuedFollowUp[] {
	const admitted = new Set(messages.map((message) => message.metadata?.["loom.clientMessageId"]));
	const next = items.filter((item) => !admitted.has(item.id));
	return next.length === items.length ? items : next;
}

/** Enter while a run is active queues a follow-up. Empty input keeps Stop; text or an asset restores Send. */
export function FollowUpInput({ onSubmitMessage, isRunning, onStop }: {
	onSubmitMessage: (text: string) => Promise<unknown>;
	isRunning: boolean;
	onStop: () => void;
}) {
	const { t } = useLocale();
	const { threadId, branch, runError, pendingEdit, editSubmitted, draftRequest, draftApplied, stored, transcript, usage, model, onModelChanged } = useChatSession();
	const { messages: visible, connecting, threadReady } = useContext(ChatViewContext);
	const { value, setValue: onChange, assets, images, setImages, removeImage, actions, dropHandlers, editorRef, error: attachmentError, setError: setAttachmentError, read } = useComposerDraft({ acceptsReferences: branch.editingId === null });
	const [queued, setQueued] = useState<QueuedFollowUp[]>([]);
	const [compactionFeedback, setCompactionFeedback] = useState<{ result: SessionCompactionResult } | { error: string } | null>(null);
	const pendingCompactions = useRef(new Set<string>());
	const [compactionEpoch, setCompactionEpoch] = useState(0);
	const hasAttachments = assets.length > 0 || images.length > 0;
	const hasDraft = editableText(value) || hasAttachments;
	const bareSlash = value.trim() === "/" && !hasAttachments;
	const compacting = useMemo(() => pendingCompactions.current.has(threadId), [compactionEpoch, threadId]);
	async function stageAttachments(id: string, chips: ComposerReference[], images: ComposerImageInput[]) {
		const staged = await window.loom.stageComposerAssets(id, chips, images);
		if (images.length > 0 && staged !== true) throw new Error(t.chat.restartToAttach);
	}
	useEffect(() => {
		setQueued([]);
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

	useEffect(() => {
		if (queued.length === 0) return;
		if (!isRunning) {
			setQueued([]);
			return;
		}
		const next = reconcileQueued(queued, visible);
		if (next !== queued) setQueued(next);
	}, [isRunning, visible, queued]);

	useEffect(() => {
		for (const message of transcript) {
			if (!("attachments" in message)) continue;
			for (const asset of storedAssetRefs(message.attachments)) rememberComposerAsset(asset);
		}
	}, [transcript]);

	const removeQueued = (clientMessageId: string) => {
		void window.loom.cancelFollowUp(threadId, clientMessageId).then((removed) => {
			// Too late means it was already placed; transcript reconciliation drops the row.
			if (removed && activeThread.current === threadId) setQueued((items) => items.filter((item) => item.id !== clientMessageId));
		}).catch(() => {});
	};

	const submitting = useRef(false);
	const activeThread = useRef(threadId);
	activeThread.current = threadId;
	const running = useRef(isRunning);
	running.current = isRunning;
	const deliver = (shortcut?: "/compact") => {
		if (submitting.current || pendingCompactions.current.has(threadId)) return;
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
			let queuedId: string | null = null;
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
				queuedId = crypto.randomUUID();
				const visibleText = stripInlineAssetRefs(body).trim();
				const label = visibleText || [...assetPayload.map((asset) => asset.path.split("/").pop() || asset.path), ...imagePayload.map((image) => image.filename)].join(", ");
				const libraryImages = assetPayload
					.filter((asset): asset is AssetRefAttachment => asset.type === "asset_ref" && asset.assetType === "image")
					.map((asset): AssetPreview => ({ assetId: asset.assetId, filename: asset.path.split("/").pop() || asset.path, type: "image" }));
				const queued: QueuedFollowUp = { id: queuedId, label, ready: false, images: [...imagePayload, ...libraryImages] };
				setQueued((items) => [...items, queued]);
				await window.loom.followUp(threadId, body, queuedId);
				setQueued((items) => items.map((item) => item.id === queued.id ? { ...item, ready: true } : item));
				if (activeThread.current === threadId) clearSent();
			} catch (cause) {
				if (activeThread.current !== threadId) return;
				if (queuedId) setQueued((items) => items.filter((item) => item.id !== queuedId));
				setAttachmentError(composerAttachmentError(cause, t.chat));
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
					message={runError.trim() === "no_model" ? t.chat.modelRequired : formatChatError(runError)}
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
					<div className="session-follow-up-label">{t.chat.queued}</div>
					<ol>
						{queued.map((item) => (
							<li key={item.id}>
								<span>{item.label}</span>
								{item.images.length > 0 && <div className="session-follow-up-images">
									{item.images.map((image) => "assetId" in image
										? <AssetThumbnail key={image.assetId} asset={image} alt={image.filename} />
											: <ComposerImageThumbnail key={image.id} image={image} />)}
								</div>}
								<button type="button" className="session-follow-up-remove" aria-label={t.chat.removeQueued} data-tooltip={t.chat.removeQueued} disabled={!item.ready} onClick={() => removeQueued(item.id)}>×</button>
							</li>
						))}
					</ol>
				</section>
			)}
			<ComposerForm
				editor={<>
					<ComposerImagePreviews images={images} onRemove={removeImage} />
					<ComposerTextArea
						value={value}
						onChange={onChange}
						compactAvailable={!hasAttachments}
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
				submitDisabled={!hasDraft || !threadReady || bareSlash || compacting}
				onStop={isRunning && (!hasDraft || bareSlash) ? onStop : undefined}
				labels={{ send: t.chat.send, stop: t.chat.stop }}
			/>
		</div>
		</ComposerActionsContext.Provider>
	);
}
