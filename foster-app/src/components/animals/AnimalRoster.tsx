import RecordPhoto from "./RecordPhoto";
import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { PencilSquareIcon, StarIcon } from "@heroicons/react/24/outline";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { useIntakeSignal } from "../../hooks/useIntakeSignal";
import { animalStatusLabel } from "../../lib/animalStatusOptions";
import { formatFosterVisibility } from "../../lib/metadataUtils";
import { calculateAgeFromDOB } from "../../lib/ageUtils";
import { animalPhotoKey } from "../../lib/photoUtils";
import { supabase } from "../../lib/supabase";
import { exactReceipt, latestSelection, reviewedRows, rosterName, selectionLimit, type RosterRow } from "../../lib/roster";

const action = "min-h-11 rounded-lg bg-[#183D47] px-3 text-sm font-semibold text-white hover:bg-[#255563] disabled:opacity-50";
const field = "mt-1 block min-h-11 w-full rounded-lg border border-[#92ACAB] bg-white px-2 text-base font-normal";
const columns = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 sm:grid-cols-[minmax(0,1fr)_9rem_9rem_3rem] lg:grid-cols-[minmax(0,1fr)_11rem_11rem_12rem_3rem]";

function facts(row: RosterRow) {
	const age = row.date_of_birth && calculateAgeFromDOB(row.date_of_birth.split("T")[0]);
	const stage = row.life_stage && row.life_stage !== "unknown" ? row.life_stage : "";
	const sex = row.sex_spay_neuter_status?.replace("_", " ");
	return [age ? age.value + " " + age.unit : stage, sex].filter(Boolean).join(" · ");
}

function GroupLink({ row }: { row: RosterRow }) {
	return row.group_id ? (
		<Link to={`/groups/${row.group_id}`} className="inline-flex min-h-11 max-w-full items-center font-medium underline underline-offset-2">
			<span className="truncate">{row.group_name || "View group"}</span>
		</Link>
	) : null;
}

interface Props {
	rows: RosterRow[];
	refreshing: boolean;
}

// One in-memory return position. Nothing about the search or animals is stored on disk.
let returnPoint: { key: string; id: string; y: number; edit: boolean } | undefined;

