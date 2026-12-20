import { capacitySummary, type Capacity } from "../../lib/householdCapacity";

const date = new Intl.DateTimeFormat("en-US", {
	month: "short", day: "numeric", year: "numeric", timeZone: "America/Denver",
});

export default function CapacityNote({ row, offer = false, detail = false }: {
	row?: Capacity; offer?: boolean; detail?: boolean;
}) {
	const { label, uncertain } = capacitySummary(row);
	const confirmed = row && (row.availability || row.spaces !== null || row.care);
	return (
		<span className="mt-1 block text-sm leading-5 text-[#183D47] [overflow-wrap:anywhere]">
			{offer && (uncertain || row?.availability !== "open" || row.spaces === 0) && (
				<span className="block font-semibold">Offered for this placement</span>
			)}
			<span className={uncertain ? "text-[#73512D]" : "font-medium"}>{label}</span>
			{row && confirmed && <>
				<span className="block text-xs text-slate-600">Confirmed {date.format(Date.parse(row.confirmed_at))}</span>
				{detail && row.care && <span className="block">{uncertain ? "Previous preferences" : "Care"} · {row.care}</span>}
			</>}
		</span>
	);
}
