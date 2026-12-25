// Match the pilot RPC. Keep display punctuation and support international prefixes.
// A blank field is an explicit request to remove a previously saved number.
export function fosterPhone(value: string): string | null {
	const phone = value.trim();
	if (!phone) return null;
	const digits = phone.replace(/[^0-9]/g, "").length;
	if (phone.length > 32 || digits < 7 || digits > 15 ||
		!/^\+?(?:[0-9]+[ .-]?)?(?:\([0-9]+\)[ .-]?)?[0-9]+(?:[ .-][0-9]+)*$/.test(phone)) {
		throw new Error("Use 7 to 15 digits. You can include spaces, parentheses, dots, dashes and a leading +.");
	}
	return phone;
}

// The same directory can include coordinator cards. Check identity and scope
// before rendering contact information from a list, deep link or editor.
export function matchesContact(
	row: { id?: string; organization_id?: string; role?: string; phone_number?: unknown } | null,
	org: string, id?: string
) {
	return !!row?.id && !!org && row.organization_id === org &&
		(id === undefined || row.id === id) &&
		(row.role === "foster" || row.role === "coordinator") &&
		(row.phone_number == null || typeof row.phone_number === "string");
}

// Keep legacy display text separate from the dialer. Never pass extensions,
// pauses, service codes or extra URI parameters through to the device.
export function dialNumber(value: string) {
	try {
		return fosterPhone(value)?.replace(/[^+0-9]/g, "") ?? null;
	} catch {
		return null;
	}
}
