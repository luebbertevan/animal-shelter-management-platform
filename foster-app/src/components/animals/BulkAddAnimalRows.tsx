import { reviewIntakeCount } from "../../lib/intakeRows";
import { useId, useState, useMemo } from "react";
import type { BulkAddAnimalRow } from "../../hooks/useBulkAddRows";
import type { AnimalStatus } from "../../types";
import { animalStatusDropdownOptionsStandard } from "../../lib/animalStatusOptions";
import { getFosterVisibilityFromStatus } from "../../lib/metadataUtils";
import { XMarkIcon, PlusIcon, MinusIcon } from "@heroicons/react/24/outline";

const SEX_OPTIONS = [
	{ value: "", label: "Select..." },
	{ value: "male", label: "Male" },
	{ value: "female", label: "Female" },
	{ value: "spayed_female", label: "Spayed Female" },
	{ value: "neutered_male", label: "Neutered Male" },
];

const LIFE_STAGE_OPTIONS = [
	{ value: "", label: "Select..." },
	{ value: "kitten", label: "Kitten" },
	{ value: "adult", label: "Adult" },
	{ value: "senior", label: "Senior" },
];

const STATUS_OPTIONS = animalStatusDropdownOptionsStandard();

const VISIBILITY_OPTIONS = [
	{ value: "available_now", label: "Available Now" },
	{ value: "available_future", label: "Available Future" },
	{ value: "foster_pending", label: "Foster Pending" },
	{ value: "not_visible", label: "Not Visible" },
];

export type SharedStage = { value: string; change: (value: string) => void };

interface BulkAddAnimalRowsProps {
	sharedStage?: SharedStage;
	rows: BulkAddAnimalRow[];
	onAddRow: () => void;
	onRemoveRow: (id: string) => void;
	onUpdateRow: (
		id: string,
		field: keyof BulkAddAnimalRow,
		value: string
	) => void;
	onSetRowCount: (count: number) => void;
	canAddMore: boolean;
	maxRows: number;
	disabled?: boolean;
	showPerRowStatusVisibility?: boolean;
}

