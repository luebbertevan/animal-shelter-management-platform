import { useEffect, useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useAuth, type AuthState } from "../hooks/useAuth";
import { useUserProfile } from "../hooks/useUserProfile";
import { ProtectedAuthContext } from "../contexts/ProtectedAuthContext";
import LoadingSpinner from "./ui/LoadingSpinner";
import FormContainer from "./ui/FormContainer";
import Button from "./ui/Button";
import LogoutButton from "./LogoutButton";

// A new client also isolates late query results and component state on account changes.
function PrivateCache({ children }: { children: ReactNode }) {
	const [client] = useState(() => new QueryClient());
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function AccessRecovery() {
	const client = useQueryClient();
	const [offline, setOffline] = useState(() => !navigator.onLine);

	useEffect(() => {
		const disconnected = () => setOffline(true);
		const reconnect = () => {
			setOffline(false);
			// A cold offline launch can miss the initial network event.
			// Recheck membership before mounting any protected screens.
			void client.refetchQueries({ queryKey: ["profile"], type: "active" });
		};
		window.addEventListener("offline", disconnected);
		window.addEventListener("online", reconnect);
		return () => {
			window.removeEventListener("offline", disconnected);
			window.removeEventListener("online", reconnect);
		};
	}, [client]);

	return (
		<FormContainer title={offline ? "Offline" : "Access check"} footer={<LogoutButton />}>
			<p role="alert" className="mb-4 text-sm leading-5">
				{offline
					? "Connect to the internet to open Fosty. We’ll check your access when you’re back online."
					: "We could not verify your access. Check your connection and try again. If this continues, ask your coordinator to check your account."}
			</p>
			<Button className="min-h-11" onClick={() => window.location.reload()}>Try again</Button>
		</FormContainer>
	);
}

function ProfileGate({ auth, children }: {
	auth: Extract<AuthState, { status: "authenticated" }>;
	children: ReactNode;
}) {
	const state = useUserProfile(auth);
	if (state.status === "loading") return <LoadingSpinner />;
	if (state.status === "error") return <AccessRecovery />;

	const { profile } = state;
	return (
		<PrivateCache key={JSON.stringify([profile.organization_id, profile.role])}>
			<ProtectedAuthContext.Provider value={{
				user: auth.user,
				profile,
				isFoster: profile.role === "foster",
				isCoordinator: profile.role === "coordinator",
			}}>
				{children}
			</ProtectedAuthContext.Provider>
		</PrivateCache>
	);
}

export default function ProtectedRoute({ children }: { children: ReactNode }) {
	const auth = useAuth();
	if (auth.status === "loading") return <LoadingSpinner />;
	if (auth.status === "unauthenticated") return <Navigate to="/login" replace />;

	return (
		<PrivateCache key={auth.user.id}>
			<ProfileGate auth={auth}>{children}</ProfileGate>
		</PrivateCache>
	);
}
