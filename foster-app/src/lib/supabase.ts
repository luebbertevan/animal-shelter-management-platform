import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || "";
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || "";

if (!supabaseUrl || !supabaseAnonKey) {
	throw new Error(
		"Missing Supabase environment variables. Please check your .env.local file."
	);
}

// A reused confirmation link must not clear an existing session in other tabs.
// Ignore the complete error callback, including any untrusted description.
export const expiredLink = typeof window !== "undefined" && window.location.pathname === "/" &&
	[window.location.hash, window.location.search].some(value =>
		new URLSearchParams(value.slice(1)).get("error_code") === "otp_expired"
	);

// Keep the SDK default key so existing sessions survive the update.
export const authStorageKey = `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
	auth: { storageKey: authStorageKey, detectSessionInUrl: !expiredLink },
	// Never reuse private data from the browser cache after an account switch.
	global: {
		fetch: (input, init) => {
			const url = input instanceof Request ? input.url : String(input);
			const method = init?.method ?? (input instanceof Request ? input.method : "GET");
			const privateRead = url.includes("/storage/v1/object/photos/") || url.includes("/rest/v1/");
			return fetch(input, privateRead && (method === "GET" || method === "HEAD")
				? { ...init, cache: "no-store" } : init);
		},
	},
});
