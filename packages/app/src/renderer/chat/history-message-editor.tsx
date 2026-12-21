import { ComposerForm } from "@loom/ag-ui-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { LoomSessionModel, LoomUserAttachment } from "@loom/agent";
import { contentWithPlacedAssets } from "@loom/agent/attachments";
import type { ComposerImageInput } from "@loom/agent/composer-image";
import { useLocale } from "../locale.tsx";
import { AgentPermissionSelect } from "./agent-permission.tsx";
import { ChatModelSelect } from "./chat-model-select.tsx";
import { editableText, placedChips } from "./chat-content.ts";
import { AddFilesButton, ComposerTextArea } from "./chat-composer-input.tsx";
import { ComposerActionsContext } from "./chat-context.ts";
import { ComposerImageNotice, ComposerImagePreviews, useComposerDraft } from "./composer-draft.tsx";
import { draftImageInputs, type StoredMessageImage } from "./composer-files.ts";
import { hasImageAsset } from "./image-support.ts";

export function HistoryMessageEditor({ text, assets, images, model, busy, error, onCancel, onSend }: {
	text: string;
	assets: readonly LoomUserAttachment[];
	images: readonly StoredMessageImage[];
	model: LoomSessionModel | undefined;
	busy: boolean;
	error: string | null;
	onCancel: () => void;
	onSend: (text: string, images: ComposerImageInput[], model: LoomSessionModel | undefined) => Promise<void>;
}): React.JSX.Element {
	const { t } = useLocale();
	const editorRow = useRef<HTMLDivElement>(null);
	const [sending, setSending] = useState(false);
	const disabled = busy || sending;
	const draft = useComposerDraft({ initialText: text, initialAssets: assets, initialImages: images, acceptsReferences: true, disabled });
	const [draftModel, setDraftModel] = useState(model);
	const selectedModel = draftModel ?? model;

	useLayoutEffect(() => {
		// A long bubble can shrink enough that the browser clamps the transcript to its bottom.
		editorRow.current?.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest" } as ScrollIntoViewOptions);
	}, []);

	const send = async () => {
		const next = draft.read();
		if (disabled || (!next.images.length && (!editableText(next.text) || next.text.trim() === "/"))) return;
		setSending(true);
		draft.setError(null);
		try {
			const payload = await draftImageInputs(next.images);
			await onSend(contentWithPlacedAssets(next.text, placedChips(next.assets)), payload, selectedModel);
		} catch {
			draft.setError(t.chat.attachFailed);
		} finally {
			setSending(false);
		}
	};
	return (
		<ComposerActionsContext.Provider value={draft.actions}>
			<div ref={editorRow} className="session-inline-edit" data-testid="chat-user-message" {...draft.dropHandlers}>
				<ComposerForm
					mode="edit"
					onSubmit={() => void send()}
					submitDisabled={disabled || (!draft.images.length && (!editableText(draft.value) || draft.value.trim() === "/"))}
					onCancel={onCancel}
					cancelDisabled={disabled}
					labels={{ cancel: t.common.cancel, send: t.chat.send }}
					editor={<>
						<ComposerImagePreviews images={draft.images} onRemove={draft.removeImage} disabled={disabled} />
						<ComposerTextArea mode="edit" disabled={disabled} onCancel={onCancel} value={draft.value} onChange={draft.setValue} />
					</>}
					leading={<AddFilesButton disabled={disabled} />}
					controls={<>
						<AgentPermissionSelect />
						<ChatModelSelect model={selectedModel} onChange={setDraftModel} disabled={disabled} />
					</>}
				/>
				{(draft.images.length > 0 || hasImageAsset(draft.assets)) && <ComposerImageNotice model={selectedModel} />}
				{draft.error && <div className="session-branch-note session-branch-error" role="alert">{draft.error}</div>}
				{error && <div className="session-branch-note session-branch-error" role="alert">{error}</div>}
			</div>
		</ComposerActionsContext.Provider>
	);
}
