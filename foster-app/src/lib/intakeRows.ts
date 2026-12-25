// A row ID belongs to one draft, even for unnamed littermates with identical fields.
export type IntakeRow = {
	id: string;
	organization_id: string;
	created_by: string;
	[field: string]: string | boolean | null;
};

export function missingIntakeRows(rows: IntakeRow[], saved: Record<string, unknown>[]) {
	const pending = new Map(rows.map(row => [row.id, row]));
	if (pending.size !== rows.length || rows.some(row =>
		!row.id || row.organization_id !== rows[0].organization_id || row.created_by !== rows[0].created_by
	)) {
		throw new Error("Check the intake list and account before continuing.");
	}
	for (const record of saved) {
		const row = typeof record.id === "string" && pending.get(record.id);
		if (!row || record.group_id != null || record.current_foster_id != null ||
			Object.keys(row).some(key => row[key] !== record[key])) {
			throw new Error("A saved animal differs from this draft or has been placed. Review the Animals list before continuing.");
		}
		pending.delete(row.id);
	}
	return [...pending.values()];
}

type CountRow = {
	name: string;
	sex: string;
	lifeStage: string;
	status: string;
	fosterVisibility: string;
};

// Never turn a paste such as "2.5" into 25, or truncate filled rows
// when a coordinator is correcting the count on a small screen.
export function reviewIntakeCount(input: string, rows: CountRow[], limit: number) {
	const value = input.trim();
	const count = Number(value);
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(count) || count > limit) {
		return { error: `Enter a whole number from 0 to ${limit}.` } as const;
	}
	if (rows.slice(count).some(row => row.name.trim() || row.sex || row.lifeStage ||
		row.status !== "in_shelter" || row.fosterVisibility !== "available_now")) {
		return { error: "This would discard animal details. Remove those animals individually or keep the current count." } as const;
	}
	return { count } as const;
}

// An explicit unknown stays unknown even if the rest of the litter changes.
export function intakeStage(individual: string, shared = "") {
	return individual === "unknown" ? null : individual || shared || null;
}
