import { useUnreadChats } from "../../hooks/useUnreadChats";
import { useState, useSyncExternalStore } from "react";
import { onlineManager, useQuery } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import type { Conversation } from "../../types";
import LoadingSpinner from "../ui/LoadingSpinner";
import { MagnifyingGlassIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { extractFullName } from "../../lib/supabaseUtils";

interface ConversationWithFosterName extends Conversation {
	foster_name?: string;
}

interface ConversationSidebarProps {
	selectedConversationId?: string;
	onSelectConversation: (conversationId: string) => void;
	className?: string;
}

async function fetchConversations(organizationId: string) {
	// Fetch all conversations for the organization
	const { data: conversations, error: conversationsError } = await supabase
		.from("conversations")
		.select(
			`
			id,
			organization_id,
			type,
			foster_profile_id,
			created_at,
			updated_at,
			profiles!conversations_foster_profile_id_fkey(full_name)
		`
		)
		.eq("organization_id", organizationId)
		.order("updated_at", { ascending: false });

	if (conversationsError || !conversations || conversations.some(c =>
		!c.id || c.organization_id !== organizationId ||
		(c.type !== "coordinator_group" && c.type !== "foster_chat")
	)) throw new Error("Could not verify the chat list.");

	// Transform conversations to include foster name
	const conversationsWithFosterName: ConversationWithFosterName[] = (
		conversations || []
	).map((conv) => ({
		id: conv.id,
		organization_id: conv.organization_id,
		type: conv.type,
		foster_profile_id: conv.foster_profile_id,
		created_at: conv.created_at,
		updated_at: conv.updated_at,
		foster_name: extractFullName(conv.profiles),
	}));

	// Sort conversations: coordinator_group first, then foster_chats
	const sortedConversations = conversationsWithFosterName.sort((a, b) => {
		if (a.type === "coordinator_group" && b.type !== "coordinator_group") {
			return -1;
		}
		if (a.type !== "coordinator_group" && b.type === "coordinator_group") {
			return 1;
		}
		// If both are same type, maintain the updated_at order
		return 0;
	});

	return sortedConversations;
}

const subscribe = (notify: () => void) => onlineManager.subscribe(notify);
const online = () => onlineManager.isOnline();
const title = (chat: ConversationWithFosterName) =>
	chat.type === "coordinator_group" ? "Coordinator Chat" : chat.foster_name || "Foster Chat";

export default function ConversationSidebar({
	selectedConversationId, onSelectConversation, className = "",
}: ConversationSidebarProps) {
	const { profile, user } = useProtectedAuth();
	const connected = useSyncExternalStore(subscribe, online);
	const incoming = useUnreadChats();
	const [search, setSearch] = useState("");
	const [onlyUnread, setOnlyUnread] = useState(false);
	const { data, isLoading, isError, isPaused, refetch } = useQuery({
		queryKey: ["conversations", profile.organization_id, user.id],
		queryFn: () => fetchConversations(profile.organization_id),
		retry: false,
		refetchOnReconnect: "always",
	});

	if (isLoading) return <LoadingSpinner />;
	if (isError || !data) return (
		<div className="p-4 text-[#183D47]">
			<p role="alert">{isPaused ? "Reconnect to open chats." : "Could not load chats."}</p>
			<button type="button" className="min-h-11 px-3 underline" disabled={isPaused}
				onClick={() => void refetch()}>Retry</button>
		</div>
	);

	const unknown = !connected || incoming.isError || incoming.isPaused;
	const ready = !unknown && !incoming.isPending;
	const filtered = onlyUnread && ready;
	const term = search.trim().toLocaleLowerCase();
	const visible = data.filter(chat => (!filtered || incoming.unread.has(chat.id)) &&
		title(chat).toLocaleLowerCase().includes(term));

	return (
		<section aria-label="Chats" className={`flex min-h-0 flex-col text-[#183D47] ${className}`}>
			<div className="border-b border-[#CFDED9] bg-[#FCFAF6] px-3 pb-2">
				<div className="flex min-h-14 items-center justify-between gap-1">
					<h2 className="border-l-4 border-[#EAA977] pl-2 text-lg font-semibold">Chats</h2>
					<button type="button" aria-pressed={filtered} disabled={!ready}
						className="min-h-11 rounded-lg border border-[#96B1AE] bg-white px-3 text-sm font-semibold aria-pressed:bg-[#183D47] aria-pressed:text-white disabled:opacity-60"
						onClick={() => setOnlyUnread(!onlyUnread)}>Unread only</button>
				</div>
				{unknown && <p role="status" className="pb-2 text-sm">Unread status unavailable. Showing all chats matching your search.</p>}
				<div className="flex items-center rounded-lg border border-[#96B1AE] bg-white focus-within:ring-2 focus-within:ring-[#216960]">
					<MagnifyingGlassIcon aria-hidden className="ml-3 size-5 shrink-0" />
					<input type="text" inputMode="search" autoComplete="off" aria-label="Find a chat"
						className="min-h-11 min-w-0 flex-1 px-2 outline-none placeholder:text-[#49686D]"
						placeholder="Find a chat" value={search} onChange={e => setSearch(e.target.value)}
						onKeyDown={e => { if (e.key === "Escape" && !e.nativeEvent.isComposing) setSearch(""); }} />
					{search && <button type="button" aria-label="Clear search" className="grid size-11 place-items-center"
						onClick={() => setSearch("")}><XMarkIcon className="size-5" /></button>}
				</div>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				{!visible.length && <p role="status" className="p-4 text-sm">
					{!data.length ? "No conversations yet" : term ? "No matching chats" : "No unread chats"}
				</p>}
				<ul className="divide-y divide-[#E3ECE9]">
					{visible.map(chat => (
						<li key={chat.id}>
							<button type="button" aria-current={chat.id === selectedConversationId || undefined}
								onClick={() => onSelectConversation(chat.id)}
								className="flex min-h-11 w-full items-center gap-2 px-4 text-left text-sm font-semibold hover:bg-[#EFF6F4] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#216960] aria-[current=true]:bg-[#DCEEE8]">
								<span className="min-w-0 flex-1 truncate">{title(chat)}</span>
								{ready && incoming.unread.has(chat.id) && (
									<span className="rounded-full bg-[#963F27] px-2 py-0.5 text-xs text-white">Unread</span>
								)}
							</button>
						</li>
					))}
				</ul>
			</div>
		</section>
	);
}
