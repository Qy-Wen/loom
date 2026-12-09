import { isImeComposing } from "@loom/ag-ui-react";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { LibrarySkillSummary } from "../../shared/ipc.ts";
import { useLocale } from "../locale.tsx";
import { ComposerActionsContext } from "./chat-context.ts";
import { useComposerMenuPosition } from "./composer-menu-position.ts";
import { focusInlineEditor, handleInlineNavigationKey, insertInlineNewline, insertInlineText, normalizeInlineAfterDelete, paintInlineEditor, placeSkillChip, readInlineEditor, slashAtCaret, type ChipLabels } from "./inline-asset-text.tsx";

type SlashOption = { value: string; label: string; disabled?: boolean };

function syncChipSelection(editor: HTMLElement, selection: Selection | null): void {
	const range = selection && !selection.isCollapsed ? selection.getRangeAt(0) : null;
	const chips = editor.querySelectorAll(range ? "[data-reference-key], [data-skill-command]" : "[data-chip-selected]");
	for (const chip of chips) chip.toggleAttribute("data-chip-selected", range?.intersectsNode(chip) ?? false);
}

export function ComposerTextArea({ value, onChange, mode = "compose", disabled = false, onCancel, compactAvailable = false, compactDisabled, onCompact }: {
	value: string;
	onChange: (value: string) => void;
	mode?: "compose" | "edit";
	disabled?: boolean;
	onCancel?: () => void;
	compactAvailable?: boolean;
	compactDisabled?: boolean;
	onCompact?: () => void;
}) {
	const { t } = useLocale();
	const labels = { remove: t.common.remove, removeNamed: t.chat.removeNamed, selectionLines: t.chat.selectionLines };
	const chipLabels = useRef<ChipLabels>(labels);
	chipLabels.current = labels;
	const actions = useContext(ComposerActionsContext);
	const editorRef = useRef<HTMLDivElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const composing = useRef(false);
	const listId = useId();
	const [focused, setFocused] = useState(false);
	const [dismissed, setDismissed] = useState(false);
	const [highlighted, setHighlighted] = useState<string | null>(null);
	const [skills, setSkills] = useState<LibrarySkillSummary[] | "error">();
	const [prefix, setPrefix] = useState<string | null>(null);
	const showCommands = !disabled && focused && !dismissed && prefix !== null;
	const matches: SlashOption[] = showCommands && Array.isArray(skills)
		? skills.filter(({ name }) => `/${name}`.startsWith(prefix)).map(({ name, description }) => ({ value: `/${name}`, label: description }))
		: [];
	if (showCommands && compactAvailable && value.trimStart() === prefix && "/compact".startsWith(prefix)) {
		matches.unshift({ value: "/compact", label: t.chat.compaction.action, disabled: compactDisabled });
	}
	const skillLoadFailed = showCommands && skills === "error";
	const menuOpen = skillLoadFailed || matches.length > 0;
	useComposerMenuPosition(menuOpen, editorRef, menuRef);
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
		paintInlineEditor(editor, next, actionsRef.current?.assets ?? [], (assetId) => actionsRef.current?.openReference(assetId), chipLabels.current);
		setPrefix(null);
	}, [value]);
	useLayoutEffect(() => {
		if (mode === "edit" && editorRef.current) focusInlineEditor(editorRef.current);
	}, [mode]);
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

	function updateDraft(editor: HTMLDivElement, text = readInlineEditor(editor)) {
		setDismissed(false);
		setHighlighted(null);
		setPrefix(slashAtCaret(editor)?.prefix ?? null);
		onChange(text);
	}

	function chooseOption(option: SlashOption) {
		setHighlighted(null);
		if (option.value === "/compact") {
			setDismissed(true);
			onCompact?.();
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
		if (disabled || event.target !== event.currentTarget) return;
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
		if (key === "Escape" && onCancel) {
			event.preventDefault();
			onCancel();
			return;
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
				aria-controls={menuOpen ? listId : undefined}
				aria-activedescendant={active ? optionId(active) : undefined}
				data-testid={mode === "compose" ? "chat-composer-editor" : undefined}
				aria-label={mode === "compose" ? t.chat.placeholder : t.chat.editQuestion}
				aria-disabled={disabled || undefined}
				data-placeholder={mode === "compose" ? t.chat.placeholder : undefined}
				data-empty={value ? "false" : "true"}
				contentEditable={!disabled}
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
					const text = readInlineEditor(editor);
					editor.dataset.empty = text ? "false" : "true";
					if (!composing.current) updateDraft(editor, text);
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
			{menuOpen && createPortal(<div className="session-slash-menu" ref={menuRef}>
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
			</div>, document.body)}
		</div>
	);
}

export function AddFilesButton({ disabled = false }: { disabled?: boolean } = {}): React.JSX.Element {
	const { t } = useLocale();
	const actions = useContext(ComposerActionsContext);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	useComposerMenuPosition(open, buttonRef, menuRef);
	useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
	useLayoutEffect(() => {
		if (open) menuRef.current?.querySelector("button")?.focus({ preventScroll: true });
	}, [open]);

	useEffect(() => {
		if (!open) return;
		const onPointer = (event: PointerEvent) => {
			const target = event.target as Node;
			if (!buttonRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			setOpen(false);
			if (menuRef.current?.contains(document.activeElement)) buttonRef.current?.focus({ preventScroll: true });
		};
		window.addEventListener("pointerdown", onPointer);
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("pointerdown", onPointer);
			window.removeEventListener("keydown", onKey);
		};
	}, [open]);

	return (
		<div className="session-add-files-wrap">
			<button
				ref={buttonRef}
				type="button"
				className="session-add-files"
				aria-label={t.chat.add}
				aria-expanded={open}
				aria-haspopup="menu"
				disabled={disabled}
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
			{open && createPortal(
				<div className="session-add-files-menu" role="menu" ref={menuRef} onKeyDown={(event) => {
					if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
					event.preventDefault();
					const items = [...event.currentTarget.querySelectorAll("button")];
					const index = items.indexOf(document.activeElement as HTMLButtonElement);
					const step = event.key === "ArrowUp" ? -1 : 1;
					items[(index + step + items.length) % items.length]?.focus();
				}}>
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
				</div>, document.body,
			)}
		</div>
	);
}
