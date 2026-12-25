import { supabase } from "./supabase";
import { transformTagsToLinks, validateTagIds } from "./messageLinkUtils";
import type { MessageTag } from "../types";

type Message = {
	id: string;
	conversation_id: string;
	sender_id: string;
	content: string;
	photo_urls: string[] | null;
};

async function readMessage(row: Message) {
	const { data, error } = await supabase.from("messages")
		.select("id,conversation_id,sender_id,content,photo_urls")
		.eq("id", row.id)
		.eq("conversation_id", row.conversation_id)
		.eq("sender_id", row.sender_id)
		.single();
	return !error && data?.id === row.id && data.conversation_id === row.conversation_id &&
		data.sender_id === row.sender_id && data.content === row.content &&
		JSON.stringify(data.photo_urls) === JSON.stringify(row.photo_urls);
}

export async function insertMessage(row: Message) {
	const { error } = await supabase.from("messages").insert(row);
	if (!error || (error.code === "23505" && await readMessage(row))) return;
	throw error;
}

// Keep the same link primary keys through lost replies and retries. The bulk
// insert is one transaction, so a duplicate rolls back the entire batch.
export function prepareTags(message: Message, tags: MessageTag[]) {
	const links = transformTagsToLinks(message.id, tags).map(link => ({
		...link, id: crypto.randomUUID(),
	}));
	return { message, tags, links };
}
export type TagBatch = ReturnType<typeof prepareTags>;

export async function deliverTags(batch: TagBatch, retryOrg?: string) {
	const { message, tags, links } = batch;
	try {
		if (retryOrg !== undefined) {
			if (!await readMessage(message)) return false;
			const validation = await validateTagIds(tags, retryOrg);
			if (!validation.valid) return false;
		}
		const { error } = await supabase.from("message_links").insert(links);
		if (!error) return true;

		// Never accept a conflict, partial result or different target as proof.
		const { data, error: readError } = await supabase.from("message_links")
			.select("id,message_id,animal_id,group_id,foster_profile_id")
			.eq("message_id", message.id)
			.in("id", links.map(link => link.id));
		return !readError && data?.length === links.length && links.every(link =>
			data.some(saved => saved.id === link.id && saved.message_id === message.id &&
				saved.animal_id === link.animal_id && saved.group_id === link.group_id &&
				saved.foster_profile_id === link.foster_profile_id));
	} catch {
		return false;
	}
}
