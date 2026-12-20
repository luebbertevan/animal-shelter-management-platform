import MyCapacity from "../components/dashboard/MyCapacity";
import RequestOutcomes from "../components/dashboard/RequestOutcomes";
import FosterContact from "../components/dashboard/FosterContact";
import LogoutButton from "../components/LogoutButton";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "../lib/supabase";
import { useProtectedAuth } from "../hooks/useProtectedAuth";
import FosterUsPreview from "../components/dashboard/FosterUsPreview";
import LoadingSpinner from "../components/ui/LoadingSpinner";
import AnimalCard from "../components/animals/AnimalCard";
import GroupCard from "../components/animals/GroupCard";
import { fetchAnimals } from "../lib/animalQueries";
import CurrentPlacements from "../components/dashboard/CurrentPlacements";
import {
	fetchMyPendingRequests,
	fetchOrgPendingRequests,
	type FosterRequestWithDetails,
} from "../lib/fosterRequestQueries";
import { formatDateForDisplay } from "../lib/metadataUtils";
import { Link } from "react-router-dom";
import {
	getAnimalPhotoPublicUrl,
	getGroupPhotoPublicUrl,
	getThumbnailUrl,
} from "../lib/photoUtils";
import type {
	Animal,
	AnimalGroup,
	LifeStage,
	PhotoMetadata,
	FosterRequest,
} from "../types";

