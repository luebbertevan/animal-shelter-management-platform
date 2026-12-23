import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { agendaRows, appointmentAction, changedBookingDetails, matchesAppointment, type AgendaView } from "../lib/appointmentReceipt";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useProtectedAuth } from "../hooks/useProtectedAuth";
import { appointmentInputValue } from "../lib/appointmentTime";
import {
	appointmentKinds,
	loadAgenda,
	loadParticipants,
	respond,
	saveAppointment,
	type Appointment,
} from "../lib/appointments";

const timeFormat = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Denver",
	weekday: "short",
	month: "short",
	day: "numeric",
	year: "numeric",
	hour: "numeric",
	minute: "2-digit",
	timeZoneName: "short",
});
const statusLabel = {
	scheduled: "Awaiting confirmation",
	confirmed: "Confirmed",
	change_requested: "Change requested",
	cancelled: "Cancelled",
};
const button =
	"min-h-11 rounded-lg px-3 text-sm font-semibold border border-[#96B1AE] bg-white hover:bg-[#EFF6F4] disabled:opacity-50";
const primary =
	"min-h-11 rounded-lg px-4 text-sm font-semibold bg-[#183D47] text-white hover:bg-[#285965] disabled:opacity-50";
const field =
	"block w-full min-w-0 min-h-11 mt-1 rounded-lg border border-[#96B1AE] bg-white px-2 text-base font-normal focus-visible:outline-[#216960]";

function BookingForm({
	existing,
	participants,
	save,
	close,
	pending,
	blocked,
}: {
	existing?: Appointment;
	participants: Awaited<ReturnType<typeof loadParticipants>>;
	save: (data: FormData, id: string) => void;
	close: () => void;
	pending: boolean;
	blocked: boolean;
}) {
	const [bookingId] = useState(() => existing?.id ?? crypto.randomUUID());
	const [foster, setFoster] = useState(existing?.foster_id ?? "");
	const [kind, setKind] = useState<string>(existing?.kind ?? "surgery");
	const animals = participants.animals.filter(
		(a) => a.current_foster_id === foster
	);
	return (
		<form
			className="rounded-xl border border-[#CFDED9] bg-white p-3 mb-3 sm:p-4"
			onSubmit={(event) => {
				event.preventDefault();
				if (!blocked && !pending) save(new FormData(event.currentTarget), bookingId);
			}}
		>
			<h2 className="text-lg font-semibold mb-2">
				{existing ? "Reschedule appointment" : "New appointment"}
			</h2>
			<fieldset
				disabled={pending}
				className="grid sm:grid-cols-2 gap-2 sm:gap-3 text-sm font-medium min-w-0"
			>
				{existing ? (
					<div className="sm:col-span-2 border-l-4 border-[#EAA977] pl-2 [overflow-wrap:anywhere]">
						<p className="font-semibold">
							{appointmentKinds[existing.kind]}
							{existing.animal_id && " · " + (animals.find(a => a.id === existing.animal_id)?.name || "Animal unavailable")}
							{" · "}{participants.fosters.find(f => f.id === foster)?.full_name || "Foster name unavailable"}
						</p>
						<p className="font-normal text-[#49686D]">Saving asks the foster to confirm again.</p>
					</div>
				) : (
					<>
						<label>
							Appointment type
							<select
								name="kind"
								className={field}
								value={kind}
								onChange={(e) => setKind(e.target.value)}
							>
								{Object.entries(appointmentKinds).map(([id, label]) => (
									<option key={id} value={id}>
										{label}
									</option>
								))}
							</select>
						</label>
						<label>
							Foster
							<select
								required
								name="foster"
								className={field}
								value={foster}
								onChange={(e) => setFoster(e.target.value)}
							>
								<option value="">Select foster</option>
								{participants.fosters.map((f) => (
									<option key={f.id} value={f.id}>
										{f.full_name || "Unnamed foster"}
									</option>
								))}
							</select>
						</label>
						{kind === "surgery" && (
							<label className="sm:col-span-2">
								Animal
								<select
									key={foster}
									required
									name="animal"
									className={field}
									disabled={!foster}
									defaultValue=""
								>
									<option value="">
										{foster && !animals.length
											? "No animals placed with this foster"
											: "Select animal"}
									</option>
									{animals.map((a) => (
										<option key={a.id} value={a.id}>
											{a.name || "Unnamed animal"}
										</option>
									))}
								</select>
							</label>
						)}
					</>
				)}
				<label>
					Date and time (Mountain)
					<input
						type="datetime-local"
						name="time"
						className={field}
						required
						defaultValue={
							existing
								? appointmentInputValue(new Date(existing.starts_at))
								: ""
						}
					/>
				</label>
				<label>
					Location
					<input
						name="location"
						className={field}
						required
						maxLength={250}
						defaultValue={existing?.location}
					/>
				</label>
				<div className="flex gap-2 sm:col-span-2">
					<button className={primary} disabled={blocked}>
						{pending ? "Saving…" : "Save appointment"}
					</button>
					<button className={button} type="button" onClick={close}>
						Discard
					</button>
				</div>
			</fieldset>
		</form>
	);
}

