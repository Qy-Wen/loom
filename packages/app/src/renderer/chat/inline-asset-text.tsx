import type { LoomUserAttachment } from "@loom/agent";
import { formatAssetRefBlock, formatComposerReference, referenceKey } from "@loom/agent/attachments";
import { splitStoredAssetText } from "@loom/agent/composer-asset";
import { createAssetThumbnailElement } from "../assets/asset-thumbnail-element.ts";
import { AssetThumbnail } from "../assets/asset-thumbnail.tsx";
import { useLocale } from "../locale.tsx";
import { useOpenReference } from "./asset-open.tsx";

export interface ChipLabels {
	remove: string;
	removeNamed: (label: string) => string;
	selectionLines: (start: number, end: number) => string;
}

const knownAssets = new Map<string, LoomUserAttachment>();

export function rememberComposerAsset(asset: LoomUserAttachment): void {
	if (asset.type === "text_selection") return;
	knownAssets.set(referenceKey(asset), asset);
}

export function lookupComposerAsset(assetId: string): LoomUserAttachment | undefined {
	return knownAssets.get(assetId);
}

export function resolveComposerAsset(assetId: string, assets: readonly LoomUserAttachment[]): LoomUserAttachment {
	return assets.find((asset) => referenceKey(asset) === assetId)
		?? knownAssets.get(assetId)
		?? { type: "asset_ref", assetId, path: "file", assetType: "other" };
}

function assetLabel(asset: LoomUserAttachment, labels: Pick<ChipLabels, "selectionLines">): string {
	const name = asset.path.split("/").pop() || asset.path;
	return asset.type === "text_selection" ? `${name} · ${labels.selectionLines(asset.startLine, asset.endLine)}` : name;
}

function chipPreview(asset: Exclude<LoomUserAttachment, { type: "folder_ref" }>) {
	return { assetId: asset.assetId, filename: asset.path.split("/").pop() || asset.path, type: asset.assetType };
}

export function AssetChip({ asset, onRemove }: { asset: LoomUserAttachment; onRemove?: () => void }): React.JSX.Element {
	const openReference = useOpenReference();
	const { t } = useLocale();
	const label = assetLabel(asset, t.chat);
	return (
		<span className="session-asset-chip" contentEditable={false}>
			{asset.type === "folder_ref" ? <span className="folder-symbol" aria-hidden="true" dangerouslySetInnerHTML={{ __html: FOLDER_ICON }} /> : <AssetThumbnail asset={chipPreview(asset)} />}
			<button type="button" className="asset-ref" data-tooltip={asset.path} onClick={() => openReference(asset)}>
				{label}
			</button>
			{onRemove && (
				<button type="button" className="session-asset-chip-remove" aria-label={t.chat.removeNamed(label)} data-tooltip={t.common.remove} onClick={onRemove}>
					<svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
						<path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
					</svg>
				</button>
			)}
		</span>
	);
}

/** User text with library chips in the positions the user placed them. */
export function InlineMessageBody({ text, assets }: { text: string; assets: readonly LoomUserAttachment[] }): React.JSX.Element {
	const parts = splitStoredAssetText(text);
	const used = new Set<string>();
	const nodes: React.JSX.Element[] = [];
	parts.forEach((part, index) => {
		if (part.type === "text") {
			if (part.text) nodes.push(<span key={`t${index}`}>{part.text}</span>);
			return;
		}
		const key = referenceKey(part.reference);
		used.add(key);
		const asset = resolveComposerAsset(key, [...assets, part.reference]);
		rememberComposerAsset(asset);
		nodes.push(<AssetChip key={`${key}:${index}`} asset={asset} />);
	});
	for (const asset of assets) {
		if (used.has(referenceKey(asset))) continue;
		rememberComposerAsset(asset);
		nodes.push(<AssetChip key={referenceKey(asset)} asset={asset} />);
	}
	return <div className="session-user-text">{nodes}</div>;
}

export function readInlineEditor(root: HTMLElement): string {
	const text = serializeInline(root).replace(/\n+$/, "").replaceAll("\u200b", "");
	const parts = splitStoredAssetText(text);
	if (!parts.some((part) => part.type === "reference" || part.text.trim())) return "";
	return text;
}

export function placeCaretAtStart(root: HTMLElement): void {
	placeCaret(root, null, true);
}

export function placeCaretAtEnd(root: HTMLElement): void {
	placeCaret(root, null, false);
}

