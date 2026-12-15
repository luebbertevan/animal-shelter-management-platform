import { supabase } from "./supabase";
import { parseAppointmentTime } from "./appointmentTime";

export const appointmentKinds = {
	surgery: "Surgery",
	supply_pickup: "Supply pickup",
	supply_dropoff: "Supply drop-off",
};

export type Appointment = {
	id: string;
	revision: number;
	kind: keyof typeof appointmentKinds;
	foster_id: string;
	animal_id: string | null;
	location: string;
	starts_at: string;
	status: "scheduled" | "confirmed" | "change_requested" | "cancelled";
};

export async function loadAgenda(org: string, fosterId?: string) {
	let query = supabase
		.from("appointments")
		.select("*")
		.eq("organization_id", org)
		.order("starts_at");
	if (fosterId) query = query.eq("foster_id", fosterId);
	const { data, error } = await query;
	if (error) throw error;
	return data as Appointment[];
}

export async function loadParticipants(org: string, fosterId?: string) {
	let animalQuery = supabase
		.from("animals")
		.select("id,name,current_foster_id")
		.eq("organization_id", org)
		.not("current_foster_id", "is", null)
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

export async function saveAppointment(form: FormData, existing?: Appointment) {
	const time = parseAppointmentTime(String(form.get("time")));
	if (!time.startsAt) throw new Error(time.error);
	if (Date.parse(time.startsAt) <= Date.now())
		throw new Error("Choose a future time.");
	const location = String(form.get("location") ?? "").trim();
	if (!location) throw new Error("Enter a location.");
	const { error } = await supabase.rpc("schedule_appointment", {
		p_foster_id: existing?.foster_id ?? form.get("foster"),
		p_kind: existing?.kind ?? form.get("kind"),
		p_animal_id: existing ? existing.animal_id : form.get("animal") || null,
		p_location: location,
		p_starts_at: time.startsAt,
		p_id: existing?.id ?? null,
		p_revision: existing?.revision ?? null,
	});
	if (error)
		throw new Error(
			"Could not save. Check the current schedule and placement before retrying."
		);
}

export async function respond(
	appointment: Appointment,
	status: Exclude<Appointment["status"], "scheduled">
) {
	const { error } = await supabase.rpc("respond_to_appointment", {
		p_id: appointment.id,
		p_revision: appointment.revision,
		p_status: status,
	});
	if (error)
		throw new Error(
			"Could not update this appointment. Check the latest schedule and try again."
		);
}
