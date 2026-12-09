import { isImeComposing } from "@loom/ag-ui-react";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { composerLayoutText } from "@loom/agent/composer-asset";
import type { LibrarySkillSummary } from "../../shared/ipc.ts";
import { useLocale } from "../locale.tsx";
import { ComposerActionsContext } from "./chat-context.ts";
import { handleInlineNavigationKey, insertInlineNewline, insertInlineText, normalizeInlineAfterDelete, paintInlineEditor, placeSkillChip, readInlineEditor, slashAtCaret, type ChipLabels } from "./inline-asset-text.tsx";

type SlashOption = { value: string; label: string; disabled?: boolean };

function syncChipSelection(editor: HTMLElement, selection: Selection | null): void {
	const range = selection && !selection.isCollapsed ? selection.getRangeAt(0) : null;
	const chips = editor.querySelectorAll(range ? "[data-reference-key], [data-skill-command]" : "[data-chip-selected]");
	for (const chip of chips) chip.toggleAttribute("data-chip-selected", range?.intersectsNode(chip) ?? false);
}

export function ComposerTextArea({ value, onChange, compactAvailable, compactDisabled, onCompact }: {
	value: string;
	onChange: (value: string) => void;
	compactAvailable: boolean;
	compactDisabled: boolean;
	onCompact: () => void;
}) {
	const { t } = useLocale();
	const labels = { remove: t.common.remove, removeNamed: t.chat.removeNamed, selectionLines: t.chat.selectionLines };
	const chipLabels = useRef<ChipLabels>(labels);
	chipLabels.current = labels;
	const actions = useContext(ComposerActionsContext);
	const editorRef = useRef<HTMLDivElement>(null);
	const composing = useRef(false);
	const listId = useId();
	const [focused, setFocused] = useState(false);
	const [dismissed, setDismissed] = useState(false);
	const [highlighted, setHighlighted] = useState<string | null>(null);
	const [skills, setSkills] = useState<LibrarySkillSummary[] | "error">();
	const [prefix, setPrefix] = useState<string | null>(null);
	const showCommands = focused && !dismissed && prefix !== null;
	const matches: SlashOption[] = showCommands && Array.isArray(skills)
		? skills.filter(({ name }) => `/${name}`.startsWith(prefix)).map(({ name, description }) => ({ value: `/${name}`, label: description }))
		: [];
	if (showCommands && compactAvailable && value.trimStart() === prefix && "/compact".startsWith(prefix)) {
		matches.unshift({ value: "/compact", label: t.chat.compaction.action, disabled: compactDisabled });
	}
	const skillLoadFailed = showCommands && skills === "error";
	const enabled = matches.filter(({ disabled }) => !disabled);
	const active = enabled.find((option) => option.value === highlighted)
		?? enabled.find((option) => option.value === prefix)
		?? enabled[0];
	const optionId = (option: SlashOption) => `${listId}-${option.value.slice(1)}`;
	const actionsRef = useRef(actions);
	actionsRef.current = actions;
	const setEditor = useCallback((node: HTMLDivElement | null) => {
		editorRef.current = node;
		actionsRef.current?.bindEditor(node);
	}, []);
	useLayoutEffect(() => {
		const editor = editorRef.current;
		if (!editor || composing.current) return;
		const next = value;
		const current = readInlineEditor(editor);
		if (current === next) return;
		if (next && composerLayoutText(current) === next) return;
		paintInlineEditor(editor, next, actionsRef.current?.assets ?? [], (assetId) => actionsRef.current?.openReference(assetId), chipLabels.current);
		setPrefix(null);
	}, [value]);
	useEffect(() => {
		const editor = editorRef.current;
		if (!focused || !editor) return;
		const doc = editor.ownerDocument;
		const syncSelection = () => {
			const active = doc.activeElement === editor;
			syncChipSelection(editor, active ? doc.getSelection() : null);
			if (active && !composing.current) setPrefix(slashAtCaret(editor)?.prefix ?? null);
		};
		doc.addEventListener("selectionchange", syncSelection);
		syncSelection();
		return () => {
			doc.removeEventListener("selectionchange", syncSelection);
			syncChipSelection(editor, null);
		};
	}, [focused]);
	useEffect(() => {
		if (!showCommands) {
			setSkills(undefined);
			return;
		}
		let current = true;
		void window.loom.listLibrarySkills().then(
			(items) => { if (current) setSkills(items); },
			() => { if (current) setSkills("error"); },
		);
		return () => { current = false; };
	}, [showCommands]);

	function updateDraft(editor: HTMLDivElement) {
		setDismissed(false);
		setHighlighted(null);
		setPrefix(slashAtCaret(editor)?.prefix ?? null);
		onChange(composerLayoutText(readInlineEditor(editor)));
	}

	function chooseOption(option: SlashOption) {
		setHighlighted(null);
		if (option.value === "/compact") {
			setDismissed(true);
			onCompact();
			return;
		}
		const editor = editorRef.current;
		if (!editor) return;
		const slash = slashAtCaret(editor);
		if (!slash || !option.value.startsWith(slash.prefix)) return;
		placeSkillChip(editor, slash.range, option.value, chipLabels.current);
		updateDraft(editor);
	}

	function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
		if (event.target !== event.currentTarget) return;
		if (composing.current || isImeComposing(event.nativeEvent)) return;
		const { key } = event;
		if (matches.length > 0 || skillLoadFailed) {
			if (key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				setDismissed(true);
				return;
			}
			if (!event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
				if (key === "ArrowUp" || key === "ArrowDown") {
					if (!active) return;
					event.preventDefault();
					const step = key === "ArrowUp" ? -1 : 1;
					const index = (enabled.indexOf(active) + step + enabled.length) % enabled.length;
					const next = enabled[index]!;
					setHighlighted(next.value);
					document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
					return;
				}
				if (key === "Enter" && matches.length > 0 && (active?.value !== prefix || highlighted === active?.value || prefix === "/compact")) {
					event.preventDefault();
					if (active && !event.repeat) chooseOption(active);
					return;
				}
			}
		}
		if (handleInlineNavigationKey(event.currentTarget, event)) return;
		if (key !== "Enter") return;
		event.preventDefault();
		if (event.shiftKey || (!event.altKey && (event.ctrlKey || event.metaKey))) {
			insertInlineNewline(event.currentTarget);
			return;
		}
		if (!event.repeat) event.currentTarget.closest("form")?.requestSubmit();
	}

	return (
		<div className="session-composer-input">
			<div
				ref={setEditor}
				role="textbox"
				aria-multiline="true"
				aria-autocomplete="list"
				aria-haspopup="listbox"
				aria-controls={listId}
				aria-activedescendant={active ? optionId(active) : undefined}
				data-testid="chat-composer-editor"
				aria-label={t.chat.placeholder}
				data-placeholder={t.chat.placeholder}
				data-empty={value ? "false" : "true"}
				contentEditable
				suppressContentEditableWarning
				className="session-inline-input"
				onCompositionStart={() => { composing.current = true; }}
				onCompositionEnd={(event) => {
					composing.current = false;
					updateDraft(event.currentTarget);
				}}
				onInput={(event) => {
					const editor = event.currentTarget;
					normalizeInlineAfterDelete(editor, (event.nativeEvent as InputEvent).inputType);
					const empty = !readInlineEditor(editor);
					editor.dataset.empty = empty ? "true" : "false";
					actionsRef.current?.syncAssets();
					if (!composing.current) updateDraft(editor);
				}}
				onFocus={(event) => {
					if (event.target !== event.currentTarget) return;
					setFocused(true);
				}}
				onBlur={() => {
					setFocused(false);
					setDismissed(false);
					setHighlighted(null);
					setPrefix(null);
				}}
				onPaste={(event) => {
					const files = [...event.clipboardData.files];
					if (files.length > 0) {
						event.preventDefault();
						actions?.importFiles(files);
						return;
					}
					const pasted = event.clipboardData.getData("text/plain");
					if (!pasted) return;
					event.preventDefault();
					insertInlineText(event.currentTarget, pasted);
				}}
				onKeyDown={onKeyDown}
			/>
			<div className="session-slash-menu" hidden={!skillLoadFailed && matches.length === 0}>
				<ul id={listId} className="session-slash-commands" role="listbox" aria-label={t.chat.slashCommands} hidden={matches.length === 0}>
					{matches.map((option) => (
						<li
							key={option.value}
							id={optionId(option)}
							role="option"
							aria-selected={active === option}
							aria-disabled={option.disabled || undefined}
							data-tooltip={option.label || undefined}
							onMouseDown={(event) => event.preventDefault()}
							onPointerMove={() => { if (!option.disabled) setHighlighted(option.value); }}
							onClick={() => { if (!option.disabled) chooseOption(option); }}
						>
							<code>{option.value}</code>
							<span>{option.label}</span>
						</li>
					))}
				</ul>
				{skillLoadFailed && <div className="session-slash-status" role="status">{t.chat.skillListFailed}</div>}
			</div>
		</div>
	);
}