/** Focus the composer and put the caret after `after`, or at the end. */
export function focusInlineEditor(root: HTMLElement, after?: Node | null): void {
	const active = document.activeElement;
	if (active instanceof HTMLElement && active !== root && !root.contains(active)) active.blur();
	window.focus();
	root.focus({ preventScroll: true });
	placeCaret(root, after ?? null, false);
}

function directChildOf(root: HTMLElement, node: Node): Node | null {
	let current: Node | null = node;
	while (current && current.parentNode !== root) current = current.parentNode;
	return current;
}

function nodeRect(doc: Document, node: Node): DOMRect {
	if (node instanceof HTMLElement) return node.getBoundingClientRect();
	const range = doc.createRange();
	range.selectNode(node);
	return range.getBoundingClientRect();
}

function caretGeometry(root: HTMLElement, node: Node, offset: number, lineBox: DOMRect): { x: number; top: number; bottom: number } {
	const range = root.ownerDocument.createRange();
	range.setStart(node, offset);
	range.collapse(true);
	const rect = range.getClientRects()[0];
	if (rect && rect.height > 0) return { x: rect.left, top: rect.top, bottom: rect.bottom };
	const next = node instanceof HTMLElement
		? node.childNodes[offset]
		: (node instanceof Text && offset === node.data.length ? node.nextSibling : null);
	if (next instanceof HTMLElement) {
		const nextRect = next.getBoundingClientRect();
		if (nextRect.height > 0) return { x: nextRect.left, top: nextRect.top, bottom: nextRect.bottom };
	}
	const prev = node instanceof HTMLElement
		? (offset > 0 ? node.childNodes[offset - 1] : null)
		: (node instanceof Text && offset === 0 ? node.previousSibling : null);
	if (prev instanceof HTMLElement) {
		const prevRect = prev.getBoundingClientRect();
		if (prevRect.height > 0) return { x: prevRect.right, top: prevRect.top, bottom: prevRect.bottom };
	}
	return { x: lineBox.left, top: lineBox.top, bottom: lineBox.bottom };
}

function isBeforeChipWithoutPrecedingText(line: Node, focusNode: Node, focusOffset: number): boolean {
	if (!isBlockElement(line)) return false;
	if (focusNode === line) {
		if (!isChipElement(line.childNodes[focusOffset] ?? null)) return false;
		const prev = focusOffset > 0 ? line.childNodes[focusOffset - 1] : null;
		return !(prev instanceof Text && prev.data.length > 0);
	}
	if (focusNode instanceof Text && focusNode.parentNode === line && focusNode.data.length === 0 && focusOffset === 0) {
		return isChipElement(focusNode.nextSibling);
	}
	return false;
}

function caretTargetFromPoint(container: Node, x: number, y: number): [Node, number] | null {
	const hit = rangeFromPoint(x, y);
	if (!hit || !container.contains(hit.startContainer)) return null;
	const hitEl = hit.startContainer instanceof HTMLElement ? hit.startContainer : hit.startContainer.parentElement;
	const chip = hitEl?.closest<HTMLElement>('[contenteditable="false"]');
	if (chip && container.contains(chip) && chip.parentNode) {
		const index = [...chip.parentNode.childNodes].indexOf(chip);
		const rect = chip.getBoundingClientRect();
		return [chip.parentNode, x < rect.left + rect.width / 2 ? index : index + 1];
	}
	return [hit.startContainer, hit.startOffset];
}

/**
 * Keep vertical navigation and line-start shortcuts landing before a leading chip
 * instead of skipping over it to the right.
 */
