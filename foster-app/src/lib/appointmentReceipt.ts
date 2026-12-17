export const appointmentKinds = {
	surgery: "Surgery",
	supply_pickup: "Supply pickup",
	supply_dropoff: "Supply drop-off",
};

export type Appointment = {
	id: string;
	organization_id: string;
	revision: number;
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
		row.status === expected.status && row.revision === expected.revision &&
		Date.parse(row.starts_at) === Date.parse(expected.starts_at);
}
