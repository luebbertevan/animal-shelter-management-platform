import { useEffect, useRef, useSyncExternalStore } from "react";
import { refreshPlacement } from "../lib/refreshPlacement";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../lib/supabase";
import { useProtectedAuth } from "./useProtectedAuth";

type Incoming = { id: string; messages: { id: string }[] };

// Only store opaque ids. Keep a tab-local fallback for blocked browser storage.
const fallback = new Map<string, string>();
const changed = "fosty:read";
function subscribe(notify: () => void) {
	window.addEventListener(changed, notify);
	window.addEventListener("storage", notify);
	return () => {
		window.removeEventListener(changed, notify);
		window.removeEventListener("storage", notify);
	};
}

function readId(key: string) {
	try {
		return fallback.get(key) ?? localStorage.getItem(key);
	} catch {
		return fallback.get(key);
	}
}

function markRead(key: string, id: string) {
	if (readId(key) === id) return;
	try {
		localStorage.setItem(key, id);
		fallback.delete(key);
	} catch {
		fallback.set(key, id);
	}
	window.dispatchEvent(new Event(changed));
}

// One embedded, limited query for the pilot inbox. Exclude outgoing messages
// before limiting so sending a reply never conceals an unseen incoming message.
export function useUnreadChats(poll = false) {
	const { user, profile, isFoster } = useProtectedAuth();
	const org = profile.organization_id;
	const prefix = `fosty:read:${org}:${user.id}:`;
	const { data, isError, isPending, isPaused } = useQuery({
		queryKey: ["incoming", org, user.id, profile.role],
		queryFn: async () => {
			let query = supabase.from("conversations")
				.select("id,messages(id)")
				.eq("organization_id", org)
				.neq("messages.sender_id", user.id)
				.order("created_at", { referencedTable: "messages", ascending: false })
				.order("id", { referencedTable: "messages", ascending: false })
				.limit(1, { referencedTable: "messages" });
			if (isFoster) {
				query = query.eq("type", "foster_chat").eq("foster_profile_id", user.id);
			}
			const { data, error } = await query;
			if (error) throw error;
			return (data ?? []) as Incoming[];
		},
		staleTime: 10_000,
		refetchOnReconnect: "always",
		refetchInterval: poll ? 30_000 : false,
		retry: 1,
	});

	// The navigation poll also recovers missed placement events. Only refresh
	// when the server's incoming IDs change, never on local read receipts.
	const client = useQueryClient();
	const previous = useRef<{ prefix: string; ids: string } | null>(null);
	useEffect(() => {
		if (!poll || !data) return;
		const ids = JSON.stringify(data.map(row => [row.id, row.messages[0]?.id]).sort());
		if (previous.current?.prefix === prefix && previous.current.ids !== ids) {
			void refreshPlacement(client, user.id, org);
		}
		previous.current = { prefix, ids };
	}, [poll, data, prefix, client, user.id, org]);

	// Stable primitive snapshot for same-tab updates and other open tabs.
	const snapshot = () => JSON.stringify(data?.map(row => readId(prefix + row.id)) ?? []);
	const seen: (string | null)[] = JSON.parse(useSyncExternalStore(subscribe, snapshot));
	const unread = new Map<string, string>();
	data?.forEach((row, index) => {
		const latest = row.messages[0]?.id;
		if (latest && latest !== seen[index]) unread.set(row.id, latest);
	});
	return { unread, prefix, isError, isPending, isPaused };
}

export function useReadReceipt(
	conversationId: string,
	messages: { id: string }[] | undefined,
	end: React.RefObject<HTMLDivElement | null>,
	visible: boolean,
	refetch: () => Promise<unknown>
) {
	const { unread, prefix } = useUnreadChats();
	const incoming = unread.get(conversationId);
	const loaded = messages?.some(message => message.id === incoming);
	const ready = !!messages;

	// Recover missed realtime inserts without acknowledging unseen content.
	useEffect(() => {
		if (incoming && ready && !loaded) void refetch();
	}, [incoming, ready, loaded, refetch]);

	useEffect(() => {
		const sentinel = end.current;
		if (!visible || !sentinel || !incoming || !loaded) return;
		const observer = new IntersectionObserver(entries => {
			if (entries.at(-1)?.isIntersecting && !document.hidden) {
				markRead(prefix + conversationId, incoming);
			}
		});
		const observe = () => {
			observer.disconnect();
			if (!document.hidden) observer.observe(sentinel);
		};
		observe();
		document.addEventListener("visibilitychange", observe);
		return () => {
			observer.disconnect();
			document.removeEventListener("visibilitychange", observe);
		};
	}, [conversationId, end, incoming, loaded, prefix, visible]);
}