export function handleInlineNavigationKey(
	root: HTMLElement,
	event: { key: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; preventDefault: () => void },
): boolean {
	const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
	const doc = root.ownerDocument;
	const selection = doc.getSelection();
	if (!selection || selection.rangeCount === 0 || !selection.focusNode || !root.contains(selection.focusNode)) return false;

	const lineHeight = parseFloat(getComputedStyle(root).lineHeight) || 24;
	const moveTo = (target: Node, offset: number) => {
		event.preventDefault();
		if (shiftKey) selection.extend(target, offset);
		else selection.collapse(target, offset);
		return true;
	};

	const focusNode = selection.focusNode;
	const focusOffset = selection.focusOffset;
	const currentLine = focusNode === root
		? (root.childNodes[focusOffset] ?? root.childNodes[focusOffset - 1] ?? null)
		: directChildOf(root, focusNode);
	if (!currentLine) return false;
	const currentRect = nodeRect(doc, currentLine);
	const caret = caretGeometry(root, focusNode, focusOffset, currentRect);

	if ((key === "Home" && !altKey && !ctrlKey && !metaKey) || (key === "ArrowLeft" && metaKey && !altKey && !ctrlKey)) {
		if (isBlockElement(currentLine) && isChipElement(currentLine.firstChild) && caret.top - currentRect.top < lineHeight / 2) {
			return moveTo(currentLine, 0);
		}
		return false;
	}

	if ((key !== "ArrowDown" && key !== "ArrowUp") || altKey || ctrlKey || metaKey) return false;

	const atEdge = key === "ArrowDown"
		? currentRect.bottom - caret.bottom < lineHeight / 2
		: caret.top - currentRect.top < lineHeight / 2;

	// Blink treats ArrowDown from before an inline-flex chip (with no preceding text) as moving to the text right after the chip on the same line.
	if (key === "ArrowDown" && isBeforeChipWithoutPrecedingText(currentLine, focusNode, focusOffset)) {
		const targetX = Math.max(caret.x, currentRect.left + 1);
		if (!atEdge) {
			const hit = caretTargetFromPoint(currentLine, targetX, caret.bottom + lineHeight / 2);
			if (hit) return moveTo(hit[0], hit[1]);
			return false;
		}
		const next = currentLine.nextSibling;
		if (!next) return false;
		if (caret.x <= currentRect.left + 2) return moveTo(next, 0);
		if (isBlockElement(next) && isChipElement(next.firstChild)) {
			const chipRect = next.firstChild.getBoundingClientRect();
			if (caret.x < chipRect.left + chipRect.width / 2) return moveTo(next, 0);
		}
		const nextRect = nodeRect(doc, next);
		const hit = caretTargetFromPoint(next, targetX, nextRect.top + lineHeight / 2);
		if (hit) return moveTo(hit[0], hit[1]);
		if (isBlockElement(next) && isPlaceholderLine(next)) return moveTo(next, 0);
		return moveTo(next, next.childNodes.length);
	}

	if (!atEdge) return false;

	const target = key === "ArrowDown" ? currentLine.nextSibling : currentLine.previousSibling;
	if (!target || !isBlockElement(target) || !isChipElement(target.firstChild)) return false;

	const targetRect = target.getBoundingClientRect();
	if (key === "ArrowUp" && targetRect.height >= lineHeight * 1.5) return false;

	const chipRect = target.firstChild.getBoundingClientRect();
	if (caret.x < chipRect.left + chipRect.width / 2) {
		return moveTo(target, 0);
	}
	return false;
}

/** Insert a paragraph break so each line is a block and chips on new lines keep a left caret stop. */
export function insertInlineNewline(root: HTMLElement): void {
	const doc = root.ownerDocument;
	doc.execCommand("insertParagraph");
	if (root.firstChild?.nodeName === "BR" && root.firstChild.nextSibling && isBlockElement(root.firstChild.nextSibling)) {
		const line = doc.createElement("div");
		line.append(doc.createElement("br"));
		root.replaceChild(line, root.firstChild);
	}
}

/** Insert plain text, turning line breaks into paragraph blocks so chips on later lines stay editable on the left. */
export function insertInlineText(root: HTMLElement, text: string): void {
	const doc = root.ownerDocument;
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	for (let i = 0; i < lines.length; i++) {
		if (i > 0) doc.execCommand("insertParagraph");
		if (lines[i]) doc.execCommand("insertText", false, lines[i]);
	}
}

function isBlockElement(node: Node): node is HTMLElement {
	return node instanceof HTMLElement && (node.tagName === "DIV" || node.tagName === "P");
}

function isChipElement(node: Node | null): node is HTMLElement {
	return node instanceof HTMLElement && node.contentEditable === "false";
}

/**
 * Blink inserts a placeholder <br> (and can unwrap the line <div>) when deleting the
 * last text next to a contenteditable=false chip. Strip that stray <br> and re-wrap
 * bare chips so they stay on their line with an intact left caret stop.
 */
