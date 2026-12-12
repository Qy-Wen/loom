const { contextBridge, ipcRenderer } = require("electron");

const action = (name, ...args) => ipcRenderer.sendToHost("loom-editor:action", name, ...args);
const limit = 10 * 1024 * 1024;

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
});

window.addEventListener("keydown", (event) => {
	if (!event.isTrusted || event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey) return;
	const key = event.key.toLowerCase();
	const command = key === "s" && !event.shiftKey ? "save"
		: key === "z" ? (event.shiftKey ? "redo" : "undo")
		: key === "y" && !event.shiftKey ? "redo" : undefined;
	if (!command) return;
	event.preventDefault();
	action(command);
}, true);
