import type { HtmlPreviewMeasurement, HtmlPreviewSize } from "../../../shared/html-preview.ts";
import { createHtmlPreviewGuest } from "./html-preview-guest.ts";

const selector = ".markdown-embed-html[data-html-preview-src]";
const maximumViewport = { width: 4096, height: 8192 };
const recentSizes = new Map<string, { hostWidth: number; viewport: HtmlPreviewSize }>();

function defaultHeight(width: number): number {
	return Math.max(1, Math.round(width * 9 / 16));
}

function setAspectRatio(host: HTMLElement, { width, height }: HtmlPreviewSize): void {
	host.style.aspectRatio = height === defaultHeight(width) ? "" : `${width} / ${height}`;
}

function mountHtmlEmbed(host: HTMLElement, src: string, signal: AbortSignal): void {
	const guest = createHtmlPreviewGuest(host.ownerDocument, src, host.dataset.htmlPreviewTitle ?? "", true);
	let hostWidth = Math.max(1, host.clientWidth);
	const recent = recentSizes.get(src);
	let viewport = recent?.hostWidth === hostWidth ? recent.viewport : { width: hostWidth, height: defaultHeight(hostWidth) };
	function scaleGuest() {
		const width = host.clientWidth;
		const scale = Math.min(width / viewport.width, host.clientHeight / viewport.height);
		guest.style.scale = String(scale);
		guest.style.left = `${(width - viewport.width * scale) / 2}px`;
	}
	const resize = new ResizeObserver(() => {
		const width = host.clientWidth;
		if (!width || width === hostWidth) return scaleGuest();
		// Keep a wider layout if the guest previously expanded to fit horizontal overflow.
		const layoutWidth = viewport.width > hostWidth ? Math.max(width, viewport.width) : width;
		hostWidth = width;
		if (layoutWidth === viewport.width) return scaleGuest();
		viewport = { width: layoutWidth, height: Math.max(defaultHeight(layoutWidth), viewport.height) };
		updateViewport();
	});
	function updateViewport() {
		setAspectRatio(host, viewport);
		guest.style.inlineSize = `${viewport.width}px`;
		guest.style.blockSize = `${viewport.height}px`;
		scaleGuest();
	}
	function onSize(event: Electron.IpcMessageEvent) {
		if (event.channel !== "html-preview-size") return;
		const size: HtmlPreviewMeasurement | undefined = event.args[0];
		if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return;
		const { width, height, viewportWidth, viewportHeight, unstable } = size;
		if (!unstable && (viewportWidth !== viewport.width || viewportHeight !== viewport.height)) return;
		if (unstable || width > maximumViewport.width || height > maximumViewport.height) {
			// Fall back to the guest's scrollable viewport when its layout cannot converge or fit.
			guest.removeEventListener("ipc-message", onSize);
			resize.disconnect();
			recentSizes.delete(src);
			host.style.removeProperty("aspect-ratio");
			guest.style.cssText = "";
			return;
		}
		const layoutWidth = Math.max(hostWidth, width);
		viewport = { width: layoutWidth, height: Math.max(defaultHeight(layoutWidth), height) };
		updateViewport();
		recentSizes.delete(src);
		recentSizes.set(src, { hostWidth, viewport });
		if (recentSizes.size > 64) recentSizes.delete(recentSizes.keys().next().value!);
	}
	guest.addEventListener("ipc-message", onSize);
	updateViewport();
	host.append(guest);
	resize.observe(host);
	signal.addEventListener("abort", () => {
		guest.removeEventListener("ipc-message", onSize);
		resize.disconnect();
	}, { once: true });
}

/** Start each guest on its first visible frame and keep it alive while the embed is mounted. */
export function observeHtmlEmbeds(root: HTMLElement, signal: AbortSignal): void {
	const hosts = root.querySelectorAll<HTMLElement>(selector);
	if (!hosts.length || signal.aborted) return;
	const observer = new IntersectionObserver((entries) => {
		if (signal.aborted) return;
		for (const entry of entries) {
			if (!entry.isIntersecting || !entry.target.isConnected) continue;
			const host = entry.target as HTMLElement;
			observer.unobserve(host);
			if (!host.firstElementChild) mountHtmlEmbed(host, host.dataset.htmlPreviewSrc!, signal);
		}
	});
	for (const host of hosts) {
		const size = recentSizes.get(host.dataset.htmlPreviewSrc!);
		if (size) setAspectRatio(host, size.viewport);
		observer.observe(host);
	}
	signal.addEventListener("abort", () => {
		observer.disconnect();
		hosts.forEach((host) => host.replaceChildren());
	}, { once: true });
}