function ScheduleError({ message, changed }: { message: string; changed?: string | null }) {
	const notice = useRef<HTMLParagraphElement>(null);
	useEffect(() => {
		// A reschedule can move this row out of the viewport during a response.
		notice.current?.focus({ preventScroll: true });
		notice.current?.scrollIntoView({ block: "center" });
	}, [message, changed]);
	return (
		<p ref={notice} tabIndex={-1} role="alert" className={"sm:col-span-2 my-2 rounded-lg p-2 text-sm " +
			(changed ? "bg-[#FCF4E9] text-[#803619]" : "bg-red-50 text-red-800")}>
			{changed ? (
				<>
					<strong className="block">{changed}</strong>
					Review the latest schedule before confirming.
				</>
			) : message}
		</p>
	);
}

type ScheduleAction =
	| { form: FormData; id: string; existing?: Appointment }
	| { row: Appointment; status: Exclude<Appointment["status"], "scheduled"> };

export default function Schedule() {
	const { profile, user, isCoordinator } = useProtectedAuth();
	const org = profile.organization_id;
	const fosterId = isCoordinator ? undefined : user.id;
	const scope = [org, user.id, profile.role];
	const client = useQueryClient();
	const [editor, setEditor] = useState<Appointment | "new" | null>(null);
	const [view, setView] = useState<AgendaView>("upcoming");
	const history = view === "past";
	const [cancel, setCancel] = useState<Appointment>();
	const agenda = useQuery({
		queryKey: ["appointments", ...scope],
		queryFn: () => loadAgenda(org, fosterId),
		refetchInterval: 30_000,
		retry: false,
	});
	const participants = useQuery({
		queryKey: ["appointment-participants", ...scope],
		queryFn: () => loadParticipants(org, fosterId),
		refetchInterval: 30_000,
		retry: false,
	});
	const action = useMutation({
		// Never queue an appointment decision to run on reconnection.
		networkMode: "always",
		retry: false,
		mutationFn: async (change: ScheduleAction) => {
			if (!navigator.onLine) throw new Error("Reconnect and review the schedule before submitting.");
			if ("form" in change) {
				return saveAppointment(change.form, org, user.id, change.id, change.existing);
			}
			return respond(change.row, change.status);
		},
		onSuccess: (_, change) => {
			setEditor(null);
			if ("form" in change) setView("upcoming");
			setCancel(undefined);
		},
		onSettled: async () => {
			await Promise.all([
				client.invalidateQueries({ queryKey: ["appointments", ...scope] }),
				client.invalidateQueries({ queryKey: ["appointment-alerts", ...scope] }),
			]);
		},
	});
	const open = (value: typeof editor) => {
		action.reset();
		setCancel(undefined);
		setEditor(value);
		if (value) window.scrollTo(0, 0);
	};
	const now = agenda.dataUpdatedAt;
	const rows = agendaRows(agenda.data ?? [], now, view, isCoordinator);
	const response = action.variables && "row" in action.variables ? action.variables : null;
	const errorRow = action.error && rows.find(row => row.id === response?.row.id);
	// A resolved entry disappears from the filtered list. Acknowledge the
	// specific revision only while it still matches the refreshed agenda.
	const resolved = view === "attention" && action.isSuccess && response && agenda.isSuccess && !agenda.isPaused
		? agenda.data.find(row => matchesAppointment(row, {
			...response.row, status: response.status, revision: response.row.revision + 1,
		}))
		: null;
	const views: [AgendaView, string][] = [
		["upcoming", "Upcoming"],
		["attention", isCoordinator ? "Needs review" : "To confirm"],
		["past", "Past"],
	];

	const unavailable = !agenda.isSuccess || agenda.isPaused;
	const missingDetails = !participants.isSuccess || participants.isPaused;
	const current = (snapshot: Appointment) => agenda.data?.some(row =>
		row.id === snapshot.id && row.revision === snapshot.revision &&
		row.status !== "cancelled" && Date.parse(row.starts_at) > now);
	const editChanged = editor && editor !== "new" && !unavailable && !current(editor);
	const cancelChanged = cancel && !unavailable && !current(cancel);
	const needsAction = rows.filter(row =>
		appointmentAction(row) === (isCoordinator ? "change" : "confirm")
	).length;
	const handoffs = rows.filter(row => appointmentAction(row) === "placement").length;

	return (
		<main className="mx-auto min-h-[calc(100dvh-5rem)] max-w-4xl bg-[#FCFAF6] px-3 py-3 sm:p-5 text-[#183D47]">
			<header className={editor ? "sr-only" : "grid grid-cols-[1fr_auto] items-center gap-x-1 mb-2"}>
				<h1 className="border-l-4 border-[#EAA977] pl-2 text-xl sm:text-2xl font-semibold tracking-tight">
					{isCoordinator ? "Schedule" : "My schedule"}
				</h1>
				<p className="col-span-2 row-start-2 text-sm text-[#49686D]">All times are Mountain time.</p>
				{isCoordinator && !editor && (
					<button
						className={primary + " col-start-2 row-start-1 px-2! sm:px-4!"}
						disabled={missingDetails || unavailable || action.isPending}
						onClick={() => open("new")}
					>
						New appointment
					</button>
				)}
			</header>
			{(agenda.isError || participants.isError || agenda.isPaused || participants.isPaused) && (
				<div role="alert" className="mb-4 text-red-800">
					Schedule details could not be refreshed.{" "}
					<button
						className="min-h-11 px-2 underline"
						onClick={() => {
							void agenda.refetch();
							void participants.refetch();
							void client.invalidateQueries({ queryKey: ["appointment-alerts", ...scope] });
						}}
					>
						Retry
					</button>
				</div>
			)}
			{(editChanged || cancelChanged) && !action.isPending && (
				<p role="alert" className="mb-4 rounded-lg bg-amber-50 p-3 text-amber-950">
					{editChanged
						? "The appointment changed while you were editing. Discard this draft and review the latest details."
						: "The appointment changed. Review the latest details before cancelling."}
				</p>
			)}
			{editor && isCoordinator && participants.data && (
				<BookingForm
					key={editor === "new" ? editor : editor.id}
					existing={editor === "new" ? undefined : editor}
					participants={participants.data}
					pending={action.isPending}
					blocked={unavailable || missingDetails || !!editChanged}
					close={() => open(null)}
					save={(data, id) =>
						action.mutate({
							form: data, id, existing: editor === "new" ? undefined : editor,
						})
					}
				/>
			)}
			{action.error && !errorRow && <ScheduleError message={action.error.message} />}
			<div role="group" aria-label="Schedule view" className="grid grid-cols-[1fr_1.25fr_0.7fr] rounded-xl bg-[#E5EEEA] p-1 sm:flex sm:gap-1">
				{views.map(([value, label]) => (
					<button
						key={value}
						aria-pressed={view === value}
						disabled={action.isPending}
						className="min-h-11 min-w-11 rounded-lg px-0.5 sm:px-4 font-semibold text-sm hover:bg-white/60 aria-pressed:bg-white aria-pressed:shadow-sm"
						onClick={() => {
							if (!editor) action.reset();
							setView(value);
							setCancel(undefined);
						}}
					>
						{label}
					</button>
				))}
			</div>
			{resolved && (
				<p role="status" className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">
					{statusLabel[resolved.status]} · {appointmentKinds[resolved.kind]} · {timeFormat.format(new Date(resolved.starts_at))}
				</p>
			)}
			{isCoordinator && !history && !unavailable && handoffs > 0 && (
				<p role="status" className="mt-2 border-l-4 border-[#EAA977] pl-2 text-sm font-semibold text-[#863B21]">
					{handoffs === 1 ? "1 surgery needs" : `${handoffs} surgeries need`} placement review
				</p>
			)}
			{!history && !unavailable && needsAction > 0 && (
				<p role="status" className="mt-2 border-l-4 border-[#EAA977] pl-2 text-sm font-semibold text-[#863B21]">
					{isCoordinator
						? `${needsAction} change request${needsAction === 1 ? "" : "s"} to review`
						: `${needsAction} appointment${needsAction === 1 ? "" : "s"} awaiting your response`}
				</p>
			)}
			{agenda.isPending && !agenda.isPaused && (
				<p role="status" className="py-6">
					Loading schedule…
				</p>
			)}
			{!unavailable && !rows.length && (
				<p className="py-6 text-[#49686D]">
					{view === "attention"
						? (isCoordinator ? "No appointments need review." : "No appointments need confirmation.")
						: history ? "No past appointments." : "No upcoming appointments."}
				</p>
			)}
			<ul className="mt-2 divide-y divide-[#CFDED9] rounded-xl bg-white">
				{rows.map((row) => {
					const animal = participants.data?.animals.find(
						(a) => a.id === row.animal_id
					);
					const foster = participants.data?.fosters.find(
						(f) => f.id === row.foster_id
					);
					const review = appointmentAction(row) === "placement";
					const currentFoster = participants.data?.fosters.find(f => f.id === animal?.current_foster_id);
					const placementUnknown = row.kind === "surgery" &&
						(missingDetails || animal?.current_foster_id !== row.foster_id);
					const hideDetails = !isCoordinator && (unavailable || row.placement_review || placementUnknown);
					const title = appointmentKinds[row.kind] +
						(row.animal_id && !hideDetails ? " · " + (animal?.name || "Animal unavailable") : "");
					const time = timeFormat.format(new Date(row.starts_at));
					return (
						<li key={row.id + ":" + row.revision} className="px-2 py-3 sm:px-4 [overflow-wrap:anywhere] sm:grid sm:grid-cols-[1fr_auto] sm:items-center sm:gap-x-3">
							<div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5 sm:justify-start sm:gap-x-3">
								<h2 className="font-semibold text-base sm:text-lg">
									{title}
								</h2>
								<span
									className={"rounded-full px-2 py-0.5 text-xs font-semibold " + (
										review || row.status === "change_requested" ? "bg-[#FCE6D1] text-[#803619]"
											: row.status === "confirmed" ? "bg-[#DCEEE8] text-[#15534B]"
											: row.status === "cancelled" ? "bg-gray-100 text-gray-700"
											: "bg-[#EDF3F4] text-[#335861]"
									)}
								>
									{review ? "Placement changed" : statusLabel[row.status]}
								</span>
							</div>
							<time className="block font-medium tabular-nums sm:col-start-1" dateTime={row.starts_at}>
								{time}
							</time>
							{!hideDetails && <p className="text-sm text-[#49686D] sm:col-start-1">{row.location}</p>}
							{!isCoordinator && !hideDetails && !history && row.status === "change_requested" && (
								<p className="mt-1 text-sm text-[#803619] sm:col-start-1">
									The time hasn’t changed. Confirm only if it works for you now.
								</p>
							)}
							{isCoordinator && (
								<p className="text-sm text-[#49686D] sm:col-start-1">
									{review && "Originally booked with "}{foster?.full_name || "Foster name unavailable"}
								</p>
							)}
							{review && !history && (
								<div className="sm:col-span-2 mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
									{isCoordinator ? (
										<>
											<p className="font-semibold">
												{missingDetails || !animal ? "Check the current placement."
													: !animal.current_foster_id ? "No current foster."
													: "Current foster · " + (currentFoster?.full_name || "Name unavailable")}
											</p>
											<p>Cancel this booking before scheduling a new visit with the current foster.</p>
											<Link className="inline-flex min-h-11 items-center font-semibold underline"
												to={`/animals/${row.animal_id}`}>Review animal</Link>
										</>
									) : (
										<p>This visit is on hold. Check with your coordinator before travelling.</p>
									)}
								</div>
							)}
							{!review && !history && row.status !== "cancelled" && placementUnknown && (
								<p className="sm:col-span-2 mt-2 text-sm text-amber-900">Placement could not be verified. Check with the coordinator.</p>
							)}
							{action.error && errorRow?.id === row.id && (
								<ScheduleError
									message={action.error.message}
									changed={!isCoordinator && !hideDetails && !history && response?.status === "confirmed"
										? changedBookingDetails(response.row, row) : null}
								/>
							)}
							{!history && row.status !== "cancelled" && !editor && (isCoordinator || (!review && !placementUnknown)) && (
								<fieldset
									aria-label={[title, time, foster?.full_name, !hideDetails && row.location].filter(Boolean).join(", ")}
									className="flex min-w-0 flex-wrap gap-1.5 mt-2 sm:col-start-2 sm:row-start-1 sm:row-span-3 sm:max-w-72 sm:justify-end sm:mt-0"
									disabled={action.isPending || unavailable}
								>
									{isCoordinator ? (
										cancel?.id === row.id && cancel.revision === row.revision ? (
											<>
												<button
													className={primary}
													onClick={() =>
														action.mutate({ row: cancel, status: "cancelled" })
													}
												>
													Confirm cancellation
												</button>
												<button
													className={button}
													onClick={() => setCancel(undefined)}
												>
													Keep appointment
												</button>
											</>
										) : (
											<>
												{!review && (
													<button
														className={button}
														disabled={missingDetails || placementUnknown}
														onClick={() => open(row)}
													>
														Reschedule
													</button>
												)}
												<button
													className={button}
													onClick={() => { action.reset(); setCancel(row); }}
												>
													Cancel appointment
												</button>
											</>
										)
									) : (
										<>
											{row.status !== "confirmed" && (
												<button
													className={primary}
													onClick={() =>
														action.mutate({ row, status: "confirmed" })
													}
												>
													Confirm
												</button>
											)}
											{row.status !== "change_requested" && (
												<button
													className={button}
													onClick={() =>
														action.mutate({ row, status: "change_requested" })
													}
												>
													Request change
												</button>
											)}
										</>
									)}
								</fieldset>
							)}
						</li>
					);
				})}
			</ul>
		</main>
	);
}