export function normalizeInlineAfterDelete(root: HTMLElement, inputType?: string): void {
	if (!inputType?.startsWith("delete")) return;
	const doc = root.ownerDocument;
	const selection = doc.getSelection();
	if (!selection?.isCollapsed || selection.rangeCount === 0) return;
	const range = selection.getRangeAt(0);
	let container = range.startContainer;
	let offset = range.startOffset;
	if (!root.contains(container)) return;

	if (container instanceof HTMLElement) {
		const atCaret = container.childNodes[offset] ?? null;
		if (atCaret?.nodeName === "BR") {
			const hasChipSibling = isChipElement(atCaret.previousSibling)
				|| isChipElement(atCaret.nextSibling)
				|| (container !== root && [...container.childNodes].some((child) => isChipElement(child)));
			if (hasChipSibling) {
				atCaret.remove();
				const nextRange = doc.createRange();
				nextRange.setStart(container, Math.min(offset, container.childNodes.length));
				nextRange.collapse(true);
				selection.removeAllRanges();
				selection.addRange(nextRange);
				container = nextRange.startContainer;
				offset = nextRange.startOffset;
			}
		}
	}

	const bareChips = [...root.childNodes].filter((child): child is HTMLElement => isChipElement(child));
	if (bareChips.length === 0) return;
	const anchorBefore = container === root ? (root.childNodes[offset] ?? null) : null;
	const anchorAfter = container === root && offset > 0 ? (root.childNodes[offset - 1] ?? null) : null;
	for (const chip of bareChips) {
		if (chip.parentNode === root) ensureChipInLine(root, chip);
	}
	if (container === root) {
		const nextRange = doc.createRange();
		if (anchorBefore && root.contains(anchorBefore)) {
			nextRange.setStartBefore(anchorBefore);
		} else if (anchorAfter && root.contains(anchorAfter)) {
			nextRange.setStartAfter(anchorAfter);
		} else {
			placeCaret(root, null, false);
			return;
		}
		nextRange.collapse(true);
		selection.removeAllRanges();
		selection.addRange(nextRange);
	}
}

function isPlaceholderLine(block: HTMLElement): boolean {
	let brCount = 0;
	for (const child of block.childNodes) {
		if (child.nodeType === Node.TEXT_NODE) {
			if ((child.textContent ?? "").replaceAll("\u200b", "").length > 0) return false;
			continue;
		}
		if (child.nodeName === "BR" && ++brCount <= 1) continue;
		return false;
	}
	return true;
}

function placeCaret(root: HTMLElement, after: Node | null, atStart: boolean): void {
	const selection = window.getSelection();
	if (!selection) return;
	const range = document.createRange();
	if (atStart) {
		const first = root.firstChild;
		if (first && isBlockElement(first)) range.setStart(first, 0);
		else range.selectNodeContents(root);
		range.collapse(true);
	} else if (after && root.contains(after)) {
		if (isBlockElement(after)) {
			if (isPlaceholderLine(after)) range.setStart(after, 0);
			else range.selectNodeContents(after);
			range.collapse(isPlaceholderLine(after));
		} else {
			range.setStartAfter(after);
			range.collapse(true);
		}
	} else {
		const last = root.lastChild;
		if (last && isBlockElement(last)) {
			if (isPlaceholderLine(last)) range.setStart(last, 0);
			else range.selectNodeContents(last);
			range.collapse(isPlaceholderLine(last));
		} else {
			range.selectNodeContents(root);
			range.collapse(false);
		}
	}
	selection.removeAllRanges();
	selection.addRange(range);
}

