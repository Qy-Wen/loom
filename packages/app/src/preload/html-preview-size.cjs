const { ipcRenderer } = require("electron");

// The sandboxed preload exchanges only geometry and scroll offsets with the embedder.
window.addEventListener("DOMContentLoaded", () => {
	const root = document.documentElement;
	const body = document.body;
	let frame = 0;
	let previousWidth = 0;
	let previousHeight = 0;
	let viewportWidth = window.innerWidth;
	let viewportHeight = window.innerHeight;
	let resizingPasses = 0;
	let scrollWindowStyle;
	let mirroredScroll = 0;
	let canScrollInWindow;

	ipcRenderer.on("html-preview-scroll-window", (_event, offset) => {
		if (offset === null) {
			scrollWindowStyle?.remove();
			scrollWindowStyle = undefined;
			window.scrollTo({ top: 0, behavior: "instant" });
			previousWidth = 0;
			schedule();
			return;
		}
		if (!Number.isFinite(offset)) return;
		if (!scrollWindowStyle) {
			scrollWindowStyle = document.createElement("style");
			// Keep wheel scrolling on the outer document. Programmatic scroll and focus still work.
			scrollWindowStyle.textContent = ":root { overflow-y: hidden !important; overscroll-behavior-y: auto !important; }";
			root.append(scrollWindowStyle);
			previousWidth = 0;
			schedule();
		}
		window.scrollTo({ top: offset, behavior: "instant" });
		mirroredScroll = window.scrollY;
	});
	window.addEventListener("scroll", () => {
		if (scrollWindowStyle && window.scrollY !== mirroredScroll) {
			mirroredScroll = window.scrollY;
			ipcRenderer.sendToHost("html-preview-scroll-offset", mirroredScroll);
		}
	}, { passive: true });

	function measure() {
		frame = 0;
		const scroller = document.scrollingElement ?? root;
		const width = scroller.scrollWidth;
		const roundedHeight = scroller.scrollHeight > scroller.clientHeight
			? scroller.scrollHeight
			: root.offsetHeight;
		// Integer scroll metrics can miss fractional overflow on high-DPI displays.
		const height = Math.max(roundedHeight, Math.ceil(root.getBoundingClientRect().height));
		const resized = viewportWidth !== window.innerWidth || viewportHeight !== window.innerHeight;
		viewportWidth = window.innerWidth;
		viewportHeight = window.innerHeight;
		const overflowing = width > scroller.clientWidth || height > scroller.clientHeight;
		resizingPasses = !scrollWindowStyle && resized && overflowing ? resizingPasses + 1 : 0;
		if (!resized && width === previousWidth && height === previousHeight) return;
		previousWidth = width;
		previousHeight = height;
		// Layout tied to viewport units can keep expanding each time the guest grows.
		const unstable = resizingPasses >= 4;
		canScrollInWindow ??= allowsShorterViewport();
		ipcRenderer.sendToHost("html-preview-size", {
			width, height, viewportWidth, viewportHeight, unstable,
			canScrollInWindow, scrollWindow: scrollWindowStyle !== undefined,
		});
		if (unstable) {
			resize.disconnect();
			mutations.disconnect();
			window.removeEventListener("resize", schedule);
			window.removeEventListener("load", schedule, true);
		}
	}

	function allowsShorterViewport() {
		// A shorter viewport changes the meaning of height-dependent layout and fixed or sticky elements.
		const heightDependent = /(?:\d|\.)(?:[sdl]?(?:vh|vb|vmin|vmax))\b|@media[^{}]*(?:height|orientation|aspect-ratio)|@container[^{}]*(?:height|block-size|aspect-ratio)/i;
		for (const element of root.querySelectorAll("*")) {
			const position = getComputedStyle(element).position;
			if (position === "fixed" || position === "sticky" || heightDependent.test(element.getAttribute("style") ?? "")) return false;
		}
		for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
			try {
				if (Array.from(sheet.cssRules).some((rule) => heightDependent.test(rule.cssText))) return false;
			} catch { return false; }
		}
		return true;
	}

	function schedule() {
		if (!frame) frame = requestAnimationFrame(measure);
	}

	const resize = new ResizeObserver(schedule);
	resize.observe(root);
	if (body) resize.observe(body);
	const mutations = new MutationObserver(schedule);
	mutations.observe(root, { attributes: true, childList: true, characterData: true, subtree: true });
	window.addEventListener("resize", schedule);
	window.addEventListener("load", schedule, true);
	schedule();
}, { once: true });
