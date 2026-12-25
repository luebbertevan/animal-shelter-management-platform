export type Availability = "open" | "ask" | "paused";
export interface Capacity {
	foster_id: string;
	organization_id: string;
	availability: Availability | null;
	spaces: number | null;
	care: string | null;
	pause_through: string | null;
	confirmed_at: string;
	revision: number;
	attempt: string;
}

const mountain = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit",
});
export function mountainDay(now = Date.now()) {
	const parts = mountain.formatToParts(now);
	return ["year", "month", "day"].map(key => parts.find(part => part.type === key)?.value).join("-");
}

export function indexCapacity(rows: Capacity[], org: string, ids: string[]) {
	const index = new Map<string, Capacity>();
	for (const row of rows) {
		const pause = row.pause_through;
		if (row.organization_id !== org || !ids.includes(row.foster_id) || index.has(row.foster_id) ||
			!row.attempt || !Number.isInteger(row.revision) || row.revision < 1 ||
			![null, "open", "ask", "paused"].includes(row.availability) ||
			(row.spaces !== null && (!Number.isInteger(row.spaces) || row.spaces < 0 || row.spaces > 999)) ||
			(row.care !== null && (typeof row.care !== "string" || row.care.length > 480)) ||
			!Number.isFinite(Date.parse(row.confirmed_at)) ||
			(pause !== null && (row.availability !== "paused" || !/^\d{4}-\d{2}-\d{2}$/.test(pause)
				|| !Number.isFinite(Date.parse(pause))))) {
			throw new Error("Unverified availability.");
		}
		index.set(row.foster_id, row);
	}
	return index;
}

// Pilot reminder interval, independent of all listing and placement rules.
const freshFor = 30 * 86400000;
export function capacitySummary(row?: Capacity, now = Date.now()) {
	if (!row || (!row.availability && row.spaces === null && !row.care)) {
		return { label: "Availability unknown", uncertain: true };
	}
	const age = now - Date.parse(row.confirmed_at);
	if (row.pause_through && mountainDay(now) > row.pause_through) {
		return { label: "Pause ended · check first", uncertain: true };
	}
	if (!Number.isFinite(age) || age < -60000 || age >= freshFor) {
		return { label: "Out of date · check first", uncertain: true };
	}
	if (row.availability === "paused") {
		return { label: row.pause_through ? "Paused through " + row.pause_through : "Paused", uncertain: false };
	}
	const label = row.availability === "open" && row.spaces !== 0 ? "Open to fostering" :
		row.availability === null ? "Availability unknown" : "Ask first";
	return { label: label + (row.spaces === null ? "" : " · " + row.spaces + " more"), uncertain: false };
}
