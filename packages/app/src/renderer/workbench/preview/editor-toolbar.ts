import { EDITOR_TOOLBAR_COMMANDS, type EditorToolbarCommand, type EditorToolbarItem } from "../../../shared/editor-extension.ts";

const commands = new Set<string>(EDITOR_TOOLBAR_COMMANDS);

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function validLabel(value: unknown): value is string {
	return typeof value === "string" && value.length <= 80 && value.trim().length > 0;
}

function readIconPath(value: unknown): string | undefined {
	if (typeof value === "string" && value.length <= 512
		&& /^\s*[Mm]\s*[-+.\d][MmLlHhVvCcSsQqTtAaZzEe\d\s,.+-]*$/.test(value)) return value;
}

export function parseEditorToolbar(serialized: unknown): EditorToolbarItem[] | undefined {
	if (typeof serialized !== "string" || serialized.length > 4096) return;
	let value: unknown;
	try { value = JSON.parse(serialized); } catch { return; }
	if (!Array.isArray(value) || value.length > 12) return;
	const items: EditorToolbarItem[] = [];
	const keys = new Set<string>();
	for (const raw of value) {
		const item = record(raw);
		if (!item) return;
		if (typeof item.command === "string" && commands.has(item.command) && item.id === undefined) {
			const key = `command:${item.command}`;
			if (keys.has(key)) return;
			keys.add(key);
			items.push({ command: item.command as EditorToolbarCommand });
			continue;
		}
		const { id, disabled, pressed } = item;
		const label = record(item.label);
		if (item.command !== undefined || typeof id !== "string" || !/^[a-z][a-z0-9_.-]{0,31}$/.test(id)
			|| !label || !validLabel(label.en) || !validLabel(label["zh-CN"])
			|| (disabled !== undefined && typeof disabled !== "boolean")
			|| (pressed !== undefined && typeof pressed !== "boolean") || keys.has(id)) return;
		keys.add(id);
		items.push({ id, label: { en: label.en, "zh-CN": label["zh-CN"] }, icon: readIconPath(item.icon), disabled, pressed });
	}
	return items;
}
