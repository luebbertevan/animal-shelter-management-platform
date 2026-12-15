// CKC appointments use the rescue's clock, including when entered out of state.
const rescueClock = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Denver",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

export function appointmentInputValue(instant: Date): string {
	const parts = Object.fromEntries(
		rescueClock.formatToParts(instant).map(({ type, value }) => [type, value])
	);
	return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function parseAppointmentTime(value: string) {
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
		return { error: "Enter a date and time." } as const;
	}
	// Use UTC as a neutral reference for the input's calendar fields.
	const reference = Date.parse(value + "Z");
	if (!Number.isFinite(reference) || new Date(reference).toISOString().slice(0, 16) !== value) {
		return { error: "Enter a valid date and time." } as const;
	}

	// Try the offsets on both sides of a possible daylight saving change.
	const candidates = new Set<number>();
	for (const sample of [reference - 86400000, reference + 86400000]) {
		const local = appointmentInputValue(new Date(sample));
		const offset = Date.parse(local + "Z") - sample;
		const instant = reference - offset;
		if (appointmentInputValue(new Date(instant)) === value) candidates.add(instant);
	}
	if (candidates.size === 0) {
		return { error: "The clocks skip this time in Colorado. Choose another time." } as const;
	}
	if (candidates.size > 1) {
		return { error: "This time occurs twice in Colorado. Choose another time." } as const;
	}
	return { startsAt: new Date([...candidates][0]).toISOString() } as const;
}