export default function Dashboard() {
	const { user, profile, isCoordinator, isFoster } = useProtectedAuth();

	// Fetch all animals to get photos and life_stage for GroupCard
	const { data: allAnimalsData = [] } = useQuery({
		queryKey: ["allAnimals", user.id, profile.organization_id],
		queryFn: () => {
			return fetchAnimals(profile.organization_id, {
				fields: ["id", "photos", "life_stage"],
			});
		},
	});

	// Create a map of animal data (photos + life_stage) for GroupCard
	const animalDataMap = useMemo(() => {
		const map = new Map<
			string,
			{ photos?: PhotoMetadata[]; life_stage?: LifeStage }
		>();
		allAnimalsData.forEach((animal) => {
			map.set(animal.id, {
				photos: animal.photos,
				life_stage: animal.life_stage,
			});
		});
		return map;
	}, [allAnimalsData]);

	// Fetch pending requests for this foster (fosters only)
	const {
		data: pendingRequests = [],
		isLoading: isLoadingPendingRequests,
		isSuccess: requestsReady,
	} = useQuery<FosterRequest[], Error>({
		queryKey: ["pending-requests", user.id, profile.organization_id],
		queryFn: () => fetchMyPendingRequests(user.id, profile.organization_id),
		enabled: isFoster,
		retry: false,
	});

	// Fetch org-wide pending requests for coordinators
	const {
		data: orgPendingRequests = [],
		isLoading: isLoadingOrgPendingRequests,
		isError: orgRequestsFailed,
		isPaused: orgRequestsPaused,
		refetch: retryOrgRequests,
	} = useQuery<FosterRequestWithDetails[], Error>({
		queryKey: ["org-pending-requests", user.id, profile.organization_id],
		queryFn: () =>
			fetchOrgPendingRequests(profile.organization_id, {
				limit: 5,
				sortDirection: "desc",
			}),
		enabled: isCoordinator,
		retry: false,
	});

	// Derive pending animal and group IDs
	const pendingAnimalIds = useMemo(
		() =>
			pendingRequests
				.map((r) => r.animal_id)
				.filter((id): id is string => !!id),
		[pendingRequests]
	);

	const pendingGroupIds = useMemo(
		() =>
			pendingRequests
				.map((r) => r.group_id)
				.filter((id): id is string => !!id),
		[pendingRequests]
	);

	// Fetch animals for pending requests
	const { data: pendingAnimals = [] } = useQuery<Animal[], Error>({
		queryKey: [
			"pending-animals",
			user.id,
			profile.organization_id,
			pendingAnimalIds,
		],
		queryFn: async () => {
			if (pendingAnimalIds.length === 0) return [];
			const { data, error } = await supabase
				.from("animals")
				.select(
					"id, name, status, sex_spay_neuter_status, priority, group_id, photos, date_of_birth"
				)
				.in("id", pendingAnimalIds)
				.eq("organization_id", profile.organization_id);

			if (error) {
				throw error;
			}

			return (data as Animal[]) || [];
		},
		enabled: pendingAnimalIds.length > 0,
	});

	// Fetch groups for pending requests
	const { data: pendingGroups = [] } = useQuery<AnimalGroup[], Error>({
		queryKey: [
			"pending-groups",
			user.id,
			profile.organization_id,
			pendingGroupIds,
		],
		queryFn: async () => {
			if (pendingGroupIds.length === 0) return [];
			const { data, error } = await supabase
				.from("animal_groups")
				.select(
					"id, name, description, animal_ids, priority, group_photos"
				)
				.in("id", pendingGroupIds)
				.eq("organization_id", profile.organization_id);

			if (error) {
				throw error;
			}

			return (data as AnimalGroup[]) || [];
		},
		enabled: pendingGroupIds.length > 0,
	});

	// Pending requests section visibility (fosters)
	const hasPendingItems =
		pendingAnimals.length > 0 || pendingGroups.length > 0;
	const showPendingSection =
		isFoster && (isLoadingPendingRequests || (requestsReady && hasPendingItems));

	// Coordinator org pending requests section visibility
	const hasOrgPendingRequests = orgPendingRequests.length > 0;
	const showOrgPendingSection =
		isCoordinator && (isLoadingOrgPendingRequests || orgRequestsFailed || orgRequestsPaused || hasOrgPendingRequests);

	return (
		<div className="min-h-screen bg-[#FCFAF6] text-[#183D47]">
			<div className="mx-auto max-w-5xl px-4 pb-4">
				<header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-4">
					<h1 className="min-w-0 border-l-4 border-[#EAA977] pl-3 text-lg font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-2xl">
						{profile.organization_name || "Fosty"}
					</h1>
					{isCoordinator && (
						<nav aria-label="Intake" className="flex flex-wrap gap-2 text-sm font-semibold">
							<Link className="inline-flex min-h-11 items-center rounded-lg bg-[#183D47] px-3 text-white" to="/animals/new">Add animal</Link>
							<Link className="inline-flex min-h-11 items-center rounded-lg border border-[#96B1AE] bg-white px-3" to="/groups/new">Add group</Link>
						</nav>
					)}
				</header>
				{isFoster && <MyCapacity key={user.id + profile.organization_id} />}
				<FosterUsPreview />

				{/* Coordinator Pending Foster Requests Section */}
				{showOrgPendingSection && (
					<div className="mb-6 rounded-xl border border-[#D3DFDC] bg-white px-3 py-2 sm:px-5">
						<div className="flex items-center justify-between gap-2">
							<h2 className="text-base font-semibold text-[#183D47] sm:text-lg">
								Pending Foster Requests
							</h2>
							<Link
								to="/foster-requests"
								className="inline-flex min-h-11 shrink-0 items-center text-sm font-medium underline underline-offset-4"
							>
								View All
							</Link>
						</div>
						{orgRequestsFailed || orgRequestsPaused ? (
							<div role="alert" className="text-sm text-amber-900">
								Pending requests could not be verified.
								<button type="button" className="block min-h-11 underline" onClick={() => void retryOrgRequests()}>
									Retry pending requests
								</button>
							</div>
						) : isLoadingOrgPendingRequests ? (
							<LoadingSpinner message="Loading pending requests..." />
						) : (
							<ul className="divide-y divide-[#D3DFDC]">
								{orgPendingRequests.map((request) => {
									const entityName =
										request.animal?.name ||
										request.group?.name ||
										"Unnamed";
									if (!request.group && !request.animal) {
										return <li key={request.id}>Placement details unavailable. Open the request queue to review.</li>;
									}
									const isGroup = !!request.group;
									const entityLink = isGroup
										? `/groups/${request.group?.id}`
										: `/animals/${request.animal?.id}`;

									// Photo selection:
									// 1. If this is an animal request, use the animal's first photo.
									// 2. If this is a group request, prefer the group's first photo.
									// 3. If the group has no group photos, fall back to the first animal
									//    in the group that has a photo (using animalDataMap).
									let photo: string | undefined;

									if (request.animal?.photos?.length) {
										const raw =
											request.animal.photos[0]?.url || undefined;
										photo =
											raw &&
											getAnimalPhotoPublicUrl(
												profile.organization_id,
												request.animal.id,
												raw
											);
									} else if (request.group) {
										if (
											request.group.group_photos &&
											request.group.group_photos.length > 0
										) {
											const raw =
												request.group.group_photos[0]
													?.url || undefined;
											photo =
												raw &&
												getGroupPhotoPublicUrl(
													profile.organization_id,
													request.group.id,
													raw
												);
										} else if (
											request.group.animal_ids &&
											request.group.animal_ids.length > 0
										) {
											for (const animalId of request.group
												.animal_ids) {
												const animalData =
													animalDataMap.get(animalId);
												const animalPhotoUrl =
													animalData?.photos &&
													animalData.photos.length > 0
														? animalData.photos[0]
																.url
														: undefined;
												if (animalPhotoUrl) {
													photo = getAnimalPhotoPublicUrl(
														profile.organization_id,
														animalId,
														animalPhotoUrl
													);
													break;
												}
											}
										}
									}

									return (
										<li
											key={request.id}
											className="flex items-center gap-3 py-3 hover:bg-[#FCFAF6] transition-colors"
										>
											{/* Photo */}
											<Link
												to={entityLink}
												className="flex-shrink-0"
											>
												{photo ? (
													<img
														src={getThumbnailUrl(photo)}
														alt={entityName}
														loading="lazy"
														className="w-12 h-12 rounded-md object-cover"
													/>
												) : (
													<div className="w-12 h-12 rounded-md bg-[#FCE4CA] flex items-center justify-center text-center text-[#70452D] text-xs">
														No photo
													</div>
												)}
											</Link>

											{/* Details */}
											<div className="flex-1 min-w-0">
												<Link
													to={entityLink}
													className="text-sm font-medium text-gray-900 [overflow-wrap:anywhere] block"
												>
													{entityName}
												</Link>
												<div className="flex flex-wrap items-center gap-x-2 text-xs text-gray-600 [overflow-wrap:anywhere]">
													<Link
														to={`/fosters/${request.foster_profile_id}`}
														className="text-[#183D47] underline underline-offset-2"
													>
														{request.foster_name}
													</Link>
													<span>•</span>
													<span>
														{formatDateForDisplay(
															request.created_at
														)}
													</span>
												</div>
											</div>

											{/* View action */}
											<Link
												to={entityLink}
												className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center text-sm font-semibold underline"
											>
												View
											</Link>
										</li>
									);
								})}
							</ul>
						)}
					</div>
				)}

				{showPendingSection && (
					<div className="mb-4">
						<h2 className="text-base font-semibold text-[#183D47] sm:text-lg mb-4">
							Pending Requests
						</h2>
						{isLoadingPendingRequests ? (
							<LoadingSpinner message="Loading pending requests..." />
						) : (
							<div className="grid gap-1.5 grid-cols-1 min-[375px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
								{pendingGroups.map((group) => (
									<GroupCard
										key={group.id}
										group={group}
										animalData={animalDataMap}
										organizationId={profile.organization_id}
									/>
								))}
								{pendingAnimals.map((animal) => (
									<AnimalCard
										key={animal.id}
										animal={animal}
										organizationId={profile.organization_id}
									/>
								))}
							</div>
						)}
					</div>
				)}

				<CurrentPlacements />
				{isFoster && <RequestOutcomes />}

				{isFoster && (
					<FosterContact key={user.id + profile.organization_id} id={user.id} org={profile.organization_id} />
				)}

				<div className="mt-8 pb-4 text-center break-words">
					<p className="text-sm text-gray-600">
						Signed in as {user.email}{" "}
						<LogoutButton />
					</p>
				</div>
			</div>
		</div>
	);
}
