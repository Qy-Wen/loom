import { createContext, useContext } from "react";
import type { Message } from "@ag-ui/core";
import type { ComposerReference, LoomContextUsage, LoomSessionModel, LoomTranscriptMessage, LoomUserAttachment } from "@loom/agent";
import type { ComposerImageInput } from "@loom/agent/composer-image";

export type PendingEdit = { threadId: string; text: string; images: ComposerImageInput[] };
/** Text to place in the composer without sending it. */
export type DraftRequest = { threadId: string; text: string };
export type BranchActions = {
	busy: boolean;
	editingId: string | null;
	error: string | null;
	edit: (entryId: string) => void;
	cancelEdit: () => void;
	/** Open a new conversation holding the history up to and including this reply. */
	fork: (entryId: string) => void;
	commitEdit: (text: string, images: ComposerImageInput[], model?: LoomSessionModel) => Promise<void>;
};

export type ChatSession = {
	threadId: string;
	stored: Message[];
	transcript: readonly LoomTranscriptMessage[];
	branch: BranchActions;
	runError: string | null;
	pendingEdit: PendingEdit | null;
	editSubmitted: (edit: PendingEdit) => void;
	composerAttach: ComposerReference | null;
	onComposerAttachApplied: () => void;
	/** Ask the composer to show this text as its draft. It is never sent automatically. */
	requestDraft: (request: DraftRequest) => void;
	draftRequest: DraftRequest | null;
	draftApplied: (request: DraftRequest) => void;
	onOpenSettings: () => void;
	usage: LoomContextUsage | null;
	model: LoomSessionModel | undefined;
	/** Refresh the session record after a per-conversation model change. */
	onModelChanged: () => void;
};

export const ChatSessionContext = createContext<ChatSession | null>(null);
export const ChatViewContext = createContext<{ messages: Message[]; connecting: boolean; threadReady: boolean }>({ messages: [], connecting: true, threadReady: false });

export function useChatSession(): ChatSession {
	const session = useContext(ChatSessionContext);
	if (!session) throw new Error("ChatSessionContext is missing");
	return session;
}

export type ComposerActions = {
	importFiles: (files: File[]) => void;
	pickLibrary: () => void;
	pickExternal: () => void;
	assets: readonly LoomUserAttachment[];
	bindEditor: (editor: HTMLDivElement | null) => void;
	openReference: (reference: LoomUserAttachment) => void;
};
export const ComposerActionsContext = createContext<ComposerActions | null>(null);
