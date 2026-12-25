import { useEffect, useRef } from "react";

// The protected route unmounts on account or organization changes.
// Stop pending reads from starting additional writes in another session.
export function useIntakeSignal() {
	const controller = useRef<AbortController | null>(null);
	useEffect(() => {
		const current = new AbortController();
		controller.current = current;
		return () => current.abort();
	}, []);
	return () => controller.current?.signal;
}
