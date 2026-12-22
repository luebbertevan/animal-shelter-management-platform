import ChatPhotos from "./ChatPhotos";
import AnimalCard from "../animals/AnimalCard";
import GroupCard from "../animals/GroupCard";
import type { LifeStage, MessageTagWithEntity, PhotoMetadata } from "../../types";
import { TAG_TYPES } from "../../types";

interface MessageBubbleProps {
	message: {
		id: string;
		content: string;
		created_at: string;
		sender_name: string;
		photo_urls?: string[] | null;
		tags?: Array<MessageTagWithEntity>;
	};
	isOwnMessage: boolean;
	/** Whether this is the first message in a group from the same sender */
	isFirstInGroup?: boolean;
	/** Whether this is the last message in a group from the same sender */
	isLastInGroup?: boolean;
	/**
	 * Optional map of animal data used by GroupCard to fall back to individual animal photos
	 * when a group has no group photos.
	 */
	animalDataMap?: Map<
		string,
		{ photos?: PhotoMetadata[]; life_stage?: LifeStage }
	>;
	/** Organization ID (used to normalize legacy animal photo values in tag cards). */
	organizationId: string;
	conversationId: string;
}

/**
 * Format timestamp in a clean, readable way
 * - Today: "2:34 PM"
 * - This week: "Mon 2:34 PM"
 * - Older: "Jan 5, 2:34 PM"
 */
function formatTimestamp(dateString: string): string {
	const date = new Date(dateString);
	const now = new Date();
	const diffDays = Math.floor(
		(now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24)
	);

	const timeStr = date.toLocaleTimeString(undefined, {
		hour: "numeric",
		minute: "2-digit",
	});

	if (diffDays === 0) {
		// Today - just show time
		return timeStr;
	} else if (diffDays < 7) {
		// This week - show day name
		const dayName = date.toLocaleDateString(undefined, { weekday: "short" });
		return `${dayName} ${timeStr}`;
	} else {
		// Older - show month and day
		const dateStr = date.toLocaleDateString(undefined, {
			month: "short",
			day: "numeric",
		});
		return `${dateStr}, ${timeStr}`;
	}
}

export default function MessageBubble({
	message,
	isOwnMessage,
	isFirstInGroup = true,
	isLastInGroup = true,
	animalDataMap,
	organizationId,
	conversationId,
}: MessageBubbleProps) {
	const timestamp = formatTimestamp(message.created_at);

	const photoUrls = Array.isArray(message.photo_urls) ? message.photo_urls : [];
	const hasPhotos = photoUrls.length > 0;
	const hasContent = message.content.trim().length > 0;
	const tags = message.tags || [];
	const hasTags = tags.length > 0;

	return (
		<div
			data-chat-row={hasContent ? undefined : message.id}
			className={`flex flex-col ${
				isOwnMessage ? "items-end" : "items-start"
			} ${isFirstInGroup ? "mt-3" : "mt-2"} w-full`}
		>
			{/* Sender name - only shown on first message in group, not for own messages */}
			{isFirstInGroup && !isOwnMessage && (
				<div className="text-xs font-medium mb-1 text-gray-600 ml-1 [overflow-wrap:anywhere]">
					{message.sender_name}
				</div>
			)}

			{/* Message bubble */}
			{(hasContent || (!hasPhotos && !hasTags)) && (
				<div
					className={`rounded-2xl ${
						isOwnMessage
							? "bg-[#DCEEE8] text-[#12343D] rounded-br-sm"
							: "bg-white border border-[#CFDED9] text-[#183D47] rounded-bl-sm"
					} ${hasContent ? "px-3.5 py-2" : "px-3 py-1.5"} max-w-[85%] sm:max-w-[75%]`}
				>
					{/* Text content */}
					{hasContent && (
						<div data-chat-row={message.id} className="whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed">
							{message.content}
						</div>
					)}
				</div>
			)}

			{hasPhotos && <ChatPhotos key={JSON.stringify([organizationId, conversationId, photoUrls])}
				photos={photoUrls} organizationId={organizationId} conversationId={conversationId} />}

			{/* Tags - outside message bubble to avoid width constraints */}
			{hasTags && (
				<div
					className={`w-full mt-2 ${
						isOwnMessage ? "flex justify-end" : "flex justify-start"
					}`}
				>
					<div
						className={`flex flex-wrap gap-2 ${
							isOwnMessage
								? "max-w-[85%] sm:max-w-[75%] justify-end"
								: "max-w-[85%] sm:max-w-[75%] justify-start"
						}`}
					>
						{tags.map((tag, index) => {
							if (tag.type === TAG_TYPES.ANIMAL && tag.animal) {
								return (
									<div
										key={`${tag.type}-${tag.id}-${index}`}
										className="w-[140px] sm:w-[160px]"
									>
										<AnimalCard
											animal={tag.animal}
											hideGroupIndicator={true}
											organizationId={organizationId}
										/>
									</div>
								);
							} else if (
								tag.type === TAG_TYPES.GROUP &&
								tag.group
							) {
								return (
									<div
										key={`${tag.type}-${tag.id}-${index}`}
										className="w-[140px] sm:w-[160px]"
									>
										<GroupCard
											group={tag.group}
											animalData={animalDataMap}
											organizationId={organizationId}
										/>
									</div>
								);
							} else {
								// Fallback for fosters or if data is missing
								let linkTo = "";
								if (tag.type === TAG_TYPES.ANIMAL) {
									linkTo = `/animals/${tag.id}`;
								} else if (tag.type === TAG_TYPES.GROUP) {
									linkTo = `/groups/${tag.id}`;
								} else if (tag.type === TAG_TYPES.FOSTER) {
									linkTo = `/fosters/${tag.id}`;
								}

								return (
									<a
										key={`${tag.type}-${tag.id}-${index}`}
										href={linkTo}
										className="inline-flex max-w-full [overflow-wrap:anywhere] items-center gap-1 px-3 py-1.5 bg-[#DCEEE8] text-teal-800 rounded-xl text-sm hover:bg-teal-200 transition-colors border border-teal-200"
									>
										<span className="font-medium">
											{tag.name}
										</span>
									</a>
								);
							}
						})}
					</div>
				</div>
			)}

			{/* Timestamp - only shown on last message in group */}
			{isLastInGroup && (
				<div
					className={`text-xs mt-1 ${
						isOwnMessage
							? "text-[#49686D] mr-1"
							: "text-[#49686D] ml-1"
					}`}
				>
					{timestamp}
				</div>
			)}
		</div>
	);
}
