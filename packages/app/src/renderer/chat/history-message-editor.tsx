import { ComposerForm } from "@loom/ag-ui-react";
import { useState } from "react";
import type { LoomSessionModel, LoomUserAttachment } from "@loom/agent";
import { contentWithPlacedAssets } from "@loom/agent/attachments";
import { useLocale } from "../locale.tsx";
import { AgentPermissionSelect } from "./agent-permission.tsx";
import { ChatModelSelect } from "./chat-model-select.tsx";
import { editableText, placedChips } from "./chat-content.ts";
import { AddFilesButton, ComposerTextArea } from "./chat-composer-input.tsx";
import { ComposerActionsContext } from "./chat-context.ts";
import { ComposerImageNotice, useComposerDraft } from "./composer-draft.tsx";
import { hasImageAsset } from "./image-support.ts";

export function HistoryMessageEditor({ text, assets, model, busy, error, onCancel, onSend }: {
	text: string;
	assets: readonly LoomUserAttachment[];
	model: LoomSessionModel | undefined;
	busy: boolean;
	error: string | null;
	onCancel: () => void;
	onSend: (text: string, model: LoomSessionModel | undefined) => void;
}): React.JSX.Element {
	const { t } = useLocale();
	const draft = useComposerDraft({ initialText: text, initialAssets: assets, acceptsReferences: true, disabled: busy });
	const [draftModel, setDraftModel] = useState(model);
	const selectedModel = draftModel ?? model;
	const send = () => {
		const next = draft.read();
		if (busy || !editableText(next.text) || next.text.trim() === "/") return;
		onSend(contentWithPlacedAssets(next.text, placedChips(next.assets)), selectedModel);
	};
	return (
		<ComposerActionsContext.Provider value={draft.actions}>
			<div className="session-inline-edit" data-testid="chat-user-message" {...draft.dropHandlers}>
				<ComposerForm
					mode="edit"
					onSubmit={send}
					submitDisabled={busy || !editableText(draft.value) || draft.value.trim() === "/"}
					onCancel={onCancel}
					cancelDisabled={busy}
					labels={{ cancel: t.common.cancel, send: t.chat.send }}
					editor={<ComposerTextArea mode="edit" disabled={busy} onCancel={onCancel} value={draft.value} onChange={draft.setValue} />}
					leading={<AddFilesButton disabled={busy} />}
					controls={<>
						<AgentPermissionSelect />
						<ChatModelSelect model={selectedModel} onChange={setDraftModel} disabled={busy} />
					</>}
				/>
				{hasImageAsset(draft.assets) && <ComposerImageNotice model={selectedModel} />}
				{draft.error && <div className="session-branch-note session-branch-error" role="alert">{draft.error}</div>}
				{error && <div className="session-branch-note session-branch-error" role="alert">{error}</div>}
			</div>
		</ComposerActionsContext.Provider>
	);
}
