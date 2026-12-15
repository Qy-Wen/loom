import type { ChatMarkdownOptions } from "@loom/ag-ui-react/chat-view";
import type { MarkdownLinkProps } from "@loom/ag-ui-react/markdown";
import { parseAssetReferenceHref } from "@loom/agent/asset-reference";
import { useMemo } from "react";
import { prepareAssistantContent } from "../../shared/assistant-asset-refs.ts";
import { useLocale } from "../locale.tsx";
import { useLibraryAssets, useLibraryFolders, useOpenAsset, useOpenReference } from "./asset-open.tsx";

/** An `<asset_ref>` block links by asset id, then by path. */
export function useAssistantAssetMarkdown(): ChatMarkdownOptions {
	const library = useLibraryAssets();
	const folders = useLibraryFolders();
	return useMemo(() => ({
		linkComponent: AssistantAssetLink,
		prepareContent(content: string) {
			const { markdown, rawTail } = prepareAssistantContent(content, library, folders);
			return { markdown, trailing: rawTail ? <span className="assistant-asset-raw">{rawTail}</span> : null };
		},
	}), [library, folders]);
}

function AssistantAssetLink({ href, children }: MarkdownLinkProps) {
	const { t } = useLocale();
	const openAsset = useOpenAsset();
	const openReference = useOpenReference();
	const library = useLibraryAssets();
	const folders = useLibraryFolders();
	if (href?.startsWith("#loom-folder:")) {
		const path = decodeHref(href.slice("#loom-folder:".length));
		if (!folders.has(path)) return <span className="asset-path asset-path-missing">{children}</span>;
		return <button type="button" className="asset-ref asset-path folder-ref" data-tooltip={path} onClick={() => openReference({ type: "folder_ref", path })}>{children}</button>;
	}
	if (href?.startsWith("#loom-missing:")) {
		return <span className="asset-path asset-path-missing">{children}</span>;
	}
	const reference = parseAssetReferenceHref(href);
	if (reference) {
		const { assetId, lines } = reference;
		const asset = library.get(assetId);
		if (!asset) return <span className="asset-path asset-path-missing">{children}</span>;
		const citation = lines && `${asset.path} · ${t.chat.selectionLines(lines.startLine, lines.endLine)}`;
		return (
			<button type="button" className="asset-ref asset-path" data-tooltip={citation ?? asset.path} onClick={() => openAsset(assetId, lines)}>
				{citation ?? children}
			</button>
		);
	}
	return <a href={href}>{children}</a>;
}

function decodeHref(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}