function serializeInline(node: Node): string {
	const lines: string[] = [];
	let current = "";
	let hasInline = false;

	const flushInline = () => {
		if (!hasInline) return;
		lines.push(current);
		current = "";
		hasInline = false;
	};

	const children = [...node.childNodes];
	const lastIndex = children.length - 1;
	for (let i = 0; i < children.length; i++) {
		const child = children[i]!;
		if (child.nodeType === Node.TEXT_NODE) {
			current += child.textContent ?? "";
			hasInline = true;
			continue;
		}
		if (!(child instanceof HTMLElement)) continue;
		const textSelection = child.dataset.textSelection;
		if (textSelection) {
			current += textSelection;
			hasInline = true;
			continue;
		}
		const skillCommand = child.dataset.skillCommand;
		if (skillCommand) {
			current += skillCommand;
			if (!/^\u200b*\s/.test(child.nextSibling?.textContent ?? "")) current += " ";
			hasInline = true;
			continue;
		}
		const folderPath = child.dataset.folderPath;
		if (folderPath) {
			current += formatComposerReference({ type: "folder_ref", path: folderPath });
			hasInline = true;
			continue;
		}
		const assetId = child.dataset.assetId;
		if (assetId) {
			const known = lookupComposerAsset(assetId);
			const path = child.dataset.assetPath || known?.path;
			const assetType = child.dataset.assetType || (known?.type !== "folder_ref" ? known?.assetType : undefined);
			if (path && (assetType === "image" || assetType === "video" || assetType === "audio" || assetType === "text" || assetType === "other")) {
				current += formatAssetRefBlock({ type: "asset_ref", assetId, path, assetType });
			}
			hasInline = true;
			continue;
		}
		if (child.tagName === "BR") {
			const next = children[i + 1];
			// A trailing <br> at the end of a block (or right before a sibling block) only holds the line open.
			if (i === lastIndex || (next && isBlockElement(next))) {
				hasInline = true;
			} else {
				current += "\n";
				hasInline = true;
			}
			continue;
		}
		if (isBlockElement(child)) {
			flushInline();
			lines.push(serializeInline(child));
			continue;
		}
		current += serializeInline(child);
		hasInline = true;
	}
	flushInline();
	return lines.join("\n");
}

/** Return the slash prefix immediately to the left of the editor's caret. */
export function slashAtCaret(root: HTMLElement): { prefix: string; range: Range } | null {
	const selection = root.ownerDocument.getSelection();
	if (!selection?.isCollapsed || selection.rangeCount === 0) return null;
	const { startContainer, startOffset } = selection.getRangeAt(0);
	if (!root.contains(startContainer)) return null;
	const node = startContainer instanceof Text ? startContainer : startContainer.childNodes[startOffset - 1];
	if (!(node instanceof Text) || node.parentElement?.closest('[contenteditable="false"]')) return null;
	const offset = node === startContainer ? startOffset : node.length;
	const match = /(^|\s)\u200b*(\/[a-z0-9-]*)$/.exec(node.data.slice(0, offset));
	if (!match) return null;
	const prefix = match[2]!;
	const start = offset - prefix.length;
	const range = root.ownerDocument.createRange();
	if (!match[1] && node.previousSibling?.nodeName !== "BR") {
		range.setStart(root, 0);
		range.setEnd(node, 0);
		const before = serializeInline(range.cloneContents()).replaceAll("\u200b", "");
		if (before && !/\s$/.test(before)) return null;
	}
	range.setStart(node, start);
	range.setEnd(node, offset);
	return { prefix, range };
}

export function rangeFromPoint(x: number, y: number): Range | null {
	const doc = document as Document & {
		caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
		caretRangeFromPoint?: (x: number, y: number) => Range | null;
	};
	const position = doc.caretPositionFromPoint?.(x, y);
	if (position) {
		const range = document.createRange();
		range.setStart(position.offsetNode, position.offset);
		range.collapse(true);
		return range;
	}
	return doc.caretRangeFromPoint?.(x, y) ?? null;
}

const FOLDER_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2c.5 0 .9.2 1.2.6l.9 1.2c.3.4.7.6 1.2.6H19.5A1.5 1.5 0 0 1 21 9.9v7.6a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5Z" /></svg>';

function chipElement(asset: LoomUserAttachment, openReference: (reference: LoomUserAttachment) => void, labels: ChipLabels): HTMLSpanElement {
	const chip = document.createElement("span");
	chip.className = "session-asset-chip";
	chip.contentEditable = "false";
	chip.dataset.referenceKey = referenceKey(asset);
	chip.dataset.assetPath = asset.path;
	if (asset.type === "folder_ref") chip.dataset.folderPath = asset.path;
	else if (asset.type === "text_selection") chip.dataset.textSelection = formatComposerReference(asset);
	else {
		chip.dataset.assetId = asset.assetId;
		chip.dataset.assetType = asset.assetType;
	}
	const label = assetLabel(asset, labels);
	if (asset.type === "folder_ref") {
		const icon = document.createElement("span");
		icon.className = "folder-symbol";
		icon.setAttribute("aria-hidden", "true");
		icon.innerHTML = FOLDER_ICON;
		chip.append(icon);
	} else chip.append(createAssetThumbnailElement(chipPreview(asset)));
	const name = document.createElement("button");
	name.type = "button";
	name.tabIndex = -1;
	name.className = "asset-ref";
	name.dataset.tooltip = asset.path;
	name.textContent = label;
	name.addEventListener("mousedown", (event) => event.preventDefault());
	name.addEventListener("click", (event) => {
		event.preventDefault();
		event.stopPropagation();
		openReference(asset);
	});
	const remove = editorChipRemoveButton(chip, label, labels);
	remove.tabIndex = -1;
	chip.append(name, remove);
	return chip;
}

