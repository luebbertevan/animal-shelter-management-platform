import { useRef, useState, type FormEvent } from "react";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { useHouseholdCapacity } from "../../hooks/useHouseholdCapacity";
import { capacitySummary, mountainDay, type Availability } from "../../lib/householdCapacity";
import { supabase } from "../../lib/supabase";
import CapacityNote from "../fosters/CapacityNote";

const field = "placeholder:text-slate-500 mt-1 block min-h-11 min-w-0 w-full rounded-lg border border-slate-400 bg-white px-3 py-2 text-base font-normal focus:outline-2 focus:outline-[#183D47]";
const primary = "min-h-11 rounded-lg bg-[#183D47] px-4 font-semibold text-white disabled:opacity-60";

export default function MyCapacity() {
	const { user, profile } = useProtectedAuth();
	const { rows, failed, reload } = useHouseholdCapacity([user.id]);
	const row = rows?.get(user.id);
	const toggle = useRef<HTMLButtonElement>(null);
	const [draft, setDraft] = useState<{
		availability: Availability | ""; spaces: string; care: string; pause: string; revision: number; attempt: string;
	} | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");
	const stale = draft && rows && draft.revision !== (row?.revision ?? 0);

	function close(message = "") {
		setDraft(null);
		setError("");
		setStatus(message);
		toggle.current?.focus();
	}

	function edit() {
		setError("");
		setStatus("");
		setDraft({
			availability: row?.availability ?? "", spaces: row?.spaces?.toString() ?? "", care: row?.care ?? "",
			pause: row?.pause_through ?? "", revision: row?.revision ?? 0, attempt: crypto.randomUUID(),
		});
	}

	async function save(event: FormEvent) {
		event.preventDefault();
		if (busy || !draft || stale || !rows) return;
		if (!navigator.onLine) return setError("Reconnect to confirm availability.");
		const pause = draft.availability === "paused" ? draft.pause || null : null;
		if (pause && pause < mountainDay()) return setError("Choose today or later, or remove the end date.");
		if (draft.spaces && !/^\d{1,3}$/.test(draft.spaces)) return setError("Enter a whole number from 0 to 999.");
		setBusy(true);
		setError("");
		try {
			const { data, error } = await supabase.rpc("confirm_household_capacity", {
				p_org: profile.organization_id, p_foster: user.id, p_revision: draft.revision,
				p_attempt: draft.attempt, p_availability: draft.availability || null,
				p_spaces: draft.spaces === "" ? null : Number(draft.spaces),
				p_care: draft.care.trim() || null, p_pause: pause,
			});
			const check = await reload();
			if (check.isSuccess && check.data.get(user.id)?.attempt === draft.attempt) {
				close("Availability saved.");
			} else if (!error && data === draft.attempt) {
				close("Saved. Check the latest availability.");
			} else {
				setError("Couldn’t verify this save. Check your connection and try again.");
			}
		} catch {
			setError("Couldn’t verify this save. Check your connection and try again.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<section className="mb-4 rounded-xl border border-[#C7D8D6] bg-white px-3 text-[#183D47] sm:px-4">
			<button type="button" className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-left"
				ref={toggle} aria-expanded={!!draft} aria-label="My availability" aria-controls="capacity-form"
				aria-disabled={busy || (!draft && !rows)} onClick={() => {
					if (!busy && (draft || rows)) { if (draft) close(); else edit(); }
				}}>
				<span className="min-w-0 font-semibold">My availability
					{!draft && rows && <span className="block text-sm font-normal sm:ml-3 sm:inline">{capacitySummary(row).label}</span>}
				</span>
				<span className="shrink-0 text-sm font-semibold underline underline-offset-4">{draft ? "Close" : rows ? "Update" : failed ? "" : "Checking…"}</span>
			</button>
			{failed && <button type="button" className="min-h-11 text-sm underline" onClick={() => void reload()}>Availability unavailable. Retry</button>}
			<div id="capacity-form" hidden={!draft}>
				{draft && <form className="space-y-3 pb-4 text-sm" onSubmit={save}>
					<p className="border-l-4 border-[#EAA977] pl-3">Optional. Only you and your coordinators see this. You can always offer to foster, even while paused.</p>
					{row && <CapacityNote row={row} />}
					<fieldset disabled={busy || !!stale} className="grid min-w-0 gap-3 font-medium sm:grid-cols-2">
						<label>Availability
							<select className={field} value={draft.availability} onChange={e => setDraft({ ...draft, availability: e.target.value as typeof draft.availability })}>
								<option value="">Leave blank</option>
								<option value="open">Open to fostering</option>
								<option value="ask">Ask first</option>
								<option value="paused">Paused</option>
							</select>
						</label>
						<label>Additional animals
							<input type="text" inputMode="numeric" className={field} placeholder="Leave blank if unsure" value={draft.spaces}
								onChange={e => setDraft({ ...draft, spaces: e.target.value })} />
						</label>
						{draft.availability === "paused" && <label className="min-w-0">Pause through (Mountain time)
							<input type="date" min={mountainDay()} className={field} value={draft.pause}
								onChange={e => setDraft({ ...draft, pause: e.target.value })} />
							<span className="mt-1 block font-normal">After this date, your availability will be unknown.</span>
						</label>}
						<label className="sm:col-span-2">Care preferences
							<textarea className={field} rows={2} maxLength={240} placeholder="Kittens, bottle feeding, quiet adults…"
								value={draft.care} onChange={e => setDraft({ ...draft, care: e.target.value })} />
						</label>
					</fieldset>
					<p>Confirm again after 30 days to keep this current. Clear all fields and save to remove your answers.</p>
					{stale ? <p role="alert">Availability changed elsewhere. Reload to replace this draft.</p> :
						error && <p role="alert" className="text-red-800">{error}</p>}
					<div className="flex flex-wrap gap-2">
						{stale ? <button key="reload" type="button" className={primary} onClick={edit}>Reload availability</button> :
							<button key="confirm" type="submit" className={primary} disabled={busy || !rows}>{busy ? "Saving…" : "Confirm availability"}</button>}
						<button type="button" className="min-h-11 px-2 underline" disabled={busy} onClick={() => close()}>Cancel</button>
					</div>
				</form>}
			</div>
			<p role="status" className="pb-2 text-sm empty:hidden">{status}</p>
		</section>
	);
}