export default function BulkAddAnimalRows({
	sharedStage,
	rows,
	onAddRow,
	onRemoveRow,
	onUpdateRow,
	onSetRowCount,
	canAddMore,
	maxRows,
	disabled = false,
	showPerRowStatusVisibility = false,
}: BulkAddAnimalRowsProps) {
	const [countDraft, setCountDraft] = useState<string | null>(null);
	const countErrorId = useId();
	const countError = countDraft === null ? undefined : reviewIntakeCount(countDraft, rows, maxRows).error;

	// Track which rows had visibility set manually; don't overwrite with status→visibility sync (precedent: group form)
	const [visibilityManuallySetRowIds, setVisibilityManuallySetRowIds] =
		useState<Set<string>>(new Set());

	// Derive pruned set (only ids that still exist in rows) so we don't rely on stale ids
	const rowIdSet = useMemo(
		() => new Set(rows.map((r) => r.id)),
		[rows]
	);
	const prunedManuallySetIds = useMemo(() => {
		const next = new Set<string>();
		visibilityManuallySetRowIds.forEach((id) => {
			if (rowIdSet.has(id)) next.add(id);
		});
		return next;
	}, [visibilityManuallySetRowIds, rowIdSet]);

	function commitCount(value: string) {
		const result = reviewIntakeCount(value, rows, maxRows);
		if (result.count === undefined) {
			setCountDraft(value);
			return;
		}
		setCountDraft(null);
		if (result.count !== rows.length) onSetRowCount(result.count);
	}

	function removeRow(id: string) {
		setCountDraft(null);
		onRemoveRow(id);
	}

	// One-directional sync: changing status auto-updates visibility unless user set visibility manually (same as group form)
	const handleStatusChange = (rowId: string, value: string) => {
		onUpdateRow(rowId, "status", value);
		if (
			showPerRowStatusVisibility &&
			value &&
			!prunedManuallySetIds.has(rowId)
		) {
			const visibility = getFosterVisibilityFromStatus(
				value as AnimalStatus
			);
			onUpdateRow(rowId, "fosterVisibility", visibility);
		}
	};

	const handleVisibilityChange = (rowId: string, value: string) => {
		setVisibilityManuallySetRowIds((prev) => new Set(prev).add(rowId));
		onUpdateRow(rowId, "fosterVisibility", value);
	};

	const field = "min-h-11 min-w-0 w-full rounded-lg border border-[#93AEAE] bg-white px-2 text-base text-[#183D47] focus:outline-2 focus:outline-[#183D47]";
	const overrides = rows.filter(row => row.lifeStage).length;
	const individualRows = (
		<div className="divide-y divide-[#D5E2E0]">
			{rows.map((row, i) => {
				const n = i + 1;
				const stageLabel = LIFE_STAGE_OPTIONS.find(o => o.value === sharedStage?.value)?.label;
				return (
					<div key={row.id} className="grid grid-cols-2 gap-2 py-2 sm:grid-cols-[minmax(0,1.3fr)_1fr_1fr_auto] sm:items-center">
						<label className="col-span-2 flex min-w-0 items-center gap-2 sm:col-span-1">
							<span className="w-5 shrink-0 text-center text-sm tabular-nums">{n}</span>
							<input aria-label={`Name for animal ${n}`} value={row.name} className={field}
								placeholder="Name (optional)" disabled={disabled}
								onChange={e => onUpdateRow(row.id, "name", e.target.value)} />
						</label>
						<select aria-label={`Sex for animal ${n}`} value={row.sex} className={field}
							disabled={disabled} onChange={e => onUpdateRow(row.id, "sex", e.target.value)}>
							{SEX_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.value ? o.label : "Sex"}</option>)}
						</select>
						<select aria-label={`Life stage for animal ${n}`} value={row.lifeStage} className={field}
							disabled={disabled} onChange={e => onUpdateRow(row.id, "lifeStage", e.target.value)}>
							<option value="">{sharedStage?.value ? stageLabel + " (shared)" : "Life stage"}</option>
							{sharedStage && <option value="unknown">Unknown</option>}
							{LIFE_STAGE_OPTIONS.slice(1).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
						</select>
						{showPerRowStatusVisibility && (
							<div className="col-span-2 grid grid-cols-2 gap-2 sm:col-span-3 sm:col-start-1 sm:row-start-2">
								<select aria-label={`Status for animal ${n}`} value={row.status} className={field}
									disabled={disabled} onChange={e => handleStatusChange(row.id, e.target.value)}>
									{STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
								</select>
								<select aria-label={`Visibility for animal ${n}`} value={row.fosterVisibility} className={field}
									disabled={disabled} onChange={e => handleVisibilityChange(row.id, e.target.value)}>
									{VISIBILITY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
								</select>
							</div>
						)}
						<button type="button" onClick={() => removeRow(row.id)} disabled={disabled}
							className="col-span-2 flex min-h-11 min-w-11 items-center justify-end gap-1 text-sm text-red-800 sm:col-span-1 sm:justify-center"
							aria-label={`Remove animal ${n}`}>
							<XMarkIcon className="h-5 w-5" /><span className="sm:hidden">Remove</span>
						</button>
					</div>
				);
			})}
		</div>
	);

	return (
		<div className="text-[#183D47]">
			<div className="mb-2 flex flex-wrap items-center justify-between gap-2">
				<span className="font-semibold">{showPerRowStatusVisibility ? "Animals" : "New animals"}</span>
				<div className="inline-flex items-center border border-gray-300 rounded-md">
					<button
						type="button"
						onClick={() => commitCount(String(rows.length - 1))}
						disabled={disabled || rows.length === 0}
						className="min-w-11 min-h-11 px-2 py-1 text-gray-500 hover:text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed rounded-l-md transition-colors"
						aria-label="Decrease count"
					>
						<MinusIcon className="h-4 w-4" />
					</button>
					<input
						type="text"
						aria-label="Number of animals"
						inputMode="numeric"
						value={countDraft ?? String(rows.length)}
						aria-invalid={!!countError}
						aria-describedby={countError ? countErrorId : undefined}
						ref={input => { input?.setCustomValidity(countError ?? ""); }}
						onChange={event => setCountDraft(event.target.value)}
						onBlur={() => {
							if (countDraft !== null) commitCount(countDraft);
						}}
						onKeyDown={event => {
							if (event.key === "Enter") {
								event.preventDefault();
								if (!countError) event.currentTarget.blur();
							} else if (event.key === "Escape") {
								event.preventDefault();
								setCountDraft(null);
							}
						}}
						onFocus={event => {
							if (!("ontouchstart" in window)) event.target.select();
						}}
						disabled={disabled}
						className="w-14 min-h-11 text-center text-base py-1 border-x border-gray-300 focus:outline-none focus:ring-1 focus:ring-[#183D47] disabled:bg-gray-100 disabled:cursor-not-allowed"
					/>
					<button
						type="button"
						onClick={() => commitCount(String(rows.length + 1))}
						disabled={disabled || !canAddMore}
						className="min-w-11 min-h-11 px-2 py-1 text-gray-500 hover:text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed rounded-r-md transition-colors"
						aria-label="Increase count"
					>
						<PlusIcon className="h-4 w-4" />
					</button>
				</div>
			</div>

			{countError && (
				<div className="mb-3 text-sm text-red-800">
					<p id={countErrorId} role="alert">{countError}</p>
					<button type="button" className="min-h-11 underline" onClick={() => setCountDraft(null)}>
						Keep current count ({rows.length})
					</button>
				</div>
			)}
			{sharedStage && (
				<fieldset disabled={disabled} className="min-w-0">
					<legend className="mb-1 text-sm">Shared life stage</legend>
					<div className="grid grid-cols-4 gap-1">
						{LIFE_STAGE_OPTIONS.map(o => (
							<button type="button" key={o.value} aria-pressed={sharedStage.value === o.value}
								className="min-h-11 rounded-lg border border-[#93AEAE] text-sm font-semibold aria-pressed:border-[#183D47] aria-pressed:bg-[#183D47] aria-pressed:text-white"
								onClick={() => sharedStage.change(o.value)}>{o.value ? o.label : "Unsure"}</button>
						))}
					</div>
				</fieldset>
			)}
			{rows.length > 0 && (sharedStage ? (
				<details className="mt-1">
					<summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">
						Individual details ({rows.length}){overrides > 0 && ` · ${overrides} custom ${overrides === 1 ? "stage" : "stages"}`}
					</summary>
					<p className="text-sm">A stage you choose here stays in place when the shared stage changes.</p>
					{individualRows}
				</details>
			) : individualRows)}

			{/* Add another (after all rows, only when at least one row exists) */}
			{!sharedStage && rows.length > 0 && (
				<div className="mt-3">
					{canAddMore ? (
						<button
							type="button"
							onClick={() => { setCountDraft(null); onAddRow(); }}
							disabled={disabled}
							className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-[#183D47] hover:underline transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
						>
							<PlusIcon className="h-4 w-4" />
							Add another
						</button>
					) : (
						<p className="text-sm text-gray-500">
							Maximum {maxRows} animals per bulk add.
						</p>
					)}
				</div>
			)}
		</div>
	);
}
