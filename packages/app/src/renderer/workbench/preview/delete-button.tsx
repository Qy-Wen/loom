import { useLocale } from "../../locale.tsx";

export function DeleteButton({ onDelete }: { onDelete: () => void }): React.JSX.Element {
	const { t } = useLocale();
	return (
		<button type="button" className="preview-delete-button danger" data-tooltip={t.common.delete}
			aria-label={t.common.delete} onClick={onDelete}>
			<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
				<path fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"
					d="M3 4.2h10M6.2 4.2V2.8h3.6v1.4M4.3 4.2l.5 9h6.4l.5-9M6.6 6.4v4.6M9.4 6.4v4.6" />
			</svg>
		</button>
	);
}
