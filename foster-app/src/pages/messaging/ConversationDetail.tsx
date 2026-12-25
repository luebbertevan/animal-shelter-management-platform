import { useParams, Link, Navigate, useNavigate } from "react-router-dom";
import { useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftIcon } from "@heroicons/react/24/outline";
import { fetchConversation } from "../../lib/conversationQueries";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import type { Conversation } from "../../types";
import MessageList from "../../components/messaging/MessageList";
import MessageInput from "../../components/messaging/MessageInput";
import LoadingSpinner from "../../components/ui/LoadingSpinner";
export default function ConversationDetail() {
	const { conversationId } = useParams<{ conversationId: string }>();
	const { user, profile } = useProtectedAuth();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const scrollableContainerRef = useRef<HTMLDivElement>(null);

	// Check if coordinator - they get a back button to the chat list
	const isCoordinator = profile.role === "coordinator";

	const {
		data: conversation,
		isPaused,
		isError,
		refetch,
	} = useQuery<Conversation & { foster_name?: string }, Error>({
		queryKey: ["conversation", conversationId, profile.organization_id, user.id, profile.role],
		queryFn: () => fetchConversation(
			conversationId, profile.organization_id, isCoordinator ? undefined : user.id
		),
		enabled: !!conversationId || !isCoordinator,
		retry: false,
	});

	if (!conversationId && isCoordinator) return <Navigate replace to="/chats" />;

	if (isError || (isPaused && !conversation)) {
		return (
			<div className="p-6 text-center space-y-4">
				<p role="alert">
					{isPaused ? "Reconnect to open chat." : "Could not open this chat for your account."}
				</p>
				<button className="min-h-11 px-4 rounded bg-[#183D47] text-white"
					onClick={() => void refetch()} disabled={isPaused}>
					Retry
				</button>
				{conversationId && (
					<Link className="block py-3 underline" to={isCoordinator ? "/chats" : "/chat"} replace>
						{isCoordinator ? "Back to chats" : "Open my chat"}
					</Link>
				)}
			</div>
		);
	}

	if (!conversation) {
		// This should only happen if query is disabled or still initializing
		// Show loading state instead of "not found" to prevent flash
		return (
			<div className="min-h-screen flex items-center justify-center">
				<LoadingSpinner />
			</div>
		);
	}

	if (!conversationId) return <Navigate replace to={`/chat/${conversation.id}`} />;

	// Determine conversation header text based on user role
	const getHeaderText = () => {
		// For fosters, show nothing
		if (profile.role === "foster") {
			return "";
		}

		// For coordinators
		if (conversation.type === "coordinator_group") {
			return "Coordinator Chat";
		}

		// For coordinators viewing foster chat, show foster's name
		return conversation.foster_name || "Foster Chat";
	};

	const headerText = getHeaderText();

	// Handle message sent - refetch messages to show new message in list
	const handleMessageSent = () => {
		if (conversationId) {
			queryClient.invalidateQueries({
				queryKey: ["messages", conversationId],
			});
		}
	};

	// Show header only if there's content (back button for coordinators or header text)
	const showHeader = isCoordinator || headerText;

	return (
		<div className="h-[calc(100dvh-3rem)] sm:h-[calc(100dvh-4rem)] md:h-[calc(100dvh-5rem)] lg:p-4 lg:bg-gray-50 overflow-hidden">
			{/* Centered chat container with max width matching other pages on large screens */}
			<div className="h-full max-w-5xl mx-auto flex flex-col bg-white lg:rounded-lg lg:shadow-sm">
				{/* Header - only shown for coordinators or when there's header text */}
				{showHeader && (
					<div className="bg-[#FCFAF6] border-b border-[#CFDED9] px-4 py-1 sm:py-2 flex-shrink-0 lg:rounded-t-lg">
						<div className="flex items-center gap-3">
							{/* Back button for coordinators on mobile */}
							{isCoordinator && (
								<button
									onClick={() => navigate("/chats")}
									className="lg:hidden shrink-0 size-11 grid place-items-center -ml-1.5 rounded-md text-gray-600 hover:text-gray-900 hover:bg-gray-100"
									aria-label="Back to chats"
								>
									<ArrowLeftIcon className="h-5 w-5" />
								</button>
							)}
							{headerText && (
								<h1 className="min-w-0 truncate text-lg sm:text-xl font-semibold text-[#183D47]">
									{profile.role === "coordinator" &&
									conversation.type === "foster_chat" &&
									conversation.foster_profile_id ? (
										<Link
											to={`/fosters/${conversation.foster_profile_id}`}
											className="text-[#216960] hover:text-teal-700 hover:underline"
										>
											{headerText}
										</Link>
									) : (
										headerText
									)}
								</h1>
							)}
						</div>
					</div>
				)}

				{/* Message List */}
				<div
					ref={scrollableContainerRef}
					className="flex-1 overflow-y-auto min-h-0 bg-[#FCFAF6]"
				>
					<MessageList
						key={`${user.id}:${conversation.id}`}
						conversationId={conversation.id}
						scrollableContainerRef={scrollableContainerRef}
					/>
				</div>

				{/* Message Input */}
				{conversationId && (
					<div className="flex-shrink-0 lg:rounded-b-lg overflow-hidden">
						<MessageInput
							key={`${user.id}:${conversationId}`}
							conversationId={conversationId}
							onMessageSent={handleMessageSent}
						/>
					</div>
				)}
			</div>
		</div>
	);
}
