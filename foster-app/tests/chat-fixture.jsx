import React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProtectedAuthContext } from "../src/contexts/ProtectedAuthContext";
import ConversationDetail from "../src/pages/messaging/ConversationDetail";
import MessagingPage from "../src/pages/messaging/MessagingPage";
import ProtectedLayout from "../src/components/ProtectedLayout";
import "../src/index.css";

const role = location.search.includes("foster") ? "foster" : "coordinator";
const auth = {
	user: { id: location.search.includes("second") ? "second" : "tester" },
	profile: { role, organization_id: "rescue" },
	isCoordinator: role === "coordinator",
	isFoster: role === "foster",
};
const initial = location.search.includes("inbox") ? "/chats" : location.search.includes("sidebar") ? "/chats?conversation=a" : "/chat/a";
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const root = createRoot(document.getElementById("root"));
const render = value => root.render(
	<ProtectedAuthContext.Provider value={value}>
		<QueryClientProvider client={client}>
			<MemoryRouter initialEntries={[initial]}>
				<ProtectedLayout>
					<Routes>
						<Route path="/chat/:conversationId" element={<ConversationDetail />} />
						<Route path="/chats" element={<MessagingPage />} />
					</Routes>
				</ProtectedLayout>
			</MemoryRouter>
		</QueryClientProvider>
	</ProtectedAuthContext.Provider>
);
render(auth);
window.addEventListener("switch-account", () => {
	render({ ...auth, user: { id: "second" } });
});