export function AddFilesButton(): React.JSX.Element {
	const { t } = useLocale();
	const actions = useContext(ComposerActionsContext);
	const rootRef = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);

	useEffect(() => {
		if (!open) return;
		const onPointer = (event: PointerEvent) => {
			if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		window.addEventListener("pointerdown", onPointer);
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("pointerdown", onPointer);
			window.removeEventListener("keydown", onKey);
		};
	}, [open]);

	return (
		<div ref={rootRef} className="session-add-files-wrap">
			<button
				type="button"
				className="session-add-files"
				aria-label={t.chat.add}
				aria-expanded={open}
				aria-haspopup="menu"
				data-tooltip={t.chat.add}
				onClick={(event) => {
					event.preventDefault();
					event.stopPropagation();
					setOpen((current) => !current);
				}}
			>
				<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
					<path d="M12 5v14M5 12h14" />
				</svg>
			</button>
			{open && (
				<div className="session-add-files-menu" role="menu">
					<button
						type="button"
						role="menuitem"
						onClick={() => {
							setOpen(false);
							actions?.pickLibrary();
						}}
					>{t.chat.libraryFile}</button>
					<button
						type="button"
						role="menuitem"
						onClick={() => {
							setOpen(false);
							actions?.pickExternal();
						}}
					>{t.chat.externalFile}</button>
				</div>
			)}
		</div>
	);
}
