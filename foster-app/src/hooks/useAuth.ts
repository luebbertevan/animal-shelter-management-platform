import { useEffect, useState } from "react";
import { authStorageKey, supabase } from "../lib/supabase";
import type { User } from "@supabase/supabase-js";

/**
 * Discriminated union type for authentication state
 * Makes it impossible to have invalid states (e.g., loading: false but user: null)
 */
export type AuthState =
	| { status: "loading" }
	| { status: "authenticated"; user: User }
	| { status: "unauthenticated" };

/**
 * Hook to get the current authentication state
 * Returns a discriminated union that encodes loading, authenticated, and unauthenticated states
 */
export function useAuth(): AuthState {
	const [state, setState] = useState<AuthState>({ status: "loading" });

	useEffect(() => {
		// The SDK emits INITIAL_SESSION before subsequent session changes.
		const {
			data: { subscription },
		} = supabase.auth.onAuthStateChange((_event, session) => {
			if (session?.user) {
				setState({ status: "authenticated", user: session.user });
			} else {
				setState({ status: "unauthenticated" });
			}
		});

		// Local-only logout has no SDK broadcast. Also handle browsers
		// without BroadcastChannel when the account changes in another tab.
		function syncSession(event: StorageEvent) {
			if (event.key !== authStorageKey && event.key !== null) return;
			if (!event.newValue) {
				setState({ status: "unauthenticated" });
			} else if (typeof BroadcastChannel === "undefined") {
				window.location.reload();
			}
		}
		window.addEventListener("storage", syncSession);
		return () => {
			window.removeEventListener("storage", syncSession);
			subscription.unsubscribe();
		};
	}, []);

	return state;
}
