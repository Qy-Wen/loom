import type { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Messages } from "../../../shared/locale.ts";
import { useLocale } from "../../locale.tsx";
import { markdownHeadings, type MarkdownHeading } from "./markdown.ts";

interface OutlineEntry extends MarkdownHeading {
	id: string;
	endLine: number;
	children: OutlineEntry[];
}

function buildOutline(doc: Text) {
	const entries: OutlineEntry[] = [];
	const stack: OutlineEntry[] = [];
	const roots: OutlineEntry[] = [];
	const counts = new Map<string, number>();
	for (const heading of markdownHeadings(doc.toString())) {
		const key = `${heading.level}:${heading.label}`;
		const occurrence = (counts.get(key) ?? 0) + 1;
		counts.set(key, occurrence);
		while (stack.length && stack[stack.length - 1].level >= heading.level) {
			stack.pop()!.endLine = heading.line;
		}
		const entry = { ...heading, id: `${occurrence}:${key}`, endLine: doc.lines + 1, children: [] };
		(stack[stack.length - 1]?.children ?? roots).push(entry);
		stack.push(entry);
		entries.push(entry);
	}
	return { entries, roots };
}

interface OutlineListProps {
	entries: OutlineEntry[];
	currentLine: number | null;
	onJump: (entry: OutlineEntry) => void;
	labels: Messages["preview"];
	id?: string;
	hidden?: boolean;
}

function OutlineList({ entries, id, hidden, ...props }: OutlineListProps): React.JSX.Element {
	return <ul className="markdown-outline-list" id={id} hidden={hidden}>
		{entries.map((entry) => <OutlineRow key={entry.id} entry={entry} {...props} />)}
	</ul>;
}

function OutlineRow({ entry, currentLine, labels, onJump }: Omit<OutlineListProps, "entries" | "id" | "hidden"> & { entry: OutlineEntry }): React.JSX.Element {
	const [expanded, setExpanded] = useState(true);
	const childrenId = useId();
	const label = entry.label || labels.outlineUntitled;
	const current = currentLine === entry.line || (!expanded && currentLine !== null && currentLine > entry.line && currentLine < entry.endLine);
	return <li>
		<div className="markdown-outline-row">
			{entry.children.length > 0 && <button type="button" className="markdown-outline-disclosure" aria-label={labels.outlineChildren(label)}
				aria-expanded={expanded} aria-controls={childrenId} onClick={() => setExpanded(!expanded)}>
				<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
					<path d="m6 4 4 4-4 4" />
				</svg>
			</button>}
			<button type="button" className="markdown-outline-heading" aria-current={current ? "location" : undefined} onClick={() => onJump(entry)}>{label}</button>
		</div>
		{entry.children.length > 0 && <OutlineList entries={entry.children} id={childrenId} hidden={!expanded} currentLine={currentLine} labels={labels} onJump={onJump} />}
	</li>;
}

const headingMargin = 20;

export function MarkdownOutline({ view, doc }: { view: EditorView; doc: Text }): React.JSX.Element {
	const { t } = useLocale();
	const indexedDoc = useDeferredValue(doc);
	const { entries, roots } = useMemo(() => buildOutline(indexedDoc), [indexedDoc]);
	const [currentLine, setCurrentLine] = useState<number | null>(null);
	const recentJump = useRef<number | null>(null);

	useEffect(() => {
		const { scrollDOM } = view;
		let disposed = false;
		const measure = () => view.requestMeasure({
			key: scrollDOM,
			read: () => {
				if (disposed || view.state.doc !== indexedDoc || !entries.length) return undefined;
				const top = scrollDOM.scrollTop - view.documentPadding.top;
				const atEnd = scrollDOM.scrollTop > 0 && scrollDOM.scrollTop + scrollDOM.clientHeight >= scrollDOM.scrollHeight - 1;
				const jumped = recentJump.current;
				if (atEnd && jumped !== null) {
					const block = view.lineBlockAt(indexedDoc.line(jumped).from);
					if (block.bottom >= top && block.top <= top + scrollDOM.clientHeight) return jumped;
				}
				recentJump.current = null;
				const from = view.lineBlockAtHeight(top + headingMargin + 1).from;
				const line = atEnd ? indexedDoc.lines : indexedDoc.lineAt(from).number;
				return entries.findLast((entry) => entry.line <= line)?.line ?? null;
			},
			write: (line) => { if (line !== undefined && !disposed) setCurrentLine(line); },
		});
		recentJump.current = null;
		measure();
		const resize = new ResizeObserver(measure);
		resize.observe(scrollDOM);
		scrollDOM.addEventListener("scroll", measure, { passive: true });
		return () => {
			disposed = true;
			resize.disconnect();
			scrollDOM.removeEventListener("scroll", measure);
		};
	}, [entries, indexedDoc, view]);

	function jump(entry: OutlineEntry) {
		const currentDoc = view.state.doc;
		const line = currentDoc === indexedDoc ? entry.line : buildOutline(currentDoc).entries.find((item) => item.id === entry.id)?.line;
		if (line === undefined) return;
		const position = currentDoc.line(line).from;
		recentJump.current = line;
		setCurrentLine(line);
		view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: "start", yMargin: headingMargin }) });
		view.focus();
	}

	return <nav className="markdown-outline thin-scroll" aria-label={t.preview.outline} onMouseDown={(event) => {
		// Keep the editor focused until the outline button's click action runs.
		if (event.button === 0 && view.contentDOM.contains(view.root.activeElement) && event.target instanceof Element && event.target.closest("button")) {
			event.preventDefault();
		}
	}}>
		{roots.length > 0
			? <OutlineList entries={roots} currentLine={currentLine} labels={t.preview} onJump={jump} />
			: <p className="markdown-outline-message">{t.preview.outlineEmpty}</p>}
	</nav>;
}
