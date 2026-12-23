export const appointmentKinds = {
	surgery: "Surgery",
	supply_pickup: "Supply pickup",
	supply_dropoff: "Supply drop-off",
};

export type Appointment = {
	id: string;
	organization_id: string;
	revision: number;
	placement_review: boolean;
	kind: keyof typeof appointmentKinds;
	foster_id: string;
	animal_id: string | null;
	location: string;
	starts_at: string;
	status: "scheduled" | "confirmed" | "change_requested" | "cancelled";
};

// Compare instants, since PostgreSQL may return an offset instead of Z.
// A later revision is not proof that this particular change was saved.
export function matchesAppointment(row: Appointment | null, expected: Appointment) {
	return row?.id === expected.id && row.organization_id === expected.organization_id &&
		row.foster_id === expected.foster_id && row.animal_id === expected.animal_id &&
		row.kind === expected.kind && row.location === expected.location &&
		row.placement_review === expected.placement_review &&
		row.status === expected.status && row.revision === expected.revision &&
		Date.parse(row.starts_at) === Date.parse(expected.starts_at);
}

// Compare only the same household's actionable booking. Never copy an old
// location into the conflict notice or treat an equivalent offset as a move.
export function changedBookingDetails(previous: Appointment, latest: Appointment) {
	if (previous.id !== latest.id || previous.organization_id !== latest.organization_id ||
		previous.foster_id !== latest.foster_id || previous.kind !== latest.kind ||
		previous.animal_id !== latest.animal_id || latest.revision <= previous.revision ||
		latest.placement_review || latest.status !== "scheduled") return null;
	const time = Date.parse(previous.starts_at) !== Date.parse(latest.starts_at);
	const place = previous.location !== latest.location;
	if (time && place) return "Time and location changed.";
	if (time) return "Time changed.";
	return place ? "Location changed." : null;
}

// A placement change supersedes both a prior confirmation and a pending
// change request. Only a coordinator can act on the original booking.
export function appointmentAction(row: Appointment) {
	if (row.status === "cancelled") return null;
	if (row.placement_review) return "placement";
	if (row.status === "change_requested") return "change";
	if (row.status === "scheduled") return "confirm";
	return null;
}

export type AgendaView = "upcoming" | "attention" | "past";

// A handoff replaces any outstanding change request. A supply visit remains
// with the household and never depends on the placement of an animal.
export function agendaRows(
	appointments: Appointment[], now: number, view: AgendaView, isCoordinator: boolean
) {
	const rows = appointments.filter(row => {
		const starts = Date.parse(row.starts_at);
		if (view === "past") return starts <= now;
		if (starts <= now) return false;
		if (view === "upcoming") return true;
		const action = appointmentAction(row);
		return isCoordinator ? action === "placement" || action === "change" : action === "confirm";
	});
	// The agenda query orders by time then id. Never reverse the query cache.
	return view === "past" ? rows.reverse() : rows;
}
