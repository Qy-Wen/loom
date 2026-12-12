const { contextBridge, ipcRenderer } = require("electron");

const action = (name, ...args) => ipcRenderer.sendToHost("loom-editor:action", name, ...args);
const limit = 10 * 1024 * 1024;
let history;

ipcRenderer.on("loom-editor:history", (_event, availability) => { history = availability; });

contextBridge.exposeInMainWorld("loomEditor", {
	onDocument(callback) {
		if (typeof callback !== "function") return;
		const receive = (_event, document) => callback(document);
		ipcRenderer.on("loom-editor:document", receive);
		action("ready");
		return () => ipcRenderer.removeListener("loom-editor:document", receive);
	},
	edit(text, generation) {
		if (typeof text === "string" && text.length <= limit && Number.isSafeInteger(generation)) {
			action("edit", text, generation);
		}
	},
	setEditing(editing) {
		if (typeof editing === "boolean") action("set-editing", editing);
	},
	setToolbar(items) {
		if (!Array.isArray(items) || items.length > 12) return;
		try {
			const serialized = JSON.stringify(items);
			if (serialized.length <= 4096) action("toolbar", serialized);
		} catch { /* Ignore entries that cannot be serialized. */ }
	},
	onToolbarAction(callback) {
		if (typeof callback !== "function") return;
		const receive = (_event, id) => callback(id);
		ipcRenderer.on("loom-editor:toolbar-action", receive);
		return () => ipcRenderer.removeListener("loom-editor:toolbar-action", receive);
	},
});

function isShortcut(event) {
	return event.isTrusted && !event.isComposing && (event.metaKey || event.ctrlKey) && !event.altKey;
}

window.addEventListener("keydown", (event) => {
	if (!isShortcut(event) || event.shiftKey || event.key.toLowerCase() !== "s") return;
	event.preventDefault();
	action("save");
}, true);

window.addEventListener("keydown", (event) => {
	if (!isShortcut(event) || event.defaultPrevented) return;
	const key = event.key.toLowerCase();
	const command = key === "z" ? (event.shiftKey ? "redo" : "undo") : key === "y" && !event.shiftKey ? "redo" : undefined;
	if (!command) return;
	if (!history?.[command] || !event.composedPath().some((node) =>
		node instanceof Element && node.hasAttribute("data-loom-document-editor"))) return;
	event.preventDefault();
	action(command);
});