export default function AnimalRoster({ rows, refreshing }: Props) {
	const { user, profile } = useProtectedAuth();
	const org = profile.organization_id;
	const location = useLocation();
	const key = JSON.stringify([user.id, org, location.key]);
	const root = useRef<HTMLDivElement>(null);
	const dialog = useRef<HTMLDialogElement>(null);
	const start = useRef<HTMLButtonElement>(null);
	const client = useQueryClient();
	const getSignal = useIntakeSignal();
	const [selected, setSelected] = useState<RosterRow[] | null>(null);
	const [stage, setStage] = useState("");
	const [priority, setPriority] = useState("");
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<"conflict" | "unknown" | null>(null);
	const [notice, setNotice] = useState("");
	const valid = selected && reviewedRows(selected, rows);
	const stale = !!selected?.length && !valid;
	const latest = stale && selected && failure !== "unknown" ? latestSelection(selected, rows) : null;
	const review = selected?.map((original, index) => {
		const row = latest?.[index] ?? original;
		return { original, row, changed: row.updated_at !== original.updated_at };
	});
	// Bring conflicts into view even when the last animal on a long page changed.
	if (latest) review?.sort((a, b) => Number(b.changed) - Number(a.changed));
	const all = rows.length <= selectionLimit && selected?.length === rows.length;

	function remember(event: MouseEvent, row: RosterRow, edit: boolean) {
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		returnPoint = { key, id: row.id, y: event.currentTarget.getBoundingClientRect().top, edit };
	}

	useLayoutEffect(() => {
		const point = returnPoint;
		if (!point || point.key !== key || refreshing) return;
		returnPoint = undefined;
		const row = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-animal]") ?? [])
			.find(el => el.dataset.animal === point.id);
		const link = row?.querySelector<HTMLElement>(point.edit ? "[data-edit]" : "[data-detail]");
		if (!link) {
			start.current?.focus();
			return;
		}
		link.focus({ preventScroll: true });
		window.scrollBy(0, link.getBoundingClientRect().top - point.y);
	}, [key, refreshing, rows]);

	function reset() {
		setSelected(null);
		setFailure(null);
		setStage("");
		setPriority("");
		dialog.current?.close();
	}

	function reviewLatest() {
		if (!latest || refreshing || busy) return;
		setSelected(latest);
		setFailure(null);
		setStage("");
		setPriority("");
		requestAnimationFrame(() => dialog.current?.querySelector("select")?.focus());
	}

	async function apply() {
		if (!selected || !valid || busy || refreshing || failure || (!stage && !priority)) return;
		const signal = getSignal();
		setBusy(true);
		try {
			const { data, error } = await supabase.rpc("edit_roster", {
				p_org: org,
				p_versions: Object.fromEntries(selected.map(row => [row.id, row.updated_at])),
				p_stage: stage || null, p_priority: priority ? priority === "high" : null,
			});
			if (signal?.aborted) return;
			if (error?.code === "PT409") {
				setFailure("conflict");
			} else if (error || !exactReceipt(selected, data)) {
				setFailure("unknown");
			} else {
				setNotice(`Updated ${selected.length} ${selected.length === 1 ? "animal" : "animals"}.`);
				reset();
				requestAnimationFrame(() => start.current?.focus());
			}
		} catch {
			setFailure("unknown");
		} finally {
			setBusy(false);
			for (const prefix of ["animals", "animals-count", "group-animals", "membership-candidates",
				"assignedAnimals", "fosters-needed-all-animals"]) {
				void client.invalidateQueries({ queryKey: [prefix] });
			}
		}
	}

	return (
		<div ref={root} className="rounded-xl border border-[#CADAD6] bg-white text-[#183D47]">
			<div className="sticky top-12 z-20 flex min-h-12 flex-wrap items-center justify-between gap-x-2 rounded-t-xl border-b border-[#CADAD6] bg-[#EDF5F2] px-2 text-sm sm:top-16 md:top-20">
				{selected ? <>
					<button type="button" className="min-h-11 underline" onClick={reset}>Cancel</button>
					{rows.length <= selectionLimit && !stale && (
						<button type="button" className="min-h-11 font-semibold" onClick={() => setSelected(all ? [] : rows)}>
							{all ? "Clear" : "Select page"}
						</button>
					)}
					<button type="button" className={action} disabled={!valid || refreshing}
						onClick={() => {
							dialog.current?.showModal();
							dialog.current?.querySelector("ul")?.scrollTo(0, 0);
						}}>Review ({selected.length})</button>
					{stale && <p className="w-full pb-2 text-red-800" role="alert">Selection changed. Cancel and select again.</p>}
				</> : <>
					<span role="status" className="px-1">{notice || `${rows.length} on this page`}</span>
					<button type="button" ref={start} className="min-h-11 px-2 font-semibold underline underline-offset-2"
						onClick={() => { setNotice(""); setSelected([]); }}>Bulk edit</button>
				</>}
			</div>
			<ul className="divide-y divide-[#DFE7E4]">
				{rows.map((row, index) => {
					const name = rosterName(row);
					const checked = selected?.some(item => item.id === row.id);
					const photo = row.photos?.[0]?.url;
					const detail = facts(row);
					return (
						<li key={row.id} data-animal={row.id}
							className={columns + " px-2 py-1.5 text-sm hover:bg-[#F6F9F7] " + (checked ? "bg-[#FFF0E0]" : "")}>
							<div className="flex min-w-0 items-center gap-2">
								{selected && <label className="grid size-11 shrink-0 cursor-pointer place-items-center">
									<input type="checkbox" aria-label={`Select ${name}`} checked={!!checked}
										disabled={!checked && selected.length >= selectionLimit}
										className="size-5 accent-[#183D47]"
										onChange={() => setSelected(checked ? selected.filter(item => item.id !== row.id) : [...selected, row])} />
								</label>}
								<Link to={`/animals/${row.id}`} data-detail onClick={e => remember(e, row, false)}
									className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md focus-visible:outline-2">
									{!selected && (photo ? (
										<RecordPhoto alt="" loading="lazy" className="size-11 shrink-0 rounded-lg object-cover"
											src={animalPhotoKey(org, row.id, photo)} />
									) : <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-lg bg-[#FCE6D1] text-base font-bold text-[#743B1B]">
										{row.name?.trim().slice(0, 1).toUpperCase() || index + 1}
									</span>)}
									<div className="min-w-0">
										<h2 className="line-clamp-2 text-base font-bold [overflow-wrap:anywhere]">
											{row.priority && <StarIcon aria-label="High priority" className="mr-1 inline size-4 fill-[#EAA977] text-[#874111]" />}
											{name}
										</h2>
										{detail && <div className="truncate text-slate-600">{detail}</div>}
									</div>
								</Link>
							</div>
							<div className="col-start-1 row-start-2 flex flex-wrap items-center gap-x-2 sm:contents">
								<span className="font-medium">{animalStatusLabel(row.status)}</span>
								<span className={row.foster_visibility === "available_now" ? "font-semibold text-[#176552]" : "text-slate-600"}>
									{formatFosterVisibility(row.foster_visibility)}
								</span>
							</div>
							{(row.group_id || !selected) && <div className={(row.group_id ? "flex" : "hidden") + " col-span-full min-w-0 items-center lg:col-auto lg:flex"}>
								<GroupLink row={row} />
							</div>}
							{!selected && <Link to={`/animals/${row.id}/edit`} state={{ rosterEdit: row.id }} data-edit
								onClick={e => remember(e, row, true)} aria-label={`Edit ${name}`}
								className="col-start-2 row-start-1 grid size-11 place-items-center rounded-lg border border-[#C7D8D6] hover:bg-[#E4F1EC] sm:col-start-4 lg:col-start-5">
								<PencilSquareIcon className="size-5" aria-hidden />
							</Link>}
						</li>
					);
				})}
			</ul>
			<dialog ref={dialog} aria-label="Review animal edits" onCancel={e => { if (busy) e.preventDefault(); else if (failure || stale) reset(); }}
				className="m-auto max-h-[94dvh] w-[min(28rem,95vw)] rounded-2xl bg-[#FCFAF6] text-[#183D47] backdrop:bg-[#12343D]/60">
				<div className="flex max-h-[94dvh] flex-col">
					<div className="min-h-0 overflow-y-auto p-3">
						<h2 className="border-l-4 border-[#EAA977] pl-2 text-xl font-bold">Edit {selected?.length} selected</h2>
						{!busy && (failure || stale) ? (
							<p role="alert" className="my-2 rounded-lg bg-[#FCEAD8] p-2 text-sm text-[#803619]">
								{failure === "unknown" ? "Save unconfirmed. Close and check the list before another edit." :
									latest ? "Selection changed. Nothing was saved. Review the latest details and choose your edits again." :
									"Selection changed. Nothing was saved. Close and check the list."}
							</p>
						) : (
							<p className="my-2 text-sm">Group priority, placements and visibility stay the same.</p>
						)}
						<ul key={latest ? "changed" : "review"} aria-label="Selected animals" className="mb-2 max-h-40 divide-y divide-[#CADAD6] overflow-auto rounded-lg bg-white text-sm" tabIndex={0}>
							{review?.map(({ original, row, changed }) => (
								<li key={row.id} className={"p-2 [overflow-wrap:anywhere] " + (changed ? "bg-[#EDF5F2]" : "")}>
									{changed && <strong className="text-[#175A56]">Updated · </strong>}
									<strong>{rosterName(row)}</strong>
									{changed && rosterName(original) !== rosterName(row) && <> (was {rosterName(original)})</>}
									<div>{row.life_stage || "unknown"} · {row.priority ? "high" : "normal"} priority
										{row.group_id && <> · {row.group_name || "Grouped"}</>}
										{changed && !row.group_id && original.group_id && <> · Ungrouped</>}
									</div>
								</li>
							))}
						</ul>
						{!latest && (
							<fieldset disabled={busy || stale || !!failure} className="grid gap-3 text-sm font-semibold">
								<label>Life stage<select className={field} value={stage} onChange={e => setStage(e.target.value)}>
									<option value="">Keep each value</option>
									<option value="kitten">Kitten</option><option value="adult">Adult</option>
									<option value="senior">Senior</option><option value="unknown">Unknown</option>
								</select></label>
								<label>Priority<select className={field} value={priority} onChange={e => setPriority(e.target.value)}>
									<option value="">Keep each value</option><option value="high">High</option><option value="normal">Normal</option>
								</select></label>
							</fieldset>
						)}
					</div>
					<div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#CADAD6] bg-white px-3 py-2">
						<button type="button" disabled={busy} className="min-h-11 px-2 underline"
							onClick={() => failure || stale ? reset() : dialog.current?.close()}>{failure || stale ? "Close" : "Back"}</button>
						{latest ? (
							<button type="button" disabled={refreshing || busy} className={action} onClick={reviewLatest}>Review latest</button>
						) : (
							<button type="button" disabled={!valid || !!failure || refreshing || busy || (!stage && !priority)}
								onClick={apply} className={action}>{busy ? "Saving…" : "Save changes"}</button>
						)}
					</div>
				</div>
			</dialog>
		</div>
	);
}
