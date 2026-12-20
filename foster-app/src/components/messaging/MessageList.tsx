import { ArrowDownIcon } from "@heroicons/react/24/outline";
import { useReadReceipt } from "../../hooks/useUnreadChats";
import { useRef, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import type {
	LifeStage,
	MessageWithLinks,
	MessageWithMetadata,
	PhotoMetadata,
} from "../../types";
import { getErrorMessage } from "../../lib/errorUtils";
import { transformMessageWithLinks } from "../../lib/messageLinkUtils";
import MessageBubble from "./MessageBubble";
import LoadingSpinner from "../ui/LoadingSpinner";
import Button from "../ui/Button";
import { fetchAnimalsByIds } from "../../lib/animalQueries";
import { TAG_TYPES } from "../../types";

interface MessageListProps {
	conversationId: string;
	scrollableContainerRef?: React.RefObject<HTMLDivElement | null>;
}

const MESSAGE_LIMIT = 100;
type ChatHistory = { messages: MessageWithMetadata[]; more: boolean };

async function fetchMessages(
	conversationId: string,
	signal: AbortSignal,
	before?: MessageWithMetadata
) {
	let query = supabase
		.from("messages")
		.select(
			`
			id,
			conversation_id,
			sender_id,
			content,
			created_at,
			edited_at,
			photo_urls,
			profiles!messages_sender_id_fkey(full_name),
			message_links(
				id,
				animal_id,
				group_id,
				foster_profile_id,
				animals(
					id,
					name,
					status,
					sex_spay_neuter_status,
					priority,
					photos,
					date_of_birth,
					group_id
				),
				animal_groups(
					id,
					name,
					description,
					animal_ids,
					priority,
					group_photos
				),
				profiles(full_name)
			)
		`
		)
		.eq("conversation_id", conversationId)
		.order("created_at", { ascending: false })
		.order("id", { ascending: false })
		.limit(MESSAGE_LIMIT + 1);

	// Keep the original timestamp precision. Restrict both values to scalar
	// tokens before interpolating them in PostgREST's compound filter.
	if (before) {
		const { created_at: time, id } = before;
		if (!/^[0-9T:.+Z-]+$/.test(time) || !/^[a-zA-Z0-9-]+$/.test(id)) {
			throw new Error("Could not verify the chat history.");
		}
		query = query.or(`created_at.lt.${time},and(created_at.eq.${time},id.lt.${id})`);
	}

	const { data, error } = await query.abortSignal(signal);

	if (error) {
		throw new Error(
			getErrorMessage(
				error,
				"Failed to fetch messages. Please try again."
			)
		);
	}

	// Transform data to include sender name and tags
	// The JOIN returns profiles as a nested object: { profiles: { full_name: "..." } }
	// message_links includes joined data from animals, animal_groups, and profiles
	// Cast the data to our known type since Supabase doesn't infer JOIN types
	const messagesWithProfile = (data || []) as unknown as MessageWithLinks[];
	if (messagesWithProfile.some(row => row.conversation_id !== conversationId)) {
		throw new Error("Could not verify the messages in this chat.");
	}

	return {
		rows: messagesWithProfile.slice(0, MESSAGE_LIMIT).map(transformMessageWithLinks),
		more: messagesWithProfile.length > MESSAGE_LIMIT,
	};
}

// Recheck the whole open window, including late links on earlier pages.
// Stop at the same message, not the same count: replies shift page boundaries.
async function readWindow(
	conversationId: string, signal: AbortSignal, previous?: ChatHistory, extend = false
): Promise<ChatHistory> {
	const rows: MessageWithMetadata[] = [];
	const ids = new Set<string>();
	const oldest = previous?.messages[0];
	let target = oldest ? Infinity : MESSAGE_LIMIT;
	while (true) {
		const page = await fetchMessages(conversationId, signal, rows.at(-1));
		for (const row of page.rows) {
			if (ids.has(row.id)) throw new Error("Could not verify the chat history.");
			ids.add(row.id);
			rows.push(row);
			if (row.id === oldest?.id) {
				target = Math.max(MESSAGE_LIMIT, rows.length) + (extend ? MESSAGE_LIMIT : 0);
			}
			if (rows.length === target) {
				return { messages: rows.reverse(), more: page.more || row !== page.rows.at(-1) };
			}
		}
		if (!page.more) return { messages: rows.reverse(), more: false };
		// If the boundary was removed, stop once we pass its timestamp.
		if (oldest && target === Infinity && Date.parse(rows.at(-1)!.created_at) < Date.parse(oldest.created_at)) {
			return { messages: rows.reverse(), more: true };
		}
	}
}

export default function MessageList({
	conversationId,
	scrollableContainerRef: parentScrollableContainerRef,
}: MessageListProps) {
	const { user, profile } = useProtectedAuth();
	const queryClient = useQueryClient();
	const messagesEndRef = useRef<HTMLDivElement>(null);
	const messagesContainerRef = useRef<HTMLDivElement>(null);
	const extending = useRef(false);
	const [away, setAway] = useState(false);
	const {
		data: history, isLoading, isError, error, refetch, isFetching, isPaused,
	} = useQuery<ChatHistory>({
		queryKey: ["messages", conversationId, profile.organization_id, user.id],
		queryFn: ({ queryKey, signal }) => readWindow(
			conversationId, signal, queryClient.getQueryData<ChatHistory>(queryKey), extending.current
		),
		enabled: !!conversationId,
		refetchInterval: 30_000,
		refetchOnReconnect: "always",
		refetchOnWindowFocus: "always",
	});
	const messages = history?.messages;
	async function loadOlderMessages() {
		if (extending.current || isFetching || isPaused) return;
		extending.current = true;
		try {
			await refetch();
		} finally {
			extending.current = false;
		}
	}

	useReadReceipt(
		conversationId, messages, messagesEndRef,
		!isError && !!messages?.length, refetch
	);

	// Collect unique animal IDs for any GROUP tags currently in the message list.
	// This lets GroupCard fall back to individual animal photos when a group has no group photos.
	const groupTaggedAnimalIds = useMemo(() => {
		const idSet = new Set<string>();
		(messages || []).forEach((msg) => {
			(msg.tags || []).forEach((tag) => {
				if (
					tag.type === TAG_TYPES.GROUP &&
					tag.group &&
					Array.isArray(tag.group.animal_ids)
				) {
					tag.group.animal_ids.forEach((animalId) => {
						if (animalId) idSet.add(animalId);
					});
				}
			});
		});
		return Array.from(idSet).sort();
	}, [messages]);

	// Fetch only the animals referenced by those group tags (minimal fields for the card UI).
	const { data: animalsForTaggedGroups = [] } = useQuery({
		queryKey: [
			"messages-tagged-group-animals",
			profile.organization_id,
			groupTaggedAnimalIds,
		],
		queryFn: async () => {
			return fetchAnimalsByIds(groupTaggedAnimalIds, profile.organization_id, {
				fields: ["id", "photos", "life_stage"],
			});
		},
		enabled: groupTaggedAnimalIds.length > 0,
	});

	// Map for GroupCard: Key = animal ID, Value = { photos, life_stage }
	const animalDataMap = useMemo(() => {
		const map = new Map<
			string,
			{ photos?: PhotoMetadata[]; life_stage?: LifeStage }
		>();
		animalsForTaggedGroups.forEach((animal) => {
			if (animal.id) {
				map.set(animal.id, {
					photos: animal.photos,
					life_stage: animal.life_stage,
				});
			}
		});
		return map;
	}, [animalsForTaggedGroups]);

	// Track a specific visible bubble. Height deltas for the entire list
	// would count replies below the reader as well as tags above them.
	const anchor = useRef<{ node: HTMLElement; offset: number } | null>(null);
	useLayoutEffect(() => {
		const pane = parentScrollableContainerRef?.current ?? messagesContainerRef.current?.parentElement;
		if (!pane || !messages?.length || isError) return;
		const bubbles = pane.querySelectorAll<HTMLElement>("[data-chat-row]");
		const saved = anchor.current;
		if (!saved) pane.scrollTop = pane.scrollHeight;
		else {
			const node = pane.contains(saved.node) ? saved.node :
				Array.from(bubbles).find(el => el.dataset.chatRow === saved.node.dataset.chatRow);
			if (node) pane.scrollTop += node.getBoundingClientRect().top - pane.getBoundingClientRect().top - saved.offset;
		}
		const remember = () => {
			const atEnd = pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 2;
			setAway(!atEnd);
			if (atEnd) {
				anchor.current = null;
				return;
			}
			const top = pane.getBoundingClientRect().top;
			let low = 0, high = bubbles.length;
			while (low < high) {
				const mid = (low + high) >>> 1;
				if (bubbles[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
				else high = mid;
			}
			const node = bubbles[low];
			if (node) anchor.current = { node, offset: node.getBoundingClientRect().top - top };
		};
		pane.addEventListener("scroll", remember);
		return () => pane.removeEventListener("scroll", remember);
	}, [messages, parentScrollableContainerRef, isError]);

	// Set up Supabase Realtime subscription for new messages
	useEffect(() => {
		if (!conversationId) return;

		// Create a channel for this conversation
		const channel = supabase
			.channel(`messages:${conversationId}`)
			.on(
				"postgres_changes",
				{
					event: "INSERT",
					schema: "public",
					table: "messages",
					filter: `conversation_id=eq.${conversationId}`,
				},
				(payload) => {
					const newMessage = payload.new;
					if (newMessage.conversation_id !== conversationId) return;
					// Use the same scoped, ordered read as polling and send recovery.
					void queryClient.invalidateQueries({
						queryKey: ["messages", conversationId, profile.organization_id, user.id],
					});
					if (newMessage.sender_id !== user.id) {
						void queryClient.invalidateQueries({
							queryKey: ["incoming", profile.organization_id, user.id],
						});
					}
				}
			)
			.subscribe((status) => {
				// Handle connection status changes
				if (status === "SUBSCRIBED") {
					console.log("Subscribed to real-time messages");
				} else if (status === "CHANNEL_ERROR") {
					console.error("Error subscribing to real-time messages");
				} else if (status === "TIMED_OUT") {
					console.warn("Real-time subscription timed out");
				}
			});

		// Cleanup: unsubscribe when component unmounts or conversation changes
		return () => {
			supabase.removeChannel(channel);
		};
	}, [conversationId, queryClient, profile.organization_id, user.id]);

	if (isLoading) {
		return (
			<div className="p-4 flex items-center justify-center min-h-[200px]">
				<LoadingSpinner message="Loading messages..." />
			</div>
		);
	}

	if (isError) {
		return (
			<div className="p-4 flex flex-col items-center justify-center min-h-[200px] space-y-4">
				<p className="text-red-500 text-center">
					{error instanceof Error
						? error.message
						: "Failed to load messages"}
				</p>
				<Button
					onClick={() => refetch()}
					variant="outline"
					className="w-auto"
				>
					Try Again
				</Button>
			</div>
		);
	}

	if (!messages || messages.length === 0) {
		const organizationDisplayName =
			profile.organization_name?.trim() || "your rescue staff";
		const emptyStateMessage =
			profile.role === "foster"
				? `Start your conversation with ${organizationDisplayName}!`
				: "Start the conversation!";

		return (
			<div className="p-4 flex items-center justify-center min-h-[200px]">
				<div className="text-center text-gray-500">
					<p className="text-lg mb-2">No messages yet</p>
					<p className="text-sm">{emptyStateMessage}</p>
				</div>
			</div>
		);
	}

	// Time threshold for grouping messages (5 minutes in milliseconds)
	const GROUP_TIME_THRESHOLD = 5 * 60 * 1000;

	// Helper to check if two messages should be grouped
	const shouldGroup = (
		current: MessageWithMetadata,
		other: MessageWithMetadata | undefined
	): boolean => {
		if (!other) return false;
		if (current.sender_id !== other.sender_id) return false;
		const timeDiff = Math.abs(
			new Date(current.created_at).getTime() -
				new Date(other.created_at).getTime()
		);
		return timeDiff <= GROUP_TIME_THRESHOLD;
	};

	return (
		<div ref={messagesContainerRef} className="px-4 py-3 [overflow-anchor:none]">
			{history.more && (
				<div className="flex justify-center py-2">
					<button type="button" onClick={loadOlderMessages} disabled={isFetching || isPaused}
						className="min-h-11 rounded-full border border-rose-200 bg-rose-50 px-4 text-sm font-semibold text-rose-900 hover:bg-rose-100 disabled:opacity-60">
						{isPaused ? "Reconnect for older messages" : "Load older messages"}
					</button>
				</div>
			)}

			{messages.map((message, index) => {
				const isOwnMessage = message.sender_id === user.id;
				const prevMessage = index > 0 ? messages[index - 1] : undefined;
				const nextMessage =
					index < messages.length - 1
						? messages[index + 1]
						: undefined;

				// Determine grouping
				const isFirstInGroup = !shouldGroup(message, prevMessage);
				const isLastInGroup = !shouldGroup(message, nextMessage);

				return (
					<MessageBubble
						key={message.id}
						message={{
							id: message.id,
							content: message.content,
							created_at: message.created_at,
							sender_name: message.sender_name,
							photo_urls: message.photo_urls,
							tags: message.tags,
						}}
						isOwnMessage={isOwnMessage}
						isFirstInGroup={isFirstInGroup}
						isLastInGroup={isLastInGroup}
						animalDataMap={animalDataMap}
						organizationId={profile.organization_id}
					/>
				);
			})}
			{away && (
				<div className="sticky bottom-3 z-10 -mt-11 flex h-11 justify-end pointer-events-none">
					<button type="button" aria-label="Jump to latest"
						className="pointer-events-auto flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full bg-rose-900 px-3 text-sm font-semibold text-white shadow-md hover:bg-rose-950"
						onClick={() => {
							const pane = parentScrollableContainerRef?.current;
							if (pane) {
								anchor.current = null;
								pane.scrollTop = pane.scrollHeight;
							}
						}}>
						<span className="hidden sm:inline">Jump to latest</span>
						<ArrowDownIcon aria-hidden="true" className="size-5" />
					</button>
				</div>
			)}
			<div ref={messagesEndRef} className="h-px" />
		</div>
	);
}
