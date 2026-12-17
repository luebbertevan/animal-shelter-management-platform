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
