import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { authStorageKey, supabase } from "../lib/supabase";

export default function LogoutButton() {
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const navigate = useNavigate();

	async function logOut() {
		setBusy(true);
		setFailed(false);
		try {
			const original = localStorage.getItem(authStorageKey);
			if (navigator.onLine) {
				const { error } = await supabase.auth.signOut({ scope: "local" });
				if (!error) return; // SIGNED_OUT closes protected routes.
			}

			// Auth retains the session on network failure. Clear only this
			// project's session, and never erase a replacement login from another tab.
			if (!original || original !== localStorage.getItem(authStorageKey)) {
				throw new Error("Session changed");
			}
			localStorage.removeItem(authStorageKey + "-code-verifier");
			localStorage.removeItem(authStorageKey + "-user");
			localStorage.removeItem(authStorageKey);
			navigate("/login", { replace: true, state: { localLogout: true } });
		} catch {
			setBusy(false);
			setFailed(true);
		}
	}

	return (
		<>
			<button type="button" disabled={busy} onClick={logOut}
				className="min-h-11 px-2 font-semibold text-[#175A56] underline underline-offset-4">
				{busy ? "Logging out…" : "Log out"}
			</button>
			{failed && <span role="alert">Could not log out. Reload and try again.</span>}
		</>
	);
}
