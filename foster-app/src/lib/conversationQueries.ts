import { supabase } from "./supabase";
import { extractFullName } from "./supabaseUtils";
import type { Conversation } from "../types";

// An old deep link can survive an account switch. Check the response as
// well as the filters before mounting a reader or composer for this user.
export async function fetchConversation(
	conversationId: string | undefined,
	organizationId: string,
	fosterId?: string
) {
	const unavailable = "This chat is unavailable for this account.";
	if (!conversationId && !fosterId) throw new Error(unavailable);
	let query = supabase
		.from("conversations")
		.select("*, profiles!conversations_foster_profile_id_fkey(full_name)")
		.eq("organization_id", organizationId);
	if (conversationId) query = query.eq("id", conversationId);
	if (fosterId) {
		query = query.eq("type", "foster_chat").eq("foster_profile_id", fosterId);
	}
	const { data, error } = await query.single();
	if (
		error || !data?.id || data.organization_id !== organizationId ||
		(conversationId && data.id !== conversationId) ||
		(data.type !== "foster_chat" && data.type !== "coordinator_group") ||
		(fosterId && (data.type !== "foster_chat" || data.foster_profile_id !== fosterId))
	) throw new Error(unavailable);

	return {
		...data,
		foster_name: extractFullName(data.profiles),
	} as Conversation & { foster_name?: string };
}
