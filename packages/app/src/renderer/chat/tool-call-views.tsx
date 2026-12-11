import { memo, useMemo, useState } from "react";
import type { ToolMessage } from "@ag-ui/core";
import { ToolCard } from "@loom/ag-ui-react";
import { commandAllowKey, toolCallNeedsApproval, toolPathArg, type CommandAllow, type ToolGateDecision } from "@loom/agent/tool-permission";
import { assetRefsFromTool, type AssetRef } from "../../shared/asset-refs.ts";
import { toolResultParts } from "../../shared/tool-result-content.ts";
import { useAgentPermission } from "./agent-permission.tsx";
import { useOpenAsset } from "./asset-open.tsx";
import { useLocale } from "../locale.tsx";
import { useToolGatePending } from "./tool-gate-pending.ts";

const decidedCalls = new Set<string>();

interface ToolCallCardProps {
	name: string;
	parameters?: unknown;
	result?: ToolMessage;
	toolCallId?: string;
	startedAt?: number;
	liveOutput?: string;
	libraryRoot: string | null;
	allows: readonly CommandAllow[];
}

function sameToolResult(a: ToolMessage | undefined, b: ToolMessage | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.id === b.id
		&& a.content === b.content
		&& a.metadata?.["loom.toolError"] === b.metadata?.["loom.toolError"]
		&& a.metadata?.["loom.toolDurationMs"] === b.metadata?.["loom.toolDurationMs"];
}

function areToolCallCardPropsEqual(prev: ToolCallCardProps, next: ToolCallCardProps): boolean {
	return prev.name === next.name
		&& prev.parameters === next.parameters
		&& prev.toolCallId === next.toolCallId
		&& prev.startedAt === next.startedAt
		&& prev.liveOutput === next.liveOutput
		&& prev.libraryRoot === next.libraryRoot
		&& prev.allows === next.allows
		&& sameToolResult(prev.result, next.result);
}

export const ToolCallCard = memo(function ToolCallCard({
	name,
	parameters,
	result,
	toolCallId,
	startedAt,
	liveOutput,
	libraryRoot,
	allows,
}: ToolCallCardProps) {
	const openAsset = useOpenAsset();
	const { t } = useLocale();
	const { level } = useAgentPermission();
	const gatePending = useToolGatePending(toolCallId);
	const [acted, setActed] = useState(false);
	const [gateError, setGateError] = useState<string | null>(null);
	const done = result !== undefined;
	const failed = result?.metadata?.["loom.toolError"] === true;
	const duration = result?.metadata?.["loom.toolDurationMs"];
	const pathGated = level === "standard" && (name === "write" || name === "edit");
	const waiting = Boolean(toolCallId) && !done && startedAt === undefined && !acted && !decidedCalls.has(toolCallId ?? "")
		&& (gatePending || (toolCallNeedsApproval(level, name, libraryRoot, parameters, allows) && (!pathGated || toolPathArg(parameters) !== undefined)));
	const remember = waiting ? commandAllowKey(name, parameters, libraryRoot) : undefined;
	const resultContentText = result?.content;
	const refs = useMemo(() => done && !failed && resultContentText !== undefined ? assetRefsFromTool(name, resultContentText) : null, [done, failed, name, resultContentText]);
	const resultParts = useMemo(() => toolResultParts(resultContentText), [resultContentText]);
	const images = useMemo(() => resultParts?.filter((part) => part.type === "image") ?? [], [resultParts]);
	const displayResult = useMemo(() => (
		resultParts ? resultParts.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n") : resultContentText
	), [resultParts, resultContentText]);
	const labels = useMemo(() => ({
		arguments: t.tool.arguments, result: t.tool.result, duration: t.tool.duration, elapsed: t.tool.elapsed,
		copyArguments: t.tool.copyArguments, copyResult: t.tool.copyResult, copied: t.common.copied, copyFailed: t.common.copyFailed,
		emptyResult: done ? (failed ? t.tool.emptyError : t.tool.emptyResult) : undefined,
	}), [t, done, failed]);
	const resultNode = useMemo(() => (images.length > 0 || refs !== null ? <>
		{images.length > 0 && (
			<div className="tool-call-images">
				{images.map((part, index) => <img key={index} src={"url" in part ? part.url : `data:${part.mimeType};base64,${part.data}`} loading="lazy" decoding="async" alt={`${t.tool.image} ${index + 1}`} />)}
			</div>
		)}
		{refs && (
			<div className="tool-call-refs">
				{refs.length === 0 ? <span className="tool-call-refs-empty">{t.tool.noAssets}</span> : refs.map((ref) => (
					<AssetRefButton key={ref.assetId} asset={ref} onOpen={openAsset} />
				))}
			</div>
		)}
	</> : undefined), [images, refs, openAsset, t.tool.image, t.tool.noAssets]);
	return <ToolCard
		name={name}
		state={failed ? "failed" : done ? "done" : waiting ? "waiting" : "running"}
		defaultOpen={waiting}
		status={failed ? t.tool.failed : done ? t.tool.done : waiting ? t.tool.waiting : t.chat.working}
		startedAt={done ? undefined : startedAt}
		durationMs={typeof duration === "number" ? duration : undefined}
		parameters={parameters}
		result={done ? (!refs ? displayResult : undefined) : liveOutput}
		labels={labels}
		resultContent={resultNode}
		actions={waiting && toolCallId ? (
			<div className="tool-call-gate">
				<button type="button" className="tool-call-approve" onClick={() => { void decide(toolCallId, "approve", setActed, setGateError); }}>{t.tool.approve}</button>
				{remember && (
					<button type="button" className="tool-call-always" onClick={() => { void decide(toolCallId, "approve_always", setActed, setGateError); }}>{t.tool.always}</button>
				)}
				<button type="button" className="tool-call-skip" onClick={() => { void decide(toolCallId, "reject", setActed, setGateError); }}>{t.tool.skip}</button>
			</div>
		) : undefined}
		actionError={gateError}
	/>;
}, areToolCallCardPropsEqual);

async function decide(
	toolCallId: string,
	decision: ToolGateDecision,
	setActed: (acted: boolean) => void,
	setGateError: (message: string | null) => void,
): Promise<void> {
	decidedCalls.add(toolCallId);
	setActed(true);
	setGateError(null);
	try {
		await window.loom.resolveToolGate(toolCallId, decision);
	} catch (cause) {
		decidedCalls.delete(toolCallId);
		setActed(false);
		setGateError(cause instanceof Error ? cause.message : String(cause));
	}
}

function AssetRefButton({ asset, onOpen }: { asset: AssetRef; onOpen: (assetId: string) => void }): React.JSX.Element {
	return (
		<button
			type="button"
			className="asset-ref"
			data-tooltip={asset.path}
			onClick={() => onOpen(asset.assetId)}
		>
			{asset.filename}
		</button>
	);
}