function ensureChipInLine(root: HTMLElement, chip: HTMLElement): HTMLElement {
	const parent = chip.parentElement;
	if (parent && parent !== root && isBlockElement(parent)) {
		const next = chip.nextSibling;
		if (next?.nodeName === "BR" && !next.nextSibling) next.remove();
		return parent;
	}
	if (parent !== root) return parent ?? root;
	const line = root.ownerDocument.createElement("div");
	let start: Node = chip;
	while (start.previousSibling && !isBlockElement(start.previousSibling) && start.previousSibling.nodeName !== "BR") {
		start = start.previousSibling;
	}
	const beforeBreak = start.previousSibling?.nodeName === "BR" ? start.previousSibling : null;
	let end: Node = chip;
	while (end.nextSibling && !isBlockElement(end.nextSibling) && end.nextSibling.nodeName !== "BR") {
		end = end.nextSibling;
	}
	const afterBreak = end.nextSibling?.nodeName === "BR" ? end.nextSibling : null;
	root.insertBefore(line, start);
	let node: Node | null = start;
	while (node) {
		const nextNode: Node | null = node === end ? null : node.nextSibling;
		line.append(node);
		node = nextNode;
	}
	if (beforeBreak) {
		const prev = beforeBreak.previousSibling;
		if (!prev || isBlockElement(prev) || prev.nodeName === "BR") {
			const emptyLine = root.ownerDocument.createElement("div");
			emptyLine.append(root.ownerDocument.createElement("br"));
			root.replaceChild(emptyLine, beforeBreak);
		} else {
			beforeBreak.remove();
		}
	}
	if (afterBreak && !afterBreak.nextSibling) afterBreak.remove();
	return line;
}

function editorChipRemoveButton(chip: HTMLElement, label: string, labels: ChipLabels, onRemoved?: (next: Node | null) => void): HTMLButtonElement {
	const remove = document.createElement("button");
	remove.type = "button";
	remove.className = "session-asset-chip-remove";
	remove.setAttribute("aria-label", labels.removeNamed(label));
	remove.dataset.tooltip = labels.remove;
	remove.innerHTML = `<svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true"><path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg>`;
	remove.addEventListener("mousedown", (event) => event.preventDefault());
	remove.addEventListener("click", (event) => {
		event.preventDefault();
		event.stopPropagation();
		const parent = chip.parentElement;
		const root = parent?.closest<HTMLElement>('[contenteditable="true"]') ?? parent;
		const next = chip.nextSibling;
		chip.remove();
		onRemoved?.(next);
		if (parent && root && parent !== root && isBlockElement(parent) && isPlaceholderLine(parent)) {
			if (root.childNodes.length === 1) {
				root.replaceChildren();
				root.focus({ preventScroll: true });
				placeCaretAtStart(root);
			} else {
				parent.replaceChildren(root.ownerDocument.createElement("br"));
				root.focus({ preventScroll: true });
				root.ownerDocument.getSelection()?.collapse(parent, 0);
			}
		} else if (root && !root.firstChild) {
			root.focus({ preventScroll: true });
			placeCaretAtStart(root);
		}
		root?.dispatchEvent(new InputEvent("input", { bubbles: true }));
	});
	return remove;
}

/** Replace just the typed slash prefix and keep the caret next to the inserted skill. */
export function placeSkillChip(root: HTMLElement, range: Range, command: string, labels: ChipLabels): void {
	const chip = document.createElement("span");
	chip.className = "session-skill-chip";
	chip.contentEditable = "false";
	chip.dataset.skillCommand = command;
	const name = document.createElement("code");
	name.textContent = command;
	const selection = root.ownerDocument.getSelection();
	const remove = editorChipRemoveButton(chip, command, labels, (next) => {
		if (next instanceof Text && /^[ \u00a0]/.test(next.data)) next.deleteData(0, 1);
		root.focus({ preventScroll: true });
		if (next instanceof Text) selection?.collapse(next, 0);
		else placeCaretAtStart(root);
	});
	chip.append(name, remove);
	range.deleteContents();
	range.insertNode(chip);
	if (chip.previousSibling instanceof Text && chip.previousSibling.data === "") chip.previousSibling.remove();
	ensureChipInLine(root, chip);
	const next = chip.nextSibling;
	const after = next instanceof Text ? next : root.ownerDocument.createTextNode("");
	if (after !== next) chip.parentNode?.insertBefore(after, next);
	const needsSpace = !/^[ \u00a0]/.test(after.data);
	if (needsSpace) after.insertData(0, " ");
	root.focus({ preventScroll: true });
	selection?.collapse(after, needsSpace ? 1 : 0);
}

