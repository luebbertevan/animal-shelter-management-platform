import React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProtectedAuthContext } from "../src/contexts/ProtectedAuthContext";
import ConversationDetail from "../src/pages/messaging/ConversationDetail";
import MessagingPage from "../src/pages/messaging/MessagingPage";
import "../src/index.css";

const role = location.search.includes("foster") ? "foster" : "coordinator";
const auth = {
	user: { id: "tester" },
	profile: { role, organization_id: "rescue" },
	isCoordinator: role === "coordinator",
	isFoster: role === "foster",
};
const initial = location.search.includes("sidebar") ? "/chats?conversation=a" : "/chat/a";
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

createRoot(document.getElementById("root")).render(
	<ProtectedAuthContext.Provider value={auth}>
		<QueryClientProvider client={client}>
			<MemoryRouter initialEntries={[initial]}>
				<div className="pt-12 sm:pt-16 md:pt-20">
					<Routes>
						<Route path="/chat/:conversationId" element={<ConversationDetail />} />
						<Route path="/chats" element={<MessagingPage />} />
					</Routes>
				</div>
			</MemoryRouter>
		</QueryClientProvider>
	</ProtectedAuthContext.Provider>
);
