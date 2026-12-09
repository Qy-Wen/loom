import { useLayoutEffect, type RefObject } from "react";

/** Prefer above the composer; history editors near the top can open below instead. */
export function composerMenuPosition(anchor: HTMLElement, menu: HTMLElement): { left: number; top: number } {
	const rect = anchor.getBoundingClientRect();
	const above = rect.top - menu.offsetHeight - 6;
	return {
		left: Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8)),
		top: Math.max(8, Math.min(above >= 8 ? above : rect.bottom + 6, window.innerHeight - menu.offsetHeight - 8)),
	};
}
export function useComposerMenuPosition(open: boolean, anchor: RefObject<HTMLElement | null>, menu: RefObject<HTMLElement | null>): void {
	useLayoutEffect(() => {
		const target = anchor.current;
		const panel = menu.current;
		if (!open || !target || !panel) return;
		const place = () => {
			const { left, top } = composerMenuPosition(target, panel);
			panel.style.left = `${left}px`;
			panel.style.top = `${top}px`;
		};
		place();
		const observer = new ResizeObserver(place);
		observer.observe(target);
		observer.observe(panel);
		window.addEventListener("resize", place);
		window.addEventListener("scroll", place, true);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", place);
			window.removeEventListener("scroll", place, true);
		};
	}, [open, anchor, menu]);
}
