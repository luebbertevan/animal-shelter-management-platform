import { supabase } from "./supabase";
import { getErrorMessage } from "./errorUtils";
import { transformTagsToLinks } from "./messageLinkUtils";
import type { MessageTag, AnimalStatus, FosterVisibility } from "../types";
import { TAG_TYPES } from "../types";

/**
 * Gets the coordinator group conversation ID for an organization
 */
async function getCoordinatorGroupConversationId(
	organizationId: string
): Promise<string | null> {
	const { data, error } = await supabase
		.from("conversations")
		.select("id")
		.eq("type", "coordinator_group")
		.eq("organization_id", organizationId)
		.maybeSingle();

	if (error) {
		// Log error but don't fail assignment - return null gracefully
		console.error("Error fetching coordinator group conversation:", error);
		return null;
	}

	return data?.id || null;
}

/**
 * Gets the foster's conversation ID for sending messages
 */
async function getFosterConversationId(
	fosterId: string,
	organizationId: string
): Promise<string | null> {
	const { data, error } = await supabase
		.from("conversations")
		.select("id")
		.eq("type", "foster_chat")
		.eq("foster_profile_id", fosterId)
		.eq("organization_id", organizationId)
		.maybeSingle();

	if (error) {
		// Log error but don't fail assignment - return null gracefully
		console.error("Error fetching foster conversation:", error);
		return null;
	}

	return data?.id || null;
}

/**
 * Sends a message to a foster's conversation with optional animal/group tag
 * If the foster is a coordinator, routes to the coordinator_group conversation instead
 */
async function sendAssignmentMessage(
	fosterId: string,
	organizationId: string,
	message: string,
	tag?: MessageTag | MessageTag[]
): Promise<void> {
	// Check if the foster is a coordinator
	const { data: fosterProfile, error: profileError } = await supabase
		.from("profiles")
		.select("role")
		.eq("id", fosterId)
		.eq("organization_id", organizationId)
		.single();

	if (profileError) {
		// Log error but don't fail assignment - try to get conversation anyway
		console.error("Error fetching foster profile:", profileError);
	}

	// If foster is a coordinator, use coordinator_group conversation
	// Otherwise, use foster_chat conversation
	let conversationId: string | null = null;
	if (fosterProfile?.role === "coordinator") {
		conversationId = await getCoordinatorGroupConversationId(
			organizationId
		);
	} else {
		conversationId = await getFosterConversationId(
			fosterId,
			organizationId
		);
	}

	if (!conversationId) {
		// No conversation found - skip sending message
		console.warn(
			`No conversation found for foster ${fosterId} (role: ${fosterProfile?.role || "unknown"}), skipping message`
		);
		return;
	}

	// Get current user ID for sender
	const {
		data: { user },
	} = await supabase.auth.getUser();

	if (!user) {
		throw new Error("User not authenticated");
	}

	// Insert message
	const { data: messageData, error: messageError } = await supabase
		.from("messages")
		.insert({
			conversation_id: conversationId,
			sender_id: user.id,
			content: message.trim() || "",
		})
		.select("id")
		.single();

	if (messageError) {
		// Log error but don't fail assignment
		console.error("Error sending assignment message:", messageError);
		return;
	}

	// Insert message link (tag) if provided
	if (messageData?.id && tag) {
		const tagsArray = Array.isArray(tag) ? tag : [tag];
		const links = transformTagsToLinks(messageData.id, tagsArray);
		const { error: linkError } = await supabase
			.from("message_links")
			.insert(links);

		if (linkError) {
			// Log error but don't fail assignment
			console.error("Error adding message tag:", linkError);
		}
	}
}

/**
 * Sync assignment when animals are removed from an assigned group.
 * Clears current_foster_id, status, and foster_visibility only for animals
 * that were assigned to the group's foster. Used by Edit Group when membership is updated.
 */
export async function syncUnassignAnimalsRemovedFromGroup(
	animalIds: string[],
	groupFosterId: string,
	organizationId: string
): Promise<void> {
	if (animalIds.length === 0) return;

	const { error } = await supabase
		.from("animals")
		.update({
			current_foster_id: null,
			status: "in_shelter",
			foster_visibility: "available_now",
		})
		.in("id", animalIds)
		.eq("organization_id", organizationId)
		.eq("current_foster_id", groupFosterId);

	if (error) {
		throw new Error(
			getErrorMessage(
				error,
				"Failed to clear assignment for removed animals. Please try again."
			)
		);
	}
}

/**
 * Unassigns multiple animals (e.g. removed from a group) with one message and optional tags.
 * Updates DB for all animals, then sends a single notification to the foster.
 */
export async function unassignAnimalsWithOneMessage(
	animalIds: string[],
	fosterId: string,
	organizationId: string,
	newStatus: AnimalStatus = "in_shelter",
	newVisibility: FosterVisibility = "available_now",
	message?: string,
	includeTag: boolean = true,
	notifyFoster: boolean = true
): Promise<void> {
	if (animalIds.length === 0) return;

	const { error } = await supabase
		.from("animals")
		.update({
			current_foster_id: null,
			status: newStatus,
			foster_visibility: newVisibility,
		})
		.in("id", animalIds)
		.eq("organization_id", organizationId)
		.eq("current_foster_id", fosterId);

	if (error) {
		throw new Error(
			getErrorMessage(
				error,
				"Failed to clear assignment for animals. Please try again."
			)
		);
	}

	if (!notifyFoster) return;

	// Fetch foster name and animal names for message and tags
	const { data: foster, error: fosterError } = await supabase
		.from("profiles")
		.select("full_name, email")
		.eq("id", fosterId)
		.eq("organization_id", organizationId)
		.single();

	if (fosterError || !foster) {
		throw new Error(
			getErrorMessage(
				fosterError,
				"Failed to fetch foster. Please try again."
			)
		);
	}

	const fosterName = foster.full_name || foster.email || "Foster";

	// Fetch animals for names and tags
	let tags: MessageTag[] | undefined;
	let animalNames: string[] = [];
	if (animalIds.length > 0) {
		const { data: animals } = await supabase
			.from("animals")
			.select("id, name")
			.in("id", animalIds)
			.eq("organization_id", organizationId);
		if (animals?.length) {
			animalNames = animals.map((a) => a.name || "Unnamed Animal");
			if (includeTag) {
				tags = animals.map(
					(a) =>
						({
							type: TAG_TYPES.ANIMAL,
							id: a.id,
							name: a.name || "Unnamed Animal",
						}) as MessageTag
				);
			}
		}
	}

	const count = animalIds.length;
	const formatNamesList = (names: string[]): string => {
		if (names.length === 0) return "";
		if (names.length === 1) return names[0];
		if (names.length === 2) return `${names[0]} and ${names[1]}`;
		const allButLast = names.slice(0, -1).join(", ");
		const last = names[names.length - 1];
		return `${allButLast}, and ${last}`;
	};

	const namesList = formatNamesList(animalNames);
	let defaultMessage: string;
	if (count === 1 && namesList) {
		defaultMessage = `Hi ${fosterName}, ${namesList} is no longer assigned to you.`;
	} else if (count > 1 && namesList) {
		defaultMessage = `Hi ${fosterName}, ${count} animals, ${namesList}, are no longer assigned to you.`;
	} else {
		const subject = count === 1 ? "1 animal" : `${count} animals`;
		const verb = count === 1 ? "is" : "are";
		defaultMessage = `Hi ${fosterName}, ${subject} ${verb} no longer assigned to you.`;
	}

	const finalMessage = message?.trim() || defaultMessage;

	await sendAssignmentMessage(fosterId, organizationId, finalMessage, tags);
}
