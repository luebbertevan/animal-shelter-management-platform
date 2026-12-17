import { useRef, useState, type FormEvent } from "react";
import { supabase } from "../../lib/supabase";
import { fosterPhone } from "../../lib/fosterPhone";
import Button from "../ui/Button";

type Contact = { previous: string | null; draft: string };

export default function FosterContact({ id, org }: { id: string; org: string }) {
	const toggle = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	const [contact, setContact] = useState<Contact | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");
	const [stale, setStale] = useState(false);

	function close(message = "") {
		setOpen(false);
		setContact(null);
		setError("");
		setStatus(message);
		setStale(false);
		toggle.current?.focus();
	}

	// Fetch on demand. A background profile refresh must not replace a draft.
	async function read() {
		setOpen(true);
		setBusy(true);
		setError("");
		setStatus("");
		try {
			const { data, error } = await supabase.from("profiles")
				.select("phone_number").eq("id", id).eq("organization_id", org)
				.eq("role", "foster").single();
			if (error || !data || (data.phone_number !== null && typeof data.phone_number !== "string")) {
				throw new Error();
			}
			setContact({ previous: data.phone_number, draft: data.phone_number ?? "" });
			setStale(false);
		} catch {
			setError("Could not load your number. Check your connection and try again.");
		} finally {
			setBusy(false);
		}
	}

	async function save(event: FormEvent) {
		event.preventDefault();
		if (!contact || busy || stale) return;
		setError("");
		let phone;
		try {
			phone = fosterPhone(contact.draft);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Check your phone number.");
			return;
		}
		if (phone === contact.previous) return close("No changes to save.");
		if (!navigator.onLine) return setError("You’re offline. Reconnect and save again.");
		setBusy(true);
		try {
			const { data, error } = await supabase.rpc("save_foster_phone", {
				p_id: id, p_org: org, p_previous: contact.previous, p_phone: phone,
			});
			if (error?.code === "PT409") {
				setStale(true);
				setError("Your number changed elsewhere. Reloading replaces this draft with the latest number.");
				return;
			}
			if (error || data !== id) throw new Error();
			close(phone ? "Phone number saved." : "Phone number removed.");
		} catch {
			setError("Could not confirm the save. Check your connection and retry.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<section className="mx-auto mt-6 max-w-md rounded-xl border border-gray-200 bg-white px-4">
			<button type="button" ref={toggle} aria-expanded={open} aria-controls="phone-editor"
				className="flex min-h-12 w-full items-center justify-between gap-2 text-left font-semibold text-gray-900"
				aria-disabled={busy} onClick={() => {
					if (!busy) {
						if (open) close();
						else void read();
					}
				}}>
				My phone number
				<span aria-hidden="true" className="text-sm text-pink-700">{open ? "Close" : "Edit"}</span>
			</button>
			<div id="phone-editor" hidden={!open} className="pb-4">
				<p id="phone-help" className="mb-3 text-sm text-gray-600">
					Only you and your organization’s coordinators can see this number.
					Leave it blank and save to remove it.
				</p>
				{error && <p role="alert" className="mb-3 text-sm text-red-800">{error}</p>}
				{!contact && (busy ? <p role="status">Loading…</p> :
					<Button type="button" variant="outline" className="min-h-11" onClick={read}>Try again</Button>)}
				{contact && (
					<form onSubmit={save} className="space-y-3">
						<label className="block text-sm font-medium" htmlFor="foster-phone">Phone number (optional)</label>
						<input id="foster-phone" type="tel" autoComplete="tel" aria-describedby="phone-help"
							className="min-h-11 w-full rounded-lg border border-gray-400 px-3 text-base"
							value={contact.draft} readOnly={busy || stale}
							onChange={event => {
								setContact({ ...contact, draft: event.target.value });
								setError("");
							}} />
						<div className="flex flex-col gap-2 min-[400px]:flex-row">
							{stale ? (
								<Button type="button" className="min-h-11" disabled={busy} onClick={read}>Reload number</Button>
							) : (
								<Button type="submit" className="min-h-11" disabled={busy}>
									{busy ? "Saving…" : "Save number"}
								</Button>
							)}
							<Button type="button" className="min-h-11" variant="outline" disabled={busy} onClick={() => close()}>
								Cancel
							</Button>
						</div>
					</form>
				)}
			</div>
			<p role="status" className="text-sm text-green-800 empty:hidden pb-3">{status}</p>
		</section>
	);
}
