import { useQuery } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import { formatDateForDisplay } from "../../lib/metadataUtils";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";

export default function RequestOutcomes() {
	const { user, profile } = useProtectedAuth();
	const org = profile.organization_id;
	const outcomes = useQuery({
		queryKey: ["request-outcomes", user.id, org],
		refetchInterval: 30_000,
		refetchOnReconnect: "always",
		queryFn: async () => {
			const { data, error } = await supabase.from("foster_requests")
				.select("id,organization_id,foster_profile_id,status,resolved_at,automatic_resolution,animals!foster_requests_animal_id_fkey(name),animal_groups!foster_requests_group_id_fkey(name)")
				.eq("organization_id", org).eq("foster_profile_id", user.id)
				.in("status", ["approved", "denied"]).order("resolved_at", { ascending: false })
				.order("id", { ascending: false }).limit(5);
			if (error || !Array.isArray(data)) throw new Error("Request history unavailable.");
			return data.map(row => {
				if (row.foster_profile_id !== user.id || row.organization_id !== org ||
					!row.id || !row.resolved_at || !["approved", "denied"].includes(row.status)) {
					throw new Error("Could not verify request history.");
				}
				const target = (row.animals ?? row.animal_groups) as { name?: string } | null;
				return {
					id: row.id,
					name: target?.name?.trim() || "Foster request",
					when: formatDateForDisplay(row.resolved_at),
					result: row.status === "approved" ? "Approved" :
						row.automatic_resolution ? "Another home selected" : "Declined",
				};
			});
		},
	});
	if (outcomes.isPaused) return <p className="my-3 text-sm">Reconnect to check request history.</p>;
	if (outcomes.isError) return (
		<button className="my-2 min-h-11 text-sm underline" onClick={() => void outcomes.refetch()}>
			Couldn’t load request history. Retry
		</button>
	);
	if (!outcomes.data?.length) return null;
	return (
		<section className="my-5 text-[#183D47] [overflow-wrap:anywhere]">
			<h2 className="font-semibold">Recent request decisions</h2>
			<ul className="divide-y divide-[#D3DFDC] text-sm">
				{outcomes.data.map(row => (
					<li key={row.id} className="flex flex-wrap justify-between gap-x-4 py-2">
						<span><strong>{row.name}</strong> · {row.result}</span>
						<span className="text-gray-600">{row.when}</span>
					</li>
				))}
			</ul>
		</section>
	);
}
