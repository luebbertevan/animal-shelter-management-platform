import { useRef, useState, type FormEvent } from "react";
import { supabase } from "../../lib/supabase";
import { fosterPhone, matchesContact } from "../../lib/fosterPhone";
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
	const [checking, setChecking] = useState(false);

	function close(message = "") {
		setOpen(false);
		setChecking(false);
		setContact(null);
		setError("");
		setStatus(message);
		setStale(false);
		toggle.current?.focus();
	}

	async function loadNumber(): Promise<string | null> {
		const { data, error } = await supabase.from("profiles")
			.select("id,organization_id,role,phone_number").eq("id", id).eq("organization_id", org)
			.eq("role", "foster").single();
		if (error || !matchesContact(data, org, id) || data.role !== "foster" || data.phone_number === undefined) {
			throw new Error("Could not verify the contact.");
		}
		return data.phone_number;
	}

	function markStale() {
		setChecking(false);
		setStale(true);
		setError("Your number changed elsewhere. Reloading replaces this draft with the latest number.");
	}

	// Fetch on demand. A background profile refresh must not replace a draft.
	async function read() {
		setOpen(true);
		setBusy(true);
		setError("");
		setStatus("");
		try {
			const previous = await loadNumber();
			setContact({ previous, draft: previous ?? "" });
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
		if (!navigator.onLine) {
			return setError(checking ? "Reconnect to check the save." : "You’re offline. Reconnect and save again.");
		}
		setBusy(true);
		try {
			if (!checking) {
				const { data, error } = await supabase.rpc("save_foster_phone", {
					p_id: id, p_org: org, p_previous: contact.previous, p_phone: phone,
				});
				if (error?.code === "PT409") return markStale();
				if (!error && data === id) return close(phone ? "Phone number saved." : "Phone number removed.");
			}

			// A lost reply can follow a commit. If verification is also offline,
			// lock the draft and let the next attempt repeat only the read.
			const saved = await loadNumber();
			if (saved === phone) return close(phone ? "Phone number saved." : "Phone number removed.");
			if (saved !== contact.previous) return markStale();
			setChecking(false);
			setError("Could not confirm the save. The previous number is unchanged. Review your draft and retry.");
		} catch {
			setChecking(true);
			setError("Could not verify your number. Check the save when connected. This will not resend your changes.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<section className="mx-auto mt-4 max-w-md rounded-xl border border-[#C7D8D6] bg-white px-3 text-[#183D47] sm:px-4">
			<button type="button" ref={toggle} aria-expanded={open} aria-controls="phone-editor"
				className="flex min-h-12 w-full items-center justify-between gap-2 text-left font-semibold text-[#183D47]"
				aria-disabled={busy} onClick={() => {
					if (!busy) {
						if (open) close();
						else void read();
					}
				}}>
				My phone number
				<span aria-hidden="true" className="text-sm text-[#175A56] underline underline-offset-4">{open ? "Close" : "Edit"}</span>
			</button>
			<div id="phone-editor" hidden={!open} className="pb-4">
				<p id="phone-help" className="mb-3 rounded-r-lg border-l-4 border-[#EAA977] bg-[#FCFAF6] px-2.5 py-2 text-sm">
					Visible to you and your rescue’s coordinators. Clear the field and save to remove your number.
				</p>
				{error && <p role="alert" className="mb-3 text-sm text-red-800">{error}</p>}
				{!contact && (busy ? <p role="status">Loading…</p> :
					<Button type="button" variant="outline" className="min-h-11" onClick={read}>Try again</Button>)}
				{contact && (
					<form onSubmit={save} className="space-y-2">
						<label className="block text-sm font-medium" htmlFor="foster-phone">Phone number (optional)</label>
						<input id="foster-phone" type="tel" autoComplete="tel" aria-describedby="phone-help"
							className="min-h-11 w-full rounded-lg border border-[#92B2AE] px-3 text-base focus:outline-2 focus:outline-[#216960]"
							value={contact.draft} readOnly={busy || stale || checking}
							onChange={event => {
								setContact({ ...contact, draft: event.target.value });
								setError("");
							}} />
						<div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
							{stale ? (
								<Button type="button" className="min-h-11" disabled={busy} onClick={read}>Reload number</Button>
							) : (
								<Button type="submit" className="min-h-11" disabled={busy}>
									{checking ? (busy ? "Checking…" : "Check save") : busy ? "Saving…" : "Save number"}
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
