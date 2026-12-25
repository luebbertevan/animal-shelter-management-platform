import { BrowserRouter, Routes, Route, Navigate, Outlet } from "react-router-dom";
import { useAuth } from "./hooks/useAuth";
import { expiredLink } from "./lib/supabase";
import FormContainer from "./components/ui/FormContainer";
import Login from "./pages/Login";
import SignUp from "./pages/SignUp";
import Schedule from "./pages/Schedule";
import Dashboard from "./pages/Dashboard";
import AnimalsList from "./pages/animals/AnimalsList";
import AnimalDetail from "./pages/animals/AnimalDetail";
import NewAnimal from "./pages/animals/NewAnimal";
import EditAnimal from "./pages/animals/EditAnimal";
import GroupsList from "./pages/animals/GroupsList";
import GroupDetail from "./pages/animals/GroupDetail";
import NewGroup from "./pages/animals/NewGroup";
import EditGroup from "./pages/animals/EditGroup";
import BulkAddAnimals from "./pages/animals/BulkAddAnimals";
import ConversationDetail from "./pages/messaging/ConversationDetail";
import MessagingPage from "./pages/messaging/MessagingPage";
import FostersList from "./pages/fosters/FostersList";
import FosterDetail from "./pages/fosters/FosterDetail";
import ProtectedRoute from "./components/ProtectedRoute";
import ProtectedLayout from "./components/ProtectedLayout";
import CoordinatorOnlyRoute from "./components/CoordinatorOnlyRoute";
import FostersNeeded from "./pages/fosters/FostersNeeded";
import FosterRequests from "./pages/fosters/FosterRequests";

function EntryRedirect() {
	const auth = useAuth();
	if (expiredLink) return <Navigate to="/login" replace state={{ expiredLink: true }} />;
	// Another tab can hold the SDK lock. Keep the confirmation URL intact
	// until Auth has read it and finished restoring the session.
	if (auth.status === "loading") {
		return (
			<FormContainer title="Opening Fosty">
				<p role="status" className="text-sm leading-5">Checking your sign-in…</p>
			</FormContainer>
		);
	}
	return <Navigate to={auth.status === "authenticated" ? "/dashboard" : "/login"} replace />;
}

function App() {
	return (
		<BrowserRouter>
			<Routes>
				<Route path="/" element={<EntryRedirect />} />
				<Route path="/login" element={<Login />} />
				<Route path="/signup" element={<SignUp />} />
				<Route element={
					<ProtectedRoute>
						<ProtectedLayout><Outlet /></ProtectedLayout>
					</ProtectedRoute>
				}>
					<Route path="/dashboard" element={<Dashboard />} />
					<Route path="/schedule" element={<Schedule />} />
					<Route path="/animals/:id/:slug?" element={<AnimalDetail />} />
					<Route path="/groups/:id" element={<GroupDetail />} />
					<Route path="/chat/:conversationId?" element={<ConversationDetail />} />
					<Route path="/fosters-needed" element={<FostersNeeded />} />
					<Route element={<CoordinatorOnlyRoute><Outlet /></CoordinatorOnlyRoute>}>
						<Route path="/animals" element={<AnimalsList />} />
						<Route path="/animals/new" element={<NewAnimal />} />
						<Route path="/animals/bulk-add" element={<BulkAddAnimals />} />
						<Route path="/animals/:id/edit" element={<EditAnimal />} />
						<Route path="/groups" element={<GroupsList />} />
						<Route path="/groups/new" element={<NewGroup />} />
						<Route path="/groups/:id/edit" element={<EditGroup />} />
						<Route path="/chats" element={<MessagingPage />} />
						<Route path="/foster-requests" element={<FosterRequests />} />
						<Route path="/fosters" element={<FostersList />} />
						<Route path="/fosters/:id" element={<FosterDetail />} />
					</Route>
				</Route>
			</Routes>
		</BrowserRouter>
	);
}

export default App;
