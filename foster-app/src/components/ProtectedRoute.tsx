import { useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAuth, type AuthState } from "../hooks/useAuth";
import { useUserProfile } from "../hooks/useUserProfile";
import { ProtectedAuthContext } from "../contexts/ProtectedAuthContext";
import LoadingSpinner from "./ui/LoadingSpinner";
import Button from "./ui/Button";
import LogoutButton from "./LogoutButton";

// A new client also isolates late query results and component state on account changes.
function PrivateCache({ children }: { children: ReactNode }) {
	const [client] = useState(() => new QueryClient());
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function ProfileGate({ auth, children }: {
	auth: Extract<AuthState, { status: "authenticated" }>;
	children: ReactNode;
}) {
	const state = useUserProfile(auth);
	if (state.status === "loading") return <LoadingSpinner />;
	if (state.status === "error") {
		return (
			<div className="min-h-screen flex items-center justify-center p-4">
				<div className="text-center max-w-sm">
					<p role="alert" className="mb-4">
						We could not verify your access. Check your connection and try again.
						If this continues, ask your coordinator to check your account.
					</p>
					<Button onClick={() => window.location.reload()}>Try again</Button>
					<LogoutButton />
				</div>
			</div>
		);
	}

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
