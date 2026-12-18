import type { ComposerImageInput, InboxItem } from "@loom/agent";
import type { QueuedChatMessage, RecalledChatDraft } from "../../shared/ipc.ts";

export type UserEntryData = { text?: string; clientMessageId?: string; standaloneImageNames?: (string | null)[] };
type ChatFollowUp = Extract<InboxItem, { content: unknown }>;

export function isChatFollowUp(item: InboxItem): item is ChatFollowUp {
	return item.mode === "followUp" && item.entry?.kind === "loom.user";
}

export function followUpClientId(item: ChatFollowUp): string {
	return (item.entry?.data as UserEntryData | undefined)?.clientMessageId || String(item.id);
}

function followUpImages(item: ChatFollowUp): { index: number; image: ComposerImageInput }[] {
	const names = (item.entry?.data as UserEntryData | undefined)?.standaloneImageNames;
	if (!names?.length || !Array.isArray(item.content)) return [];
	let imageIndex = 0;
	return item.content.flatMap((part, index) => {
		if (part.type !== "image") return [];
		const filename = names[imageIndex++];
		return filename ? [{ index, image: { filename, data: part.data, mimeType: part.mimeType as ComposerImageInput["mimeType"] } }] : [];
	});
}

function followUpText(item: ChatFollowUp): string {
	return (item.entry?.data as UserEntryData | undefined)?.text ?? "";
}

export function presentFollowUp(threadId: string, item: ChatFollowUp): QueuedChatMessage {
	return {
		id: followUpClientId(item), text: followUpText(item),
		images: followUpImages(item).map(({ index, image }) => ({ filename: image.filename, url: `loom-asset://chat-queue-image/${threadId}/${item.id}/${index}` })),
	};
}

export function recallFollowUp(item: ChatFollowUp): RecalledChatDraft {
	return { text: followUpText(item), images: followUpImages(item).map(({ image }) => image) };
}
