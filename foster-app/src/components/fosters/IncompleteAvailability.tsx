export default function IncompleteAvailability({ retry, busy }: { retry: () => void; busy: boolean }) {
	return (
		<div role="status" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">
			Some group details could not be verified. Those listings are hidden until they match.
			<button type="button" disabled={busy} onClick={retry} className="block min-h-11 font-semibold underline">
				Refresh availability
			</button>
		</div>
	);
}
