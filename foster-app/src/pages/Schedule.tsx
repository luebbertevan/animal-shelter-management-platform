import { useState } from "react";
import { Link } from "react-router-dom";
import { appointmentAction } from "../lib/appointmentReceipt";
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
	"min-h-11 rounded-lg px-3 text-sm font-semibold border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50";
const primary =
	"min-h-11 rounded-lg px-4 text-sm font-semibold bg-pink-700 text-white hover:bg-pink-800 disabled:opacity-50";
const field =
	"block w-full min-w-0 min-h-11 mt-1 rounded-lg border border-gray-300 bg-white px-2 text-base font-normal";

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
			className="rounded-xl border border-gray-200 bg-white p-4 mb-6"
			onSubmit={(event) => {
				event.preventDefault();
				if (!blocked && !pending) save(new FormData(event.currentTarget), bookingId);
			}}
		>
			<h2 className="text-lg font-semibold mb-4">
				{existing ? "Reschedule appointment" : "New appointment"}
			</h2>
			<fieldset
				disabled={pending}
				className="grid sm:grid-cols-2 gap-4 text-sm font-medium min-w-0"
			>
				<label>
					Appointment type
					<select
						name="kind"
						className={field}
						disabled={!!existing}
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
						disabled={!!existing}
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
							disabled={!!existing || !foster}
							defaultValue={existing?.animal_id ?? ""}
						>
							<option value="">
								{foster && !animals.length
									? "No animals placed with this foster"
									: "Select animal"}
							</option>
							{animals.map((a) => (
								<option key={a.id} value={a.id}>
									{a.name}
								</option>
							))}
						</select>
					</label>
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

export default function Schedule() {
	const { profile, user, isCoordinator } = useProtectedAuth();
	const org = profile.organization_id;
	const fosterId = isCoordinator ? undefined : user.id;
	const scope = [org, user.id, profile.role];
	const client = useQueryClient();
	const [editor, setEditor] = useState<Appointment | "new" | null>(null);
	const [history, setHistory] = useState(false);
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
		mutationFn: async (run: () => Promise<void>) => {
			if (!navigator.onLine) throw new Error("Reconnect and review the schedule before submitting.");
			await run();
		},
		onSuccess: () => {
			setEditor(null);
			setHistory(false);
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
	const rows = (agenda.data ?? []).filter((row) =>
		history ? Date.parse(row.starts_at) < now : Date.parse(row.starts_at) >= now
	);
	if (history) rows.reverse();

	const unavailable = !agenda.isSuccess || agenda.isPaused;
	const missingDetails = !participants.isSuccess || participants.isPaused;
	const current = (snapshot: Appointment) => agenda.data?.some(row =>
		row.id === snapshot.id && row.revision === snapshot.revision &&
		row.status !== "cancelled" && Date.parse(row.starts_at) >= now);
	const editChanged = editor && editor !== "new" && !unavailable && !current(editor);
	const cancelChanged = cancel && !unavailable && !current(cancel);
	const needsAction = rows.filter(row =>
		appointmentAction(row) === (isCoordinator ? "change" : "confirm")
	).length;
	const handoffs = rows.filter(row => appointmentAction(row) === "placement").length;

	return (
		<main className="mx-auto max-w-3xl px-4 py-6 sm:py-10 text-gray-900">
			<header className="flex flex-wrap items-center justify-between gap-3 mb-6">
				<div>
					<h1 className="text-2xl font-semibold tracking-tight">
						{isCoordinator ? "Schedule" : "My schedule"}
					</h1>
					<p className="text-sm text-gray-600">All times are Mountain time.</p>
				</div>
				{isCoordinator && !editor && (
					<button
						className={primary}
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
						action.mutate(() =>
							saveAppointment(data, org, user.id, id, editor === "new" ? undefined : editor)
						)
					}
				/>
			)}
			{action.error && (
				<p role="alert" className="mb-4 text-red-800">
					{action.error.message}
				</p>
			)}
			<div className="flex gap-5 border-b border-gray-200">
				{[false, true].map((past) => (
					<button
						key={String(past)}
						aria-pressed={history === past}
						className="min-h-11 font-semibold text-sm border-b-2 border-transparent aria-pressed:border-pink-700 aria-pressed:text-pink-700"
						onClick={() => {
							setHistory(past);
							setCancel(undefined);
						}}
					>
						{past ? "Past" : "Upcoming"}
					</button>
				))}
			</div>
			{isCoordinator && !history && !unavailable && handoffs > 0 && (
				<p role="status" className="mt-4 rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-950">
					{handoffs === 1 ? "1 surgery needs" : `${handoffs} surgeries need`} placement review
				</p>
			)}
			{!history && !unavailable && needsAction > 0 && (
				<p role="status" className="mt-4 rounded-lg bg-pink-50 p-3 text-sm font-medium text-pink-900">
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
				<p className="py-8 text-gray-600">
					No {history ? "past" : "upcoming"} appointments.
				</p>
			)}
			<ul className="divide-y divide-gray-200">
				{rows.map((row) => {
					const animal = participants.data?.animals.find(
						(a) => a.id === row.animal_id
					);
					const foster = participants.data?.fosters.find(
						(f) => f.id === row.foster_id
					);
					const review = appointmentAction(row) === "placement";
					const hideDetails = !isCoordinator && row.placement_review;
					const currentFoster = participants.data?.fosters.find(f => f.id === animal?.current_foster_id);
					const placementUnknown = row.kind === "surgery" &&
						(missingDetails || animal?.current_foster_id !== row.foster_id);
					return (
						<li key={row.id + ":" + row.revision} className="py-5 [overflow-wrap:anywhere]">
							<div className="flex flex-wrap items-baseline justify-between gap-2">
								<h2 className="font-semibold text-lg">
									{appointmentKinds[row.kind]}
									{row.animal_id && !hideDetails &&
										" · " + (animal?.name || "Animal unavailable")}
								</h2>
								<span
									className={
										!review && row.status === "confirmed"
											? "text-sm text-emerald-800"
											: "text-sm font-medium text-pink-800"
									}
								>
									{review ? "Placement changed" : statusLabel[row.status]}
								</span>
							</div>
							<time dateTime={row.starts_at}>
								{timeFormat.format(new Date(row.starts_at))}
							</time>
							{!hideDetails && <p className="text-gray-600">{row.location}</p>}
							{isCoordinator && (
								<p className="text-gray-600">
									{review && "Originally booked with "}{foster?.full_name || "Foster name unavailable"}
								</p>
							)}
							{review && !history && (
								<div className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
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
								<p className="mt-2 text-sm text-amber-900">Placement could not be verified. Check with the coordinator.</p>
							)}
							{!history && row.status !== "cancelled" && !editor && (isCoordinator || (!review && !placementUnknown)) && (
								<fieldset
									className="flex flex-wrap gap-2 mt-3"
									disabled={action.isPending || unavailable}
								>
									{isCoordinator ? (
										cancel?.id === row.id && cancel.revision === row.revision ? (
											<>
												<button
													className={primary}
													onClick={() =>
														action.mutate(() => respond(cancel, "cancelled"))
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
														action.mutate(() => respond(row, "confirmed"))
													}
												>
													Confirm
												</button>
											)}
											{row.status !== "change_requested" && (
												<button
													className={button}
													onClick={() =>
														action.mutate(() =>
															respond(row, "change_requested")
														)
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
