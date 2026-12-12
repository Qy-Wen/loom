import { session, type Session, type WebPreferences } from "electron";
import {
	EDITOR_EXTENSION_SCHEME, editorExtensionPartition, editorExtensionUrl,
} from "../../shared/editor-extension.ts";
import guestPreload from "../../preload/editor-extension.cjs?asset";
import type { EditorPackages } from "./packages.ts";

const policy = [
	"sandbox allow-scripts allow-same-origin", "default-src 'none'",
	// SpessaSynth compiles its SF3 decoder as WebAssembly in the audio worklet.
	"script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
	"img-src 'self' data:", "media-src 'self'", "connect-src 'self'", "worker-src 'self'",
	"base-uri 'none'", "form-action 'none'",
].join("; ");

const mimeTypes = new Map([
	["html", "text/html; charset=utf-8"], ["css", "text/css; charset=utf-8"],
	["js", "text/javascript; charset=utf-8"], ["mjs", "text/javascript; charset=utf-8"],
	["json", "application/json"], ["woff2", "font/woff2"], ["woff", "font/woff"],
	["png", "image/png"], ["svg", "image/svg+xml"], ["wasm", "application/wasm"],
]);

export function allowEditorExtension(packages: EditorPackages) {
	const sessions = new Map<string, Session>();
	function getSession(id: string, revision: string): Session {
		const partition = editorExtensionPartition(id, revision);
		const existing = sessions.get(partition);
		if (existing) return existing;
		const isolated = session.fromPartition(partition, { cache: false });
		isolated.setPermissionCheckHandler(() => false);
		isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
		isolated.setDevicePermissionHandler(() => false);
		isolated.on("will-download", (event) => event.preventDefault());
		isolated.enableNetworkEmulation({ offline: true });
		isolated.webRequest.onBeforeRequest(({ url }, callback) => {
			const request = URL.parse(url);
			callback({ cancel: request?.protocol !== `${EDITOR_EXTENSION_SCHEME}:` || request.host !== id });
		});
		isolated.protocol.handle(EDITOR_EXTENSION_SCHEME, ({ url, method }) => {
			const request = new URL(url);
			const path = request.pathname.slice(1);
			const installed = packages.get(id);
			const bytes = request.host === id && method === "GET" && installed?.extension.revision === revision
				? installed.files.get(path) : undefined;
			if (!bytes) return new Response(null, { status: 404 });
			const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
			return new Response(new Uint8Array(bytes), {
				headers: {
					"Content-Type": mimeTypes.get(extension) ?? "application/octet-stream",
					"Content-Security-Policy": policy,
					"X-Content-Type-Options": "nosniff",
					"X-DNS-Prefetch-Control": "off",
					"Cache-Control": "no-store",
				},
			});
		});
		sessions.set(partition, isolated);
		return isolated;
	}

	return (preferences: WebPreferences, params: Record<string, string>): boolean => {
		const id = URL.parse(params.src)?.hostname;
		const revision = id && packages.get(id)?.extension.revision;
		if (!id || !revision || params.src !== editorExtensionUrl(id, revision)
			|| params.partition !== editorExtensionPartition(id, revision)) return false;
		for (const key of Object.keys(preferences) as (keyof WebPreferences)[]) delete preferences[key];
		Object.assign(preferences, {
			session: getSession(id, revision),
			partition: editorExtensionPartition(id, revision),
			preload: guestPreload,
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			webSecurity: true,
		} satisfies WebPreferences);
		delete params.httpreferrer;
		delete params.useragent;
		return true;
	};
}