export function paintInlineEditor(root: HTMLElement, text: string, assets: readonly LoomUserAttachment[], openReference: (reference: LoomUserAttachment) => void, labels: ChipLabels): void {
	const chips = [...root.querySelectorAll<HTMLElement>("[data-reference-key]")];
	root.replaceChildren();
	for (const chip of chips) chip.remove();
	if (text) {
		const lines: HTMLDivElement[] = [];
		const openLine = () => {
			const div = root.ownerDocument.createElement("div");
			lines.push(div);
			return div;
		};
		let line = openLine();
		for (const part of splitStoredAssetText(text)) {
			if (part.type === "text") {
				const segments = part.text.split("\n");
				segments.forEach((segment, index) => {
					if (index > 0) line = openLine();
					if (segment) line.append(root.ownerDocument.createTextNode(segment));
				});
				continue;
			}
			const asset = resolveComposerAsset(referenceKey(part.reference), [...assets, part.reference]);
			rememberComposerAsset(asset);
			line.append(chipElement(asset, openReference, labels));
		}
		for (const item of lines) {
			if (!item.firstChild) item.append(root.ownerDocument.createElement("br"));
			root.append(item);
		}
	}
	root.dataset.empty = text ? "false" : "true";
	if (!text && root.contains(document.activeElement)) placeCaretAtStart(root);
}

/** Insert a chip at the drop point. Returns false when the point is outside the editor. */
export function insertChipAtPoint(root: HTMLElement, asset: LoomUserAttachment, x: number, y: number, openReference: (reference: LoomUserAttachment) => void, labels: ChipLabels): boolean {
	const range = rangeFromPoint(x, y);
	if (!range || (range.startContainer !== root && !root.contains(range.startContainer))) return false;
	const host = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
	const existing = host?.closest("[data-reference-key]");
	if (existing && root.contains(existing)) {
		range.setStartAfter(existing);
		range.collapse(true);
	}
	const chip = chipElement(asset, openReference, labels);
	range.insertNode(chip);
	ensureChipInLine(root, chip);
	range.setStartAfter(chip);
	range.collapse(true);
	const selection = window.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);
	root.dataset.empty = "false";
	return true;
}

/** Append a chip at the end of the editor. Returns false when that asset is already in the text. */
export function appendChip(root: HTMLElement, asset: LoomUserAttachment, openReference: (reference: LoomUserAttachment) => void, labels: ChipLabels): HTMLElement | null {
	const existing = root.querySelector<HTMLElement>(`[data-reference-key="${CSS.escape(referenceKey(asset))}"]`);
	if (existing) {
		focusInlineEditor(root, existing);
		return existing;
	}
	rememberComposerAsset(asset);
	const chip = chipElement(asset, openReference, labels);
	const last = root.lastChild;
	if (!last) {
		const line = root.ownerDocument.createElement("div");
		line.append(chip);
		root.append(line);
	} else if (isBlockElement(last)) {
		if (isPlaceholderLine(last)) last.replaceChildren(chip);
		else if (last.lastChild?.nodeName === "BR") last.replaceChild(chip, last.lastChild);
		else last.append(chip);
	} else if (last.nodeName === "BR") {
		const line = root.ownerDocument.createElement("div");
		line.append(chip);
		root.replaceChild(line, last);
		if (root.firstChild?.nodeName === "BR" && root.firstChild.nextSibling === line) {
			const emptyLine = root.ownerDocument.createElement("div");
			emptyLine.append(root.ownerDocument.createElement("br"));
			root.replaceChild(emptyLine, root.firstChild);
		}
	} else {
		root.append(chip);
		ensureChipInLine(root, chip);
	}
	root.dataset.empty = "false";
	focusInlineEditor(root, chip);
	return chip;
}
