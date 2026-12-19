interface Props {
	busy: boolean;
	unavailable: boolean;
	retry: () => void;
}

export default function RequestStatus({ busy, unavailable, retry }: Props) {
	if (unavailable) {
		return (
			<div role="alert" className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
				Your pending requests could not be verified. Check your connection and retry.
				<button type="button" onClick={retry} disabled={busy} className="block min-h-11 font-semibold underline">
					Retry request status
				</button>
			</div>
		);
	}
	return busy ? <p role="status" className="mb-3 text-sm">Checking your requests…</p> : null;
}
