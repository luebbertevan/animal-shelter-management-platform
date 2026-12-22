import { supabase } from "./supabase";
import { parseAppointmentTime } from "./appointmentTime";
import { appointmentKinds, matchesAppointment, type Appointment } from "./appointmentReceipt";
export { appointmentKinds, type Appointment } from "./appointmentReceipt";

export async function loadAgenda(org: string, fosterId?: string) {
	let query = supabase
		.from("appointments")
		.select("*")
		.eq("organization_id", org)
		.order("starts_at").order("id");
	if (fosterId) query = query.eq("foster_id", fosterId);
	const { data, error } = await query;
	if (error || !Array.isArray(data) || data.some(row =>
		!row || !row.id || !row.foster_id || !Number.isSafeInteger(row.revision) || row.revision < 1 ||
		!Object.hasOwn(appointmentKinds, row.kind) ||
		!["scheduled", "confirmed", "change_requested", "cancelled"].includes(row.status) ||
		(row.kind === "surgery") !== !!row.animal_id ||
		typeof row.location !== "string" || typeof row.starts_at !== "string" ||
		typeof row.placement_review !== "boolean" || !Number.isFinite(Date.parse(row.starts_at)) ||
		row.organization_id !== org || (fosterId && row.foster_id !== fosterId)
	)) throw new Error("Unable to load appointments.");
	return data as Appointment[];
}

export async function loadParticipants(org: string, fosterId?: string) {
	let animalQuery = supabase
		.from("animals")
		.select("id,name,current_foster_id")
		.eq("organization_id", org)
		.order("name");
	if (fosterId) animalQuery = animalQuery.eq("current_foster_id", fosterId);
	const [animals, fosters] = await Promise.all([
		animalQuery,
		fosterId
			? { data: [], error: null }
			: supabase
					.from("profiles")
					.select("id,full_name")
					.eq("organization_id", org)
					.eq("role", "foster")
					.order("full_name"),
	]);
	if (animals.error) throw animals.error;
	if (fosters.error) throw fosters.error;
	return { animals: animals.data ?? [], fosters: fosters.data ?? [] };
}

async function verify(
	expected: Appointment,
	{ data, error }: { data: Appointment | null; error: { code: string } | null }
) {
	if (!error && matchesAppointment(data, expected)) return;
	if (error?.code === "PGRST202") throw new Error("The appointment update is unavailable on this database.");
	// A connection failure can follow a commit. Read only this booking, never
	// repeat the mutation or assume that a similar time and location match.
	const { data: saved, error: readError } = await supabase.from("appointments")
		.select("*").eq("id", expected.id).eq("organization_id", expected.organization_id)
		.eq("foster_id", expected.foster_id).maybeSingle();
	if (!readError && matchesAppointment(saved, expected)) return;
	if (!readError && saved && saved.revision >= expected.revision) {
		throw new Error("This appointment changed. Review the latest schedule before continuing.");
	}
	throw new Error("Could not verify the update. Check the schedule and placement before retrying.");
}

export async function saveAppointment(
	form: FormData, org: string, coordinator: string, id: string, existing?: Appointment
) {
	const time = parseAppointmentTime(String(form.get("time")));
	if (!time.startsAt) throw new Error(time.error);
	if (Date.parse(time.startsAt) <= Date.now())
		throw new Error("Choose a future time.");
	const location = String(form.get("location") ?? "").trim();
	if (!location) throw new Error("Enter a location.");
	const target: Appointment = {
		id, organization_id: org,
		revision: (existing?.revision ?? 0) + 1, placement_review: false,
		foster_id: existing?.foster_id ?? String(form.get("foster")),
		kind: existing?.kind ?? form.get("kind") as Appointment["kind"],
		animal_id: existing ? existing.animal_id : String(form.get("animal") ?? "") || null,
		location, starts_at: time.startsAt, status: "scheduled",
	};
	const fields = {
		p_id: id, p_foster_id: target.foster_id, p_kind: target.kind,
		p_animal_id: target.animal_id, p_location: location, p_starts_at: target.starts_at,
	};
	const result = existing
		? await supabase.rpc("schedule_appointment", { ...fields, p_revision: existing.revision })
		: await supabase.rpc("book_appointment", { ...fields, p_organization_id: org, p_coordinator_id: coordinator });
	await verify(target, result);
}

export async function respond(
	appointment: Appointment,
	status: Exclude<Appointment["status"], "scheduled">
) {
	const result = await supabase.rpc("respond_to_appointment", {
		p_id: appointment.id,
		p_revision: appointment.revision,
		p_status: status,
	});
	await verify({ ...appointment, revision: appointment.revision + 1, status }, result);
}
