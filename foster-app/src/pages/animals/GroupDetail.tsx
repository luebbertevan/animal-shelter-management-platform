import RecordPhoto from "../../components/animals/RecordPhoto";
import { GroupListing } from "../../components/fosters/ListingDetails";
import FosterPreview from "../../components/fosters/FosterPreview";
import RequestStatus from "../../components/fosters/RequestStatus";
import { changeGroupPlacement, type PlacementReview } from "../../lib/groupPlacement";
import { useState, useMemo } from "react";
import { useParams, useLocation, Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import type { AnimalGroup, Animal, FosterRequest } from "../../types";
import LoadingSpinner from "../../components/ui/LoadingSpinner";
import PhotoLightbox from "../../components/messaging/PhotoLightbox";
import AnimalCard from "../../components/animals/AnimalCard";
import FieldDisplay from "../../components/animals/FieldDisplay";
import FosterSelector from "../../components/fosters/FosterSelector";
import AssignmentConfirmationDialog from "../../components/animals/AssignmentConfirmationDialog";
import FosterRequestDialog from "../../components/fosters/FosterRequestDialog";
import CancelRequestDialog from "../../components/fosters/CancelRequestDialog";
import { fetchGroupById } from "../../lib/groupQueries";
import { fetchAnimalsByIds } from "../../lib/animalQueries";
import UnassignmentDialog from "../../components/animals/UnassignmentDialog";
import type { AnimalStatus, FosterVisibility } from "../../types";
import {
	reviewRequestTarget, submitReviewedRequest, type RequestReview,
	cancelFosterRequest,
} from "../../lib/fosterRequestUtils";
import {
	fetchPendingRequestForGroup,
	fetchPendingRequestsForGroupWithDetails,
	type FosterRequestWithDetails,
} from "../../lib/fosterRequestQueries";
import RequestDecisions from "../../components/fosters/RequestDecisions";
import { isOffline } from "../../lib/errorUtils";
import { DETAIL_HEADER_BOTTOM } from "../../constants/detailPageLayout";
import {
	formatDateForDisplay,
	hasMeaningfulUpdate,
	formatFosterVisibility,
} from "../../lib/metadataUtils";
import { getGroupFosterVisibility } from "../../lib/groupUtils";
import { fetchFosterById } from "../../lib/fosterQueries";
import { groupPhotoKey } from "../../lib/photoUtils";

// Defensive label helper: sometimes cached data can be unexpectedly a profile object
// rather than a string. Rendering that object directly inside a <Link> crashes React.
function safeFosterLabel(value: unknown): string {
	if (typeof value === "string") return value || "Unknown";
	if (value && typeof value === "object") {
		const v = value as { full_name?: unknown; email?: unknown };
		if (typeof v.full_name === "string" && v.full_name.trim()) {
			return v.full_name;
		}
		if (typeof v.email === "string" && v.email.trim()) {
			return v.email;
		}
		return "Unknown";
	}
	return "Unknown";
}

export default function GroupDetail() {
	const { id } = useParams<{ id: string }>();
	const location = useLocation();
	const { user, profile, isCoordinator } = useProtectedAuth();
	const queryClient = useQueryClient();
	const [lightboxOpen, setLightboxOpen] = useState(false);
	const [lightboxIndex, setLightboxIndex] = useState(0);
	const [isFosterSelectorOpen, setIsFosterSelectorOpen] = useState(false);
	const [isConfirmationDialogOpen, setIsConfirmationDialogOpen] =
		useState(false);
	const [selectedFosterId, setSelectedFosterId] = useState<string | null>(
		null
	);
	const [selectedFosterName, setSelectedFosterName] = useState<string | null>(
		null
	);
	const [review, setReview] = useState<PlacementReview | null>(null);
	const [assignmentError, setAssignmentError] = useState<string | null>(null);

	// Foster request state
	const [requestDraft, setRequestDraft] = useState<RequestReview | null>(null);
	const [cancelTarget, setCancelTarget] = useState<{ id: string; request: string } | null>(null);

	// Unassignment state
	const [isUnassignmentDialogOpen, setIsUnassignmentDialogOpen] = useState(false);
	const [unassignmentError, setUnassignmentError] = useState<string | null>(null);

	// When assigning group and some animals have a different foster: show choice (assign animals to selected foster OR assign group to other foster)
	const [showAssignChoiceModal, setShowAssignChoiceModal] = useState(false);
	const [assignChoiceOtherFosterId, setAssignChoiceOtherFosterId] = useState<string | null>(null);

	// Other foster's name for the assign-choice modal
	const { data: assignChoiceOtherFosterName } = useQuery<string | null, Error>({
		queryKey: ["foster", assignChoiceOtherFosterId],
		queryFn: async () => {
			if (!assignChoiceOtherFosterId) return null;
			const foster = await fetchFosterById(
				assignChoiceOtherFosterId,
				profile.organization_id
			);
			return foster.full_name || foster.email || "Foster";
		},
		enabled: !!assignChoiceOtherFosterId && showAssignChoiceModal,
	});

	const {
		data: group,
		isLoading: isLoadingGroup,
		isError: isErrorGroup,
		error: groupError,
	} = useQuery<AnimalGroup, Error>({
		queryKey: ["groups", user.id, profile.organization_id, id],
		queryFn: async () => {
			if (!id) {
				throw new Error("Group ID is required");
			}
			return fetchGroupById(id, profile.organization_id);
		},
		enabled: !!id,
	});

	const {
		data: animals = [],
		isLoading: isLoadingAnimals,
		isError: isErrorAnimals,
	} = useQuery<Animal[], Error>({
		queryKey: [
			"group-animals",
			user.id,
			profile.organization_id,
			group?.animal_ids,
		],
		queryFn: async () => {
			if (!group?.animal_ids || group.animal_ids.length === 0) {
				return [];
			}
			return fetchAnimalsByIds(
				group.animal_ids,
				profile.organization_id,
				{
					fields: [
						"id",
						"name",
						"status",
						"sex_spay_neuter_status",
						"life_stage",
						"priority",
						"photos",
						"date_of_birth",
						"group_id",
						"foster_visibility",
						"current_foster_id",
						"updated_at",
					],
				}
			);
		},
		enabled: !!group && !!group.animal_ids,
	});

	// Fetch foster name if group has a current foster
	const { data: fosterName, isLoading: isLoadingFosterName } = useQuery<
		string | null,
		Error
	>({
		queryKey: ["foster", group?.current_foster_id],
		queryFn: async () => {
			if (!group?.current_foster_id) {
				return null;
			}
			try {
				const foster = await fetchFosterById(
					group.current_foster_id,
					profile.organization_id
				);
				return foster.full_name || foster.email || null;
			} catch (error) {
				console.error("Error fetching foster:", error);
				return null;
			}
		},
		enabled: isCoordinator && !!group?.current_foster_id,
	});

	// Fetch pending request for this group (for fosters only)
	const requestStatus = useQuery<
		Pick<FosterRequest, "id"> | null,
		Error
	>({
		queryKey: [
			"pending-request-group",
			id,
			user.id,
			profile.organization_id,
		],
		queryFn: async () => {
			if (!id || isCoordinator) {
				return null;
			}
			return fetchPendingRequestForGroup(
				id,
				user.id,
				profile.organization_id
			);
		},
		enabled: !!id && !isCoordinator,
		refetchOnReconnect: "always",
		refetchInterval: cancelTarget ? 30_000 : false,
		retry: false,
	});
	const { refetch: refetchPendingRequest } = requestStatus;
	const verified = requestStatus.isSuccess && !requestStatus.isFetching && !requestStatus.isPaused;
	const pendingRequest = verified ? requestStatus.data : null;

	// Fetch all pending requests for this group (for coordinators)
	const {
		data: coordinatorPendingRequests = [],
		refetch: retryReview,
		isFetching: checkingReview,
		isSuccess: reviewReady,
		isPaused: reviewPaused,
	} = useQuery<FosterRequestWithDetails[], Error>({
		queryKey: [
			"coordinator-pending-requests-group",
			user.id,
			profile.organization_id,
			id,
		],
		queryFn: async () => {
			if (!id || !isCoordinator) {
				return [];
			}
			return fetchPendingRequestsForGroupWithDetails(
				id,
				profile.organization_id
			);
		},
		retry: false,
		enabled: !!id && isCoordinator,
	});

	const photoUrls =
		group?.group_photos?.map((photo) =>
			groupPhotoKey(profile.organization_id, group.id, photo.url)
		) || [];

	// Compute group foster_visibility (should be same for all animals)
	const { sharedValue: groupFosterVisibility, hasConflict } = useMemo(
		() => getGroupFosterVisibility(animals),
		[animals]
	);

	// Handle photo click
	const handlePhotoClick = (index: number) => {
		setLightboxIndex(index);
		setLightboxOpen(true);
	};

	// Handle foster selection
	const handleFosterSelect = (fosterId: string, fosterName: string) => {
		setSelectedFosterId(fosterId);
		setSelectedFosterName(fosterName);
		setIsFosterSelectorOpen(false);
		setAssignmentError(null);

		// Enforce all animals assigned to same person: if some have a different foster, show choice modal
		const animalsWithOtherFoster = animals.filter(
			(a) => a.current_foster_id && a.current_foster_id !== fosterId
		);
		if (animalsWithOtherFoster.length > 0) {
			// Other foster = group's current foster, or the foster those animals have
			const otherFosterId =
				group?.current_foster_id ||
				animalsWithOtherFoster[0]?.current_foster_id ||
				null;
			setAssignChoiceOtherFosterId(otherFosterId);
			setShowAssignChoiceModal(true);
			return;
		}
		setIsConfirmationDialogOpen(true);
	};

	// Assign choice: user chose "Assign animal(s) to [selected foster]" — open assignment dialog
	const handleAssignChoiceAssignToSelected = () => {
		setShowAssignChoiceModal(false);
		setAssignChoiceOtherFosterId(null);
		setIsConfirmationDialogOpen(true);
	};

	// Assign choice: user chose "Assign group to [other foster]" — switch selection to other foster and open assignment dialog
	const handleAssignChoiceAssignToOther = () => {
		if (!assignChoiceOtherFosterId || !assignChoiceOtherFosterName) return;
		setSelectedFosterId(assignChoiceOtherFosterId);
		setSelectedFosterName(assignChoiceOtherFosterName);
		setShowAssignChoiceModal(false);
		setAssignChoiceOtherFosterId(null);
		setIsConfirmationDialogOpen(true);
	};

	// Handle assignment confirmation
	const handleAssignmentConfirm = async (
		message: string,
		includeTag: boolean,
		notifyFoster: boolean,
		newStatus?: AnimalStatus,
		newVisibility?: FosterVisibility
	) => {
		if (!selectedFosterId || !id || !review) {
			return;
		}

		setAssignmentError(null);

		try {
			await changeGroupPlacement({
				groupId: id,
				organizationId: profile.organization_id,
				expectedFoster: null,
				fosterId: selectedFosterId,
				status: newStatus ?? "in_foster",
				visibility: newVisibility ?? "not_visible",
				message, includeTag, notifyFoster,
				review,
			});

			await queryClient.invalidateQueries({
				queryKey: ["groups", user.id, profile.organization_id, id],
			});
			await queryClient.invalidateQueries({
				queryKey: ["animals", user.id, profile.organization_id],
			});
			await queryClient.invalidateQueries({
				queryKey: ["foster", selectedFosterId],
			});
			await queryClient.invalidateQueries({
				queryKey: ["group-animals", user.id, profile.organization_id],
			});

			await queryClient.invalidateQueries({ queryKey: ["fosters-needed-all-animals"] });
			await queryClient.invalidateQueries({ queryKey: ["fosters-needed-groups"] });
			setIsConfirmationDialogOpen(false);
			setSelectedFosterId(null);
			setSelectedFosterName(null);
		} catch (error) {
			setAssignmentError(
				error instanceof Error
					? error.message
					: "Failed to assign group. Please try again."
			);
		}
	};

	const isLoading = isLoadingGroup || isLoadingAnimals;
	const isError = isErrorGroup || isErrorAnimals;
	const error = groupError;

	// A roster change between the two reads must not substitute a different
	// animal or let a household offer against an incomplete group.
	const complete = !!group && animals.length === (group.animal_ids?.length ?? 0) &&
		new Set(animals.map(row => row.id)).size === animals.length &&
		animals.every(row => row.group_id === group.id && group.animal_ids.includes(row.id));
	// Check if foster can request this group
	const canRequest =
		!isCoordinator && verified &&
		(groupFosterVisibility === "available_now" || groupFosterVisibility === "available_future") &&
		complete && animals.length > 0 &&
		group?.current_foster_id !== user.id &&
		!pendingRequest;

	// Handle request confirmation
	const handleRequestConfirm = async (message: string) => {
		if (!requestDraft || requestDraft.origin !== id) throw new Error("Reopen this request.");
		await submitReviewedRequest(requestDraft, user.id, profile.organization_id, message);

		// Invalidate queries
		await queryClient.invalidateQueries({
			queryKey: ["groups", user.id, profile.organization_id, id],
		});
		await queryClient.invalidateQueries({
			queryKey: ["group-animals", user.id, profile.organization_id],
		});
		await refetchPendingRequest();
		await queryClient.invalidateQueries({ queryKey: ["pending-requests", user.id, profile.organization_id] });
		await queryClient.invalidateQueries({
			queryKey: ["fosters-needed-all-animals"],
		});
		await queryClient.invalidateQueries({
			queryKey: ["fosters-needed-groups"],
		});
	};

	// Handle cancel request
	const handleCancelRequest = async (message: string) => {
		if (!cancelTarget || cancelTarget.id !== id || cancelTarget.request !== pendingRequest?.id) {
			throw new Error("Request status changed. Close this dialog and check the latest request.");
		}

		try {
			await cancelFosterRequest(cancelTarget.request, user.id, profile.organization_id, message);
		} catch (error) {
			void refetchPendingRequest();
			throw error;
		}

		// Invalidate queries
		await queryClient.invalidateQueries({
			queryKey: ["groups", user.id, profile.organization_id, id],
		});
		await queryClient.invalidateQueries({
			queryKey: ["group-animals", user.id, profile.organization_id],
		});
		await refetchPendingRequest();
		await queryClient.invalidateQueries({ queryKey: ["pending-requests", user.id, profile.organization_id] });
		await queryClient.invalidateQueries({
			queryKey: ["fosters-needed-all-animals"],
		});
		await queryClient.invalidateQueries({
			queryKey: ["fosters-needed-groups"],
		});
	};

	// Handle unassignment (coordinator)
	const handleUnassign = async (
		newStatus: AnimalStatus,
		newVisibility: FosterVisibility,
		message: string,
		includeTag: boolean,
		notifyFoster: boolean
	) => {
		if (!id || !group?.current_foster_id || !review) return;

		setUnassignmentError(null);

		try {
			await changeGroupPlacement({
				groupId: id,
				organizationId: profile.organization_id,
				expectedFoster: review.group.current_foster_id ?? null,
				fosterId: null,
				status: newStatus,
				visibility: newVisibility,
				message, includeTag, notifyFoster,
				review,
			});
			void queryClient.invalidateQueries({
				queryKey: ["appointment-alerts", profile.organization_id, user.id],
			});

			// Invalidate queries
			await queryClient.invalidateQueries({
				queryKey: ["groups", user.id, profile.organization_id, id],
			});
			await queryClient.invalidateQueries({
				queryKey: ["group-animals", user.id, profile.organization_id],
			});
			await queryClient.invalidateQueries({
				queryKey: ["foster", group.current_foster_id],
			});
			// Invalidate each animal's detail query
			if (group.animal_ids) {
				for (const animalId of group.animal_ids) {
					await queryClient.invalidateQueries({
						queryKey: ["animals", user.id, profile.organization_id, animalId],
					});
				}
			}
			await queryClient.invalidateQueries({
				queryKey: ["fosters-needed-all-animals"],
			});
			await queryClient.invalidateQueries({
				queryKey: ["fosters-needed-groups"],
			});
			await queryClient.invalidateQueries({
				queryKey: ["coordinator-pending-requests-group", user.id, profile.organization_id, id],
			});
			await queryClient.invalidateQueries({
				queryKey: ["org-pending-requests"],
			});
			await queryClient.invalidateQueries({
				queryKey: ["foster-requests"],
			});

			// Close dialog
			setIsUnassignmentDialogOpen(false);
		} catch (error) {
			setUnassignmentError(
				error instanceof Error
					? error.message
					: "Failed to unassign group. Please try again."
			);
		}
	};

	if (isLoading) {
		return (
			<div className="min-h-screen bg-[#FCFAF6] p-3 sm:p-4">
				<div className="max-w-4xl mx-auto">
					<div className="rounded-xl border border-[#CCDBD8] bg-white p-3 sm:p-6">
						<LoadingSpinner message="Loading group details..." />
					</div>
				</div>
			</div>
		);
	}

	if (isError) {
		return (
			<div className="min-h-screen bg-[#FCFAF6] p-3 sm:p-4">
				<div className="max-w-4xl mx-auto">
					<div className="bg-white rounded-lg shadow-sm p-6 border border-red-200">
						<div className="text-red-700">
							<p className="font-medium mb-4">
								{error instanceof Error
									? error.message
									: "Unable to load group details. Please try again."}
							</p>
						</div>
					</div>
				</div>
			</div>
		);
	}

	if (!group) {
		return (
			<div className="min-h-screen bg-[#FCFAF6] p-3 sm:p-4">
				<div className="max-w-4xl mx-auto">
					<div className="rounded-xl border border-[#CCDBD8] bg-white p-3 sm:p-6">
						{isOffline() ? (
							<div className="text-red-700">
								<p className="font-medium mb-4">
									Unable to load group details.
								</p>
								<p className="text-sm mb-4">
									Unable to connect to the server. Please
									check your internet connection and try
									again.
								</p>
							</div>
						) : (
							<>
								<p className="text-gray-600 mb-4">
									Group not found.
								</p>
							</>
						)}
					</div>
				</div>

				{/* Photo Lightbox */}
				{photoUrls.length > 0 && (
					<PhotoLightbox
						key={`${lightboxIndex}-${lightboxOpen}`}
						photos={photoUrls}
						photoMetadata={[]}
						initialIndex={lightboxIndex}
						isOpen={lightboxOpen}
						onClose={() => setLightboxOpen(false)}
						showUploaderMetadata={isCoordinator}
						organizationId={profile.organization_id}
					/>
				)}
			</div>
		);
	}

	return (
		<div className="min-h-screen bg-[#FCFAF6] p-3 sm:p-4">
			<div className="max-w-4xl mx-auto">
				<div className="rounded-xl border border-[#CCDBD8] bg-white p-3 sm:p-6">
					{isCoordinator && location.state?.placementWarning && (
						<p role="alert" className="mb-4 text-red-800">
							Group created. Assignment could not be confirmed. Check the current foster and chat before retrying.
						</p>
					)}
					<div className={DETAIL_HEADER_BOTTOM}>
						<div className="flex flex-wrap items-center justify-between gap-2 mb-2">
							<h1 className="min-w-0 [overflow-wrap:anywhere] text-2xl font-bold text-[#183D47]">
								{group.name?.trim() || "Unnamed Group"}
							</h1>
							{isCoordinator && (
								<div className="flex flex-wrap items-center gap-2">
									<FosterPreview kind="group" id={group.id} />
									<Link
										to={`/groups/${id}/edit`}
										className="inline-flex min-h-11 items-center rounded-lg bg-[#183D47] px-4 text-sm font-semibold text-white hover:bg-[#285965]"
									>
										Edit
									</Link>
								</div>
							)}
						</div>
						<div className="flex flex-wrap items-center gap-2">
							{/* Visibility Badge (coordinator only) */}
							{isCoordinator &&
								groupFosterVisibility === "not_visible" && (
									<span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-gray-300 text-gray-800">
										Not Visible
									</span>
								)}
							{/* Priority Badge */}
							{group.priority && (
								<span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-[#FFE4C8] text-[#703606]">
									High Priority
								</span>
							)}
							{/* Requested Badge - for foster who has pending request */}
							{!isCoordinator && pendingRequest && (
								<button
									type="button"
									onClick={() => id && setCancelTarget({ id, request: pendingRequest.id })}
									aria-haspopup="dialog"
									title="Review or cancel request"
									className="inline-flex min-h-11 items-center rounded-lg bg-[#EDF5F2] px-3 text-sm font-semibold text-[#175A56] hover:bg-[#DCEEE8]"
								>
									Requested
								</button>
							)}
						</div>
					</div>

					{/* Coordinator placement + pending requests (always show for coordinators) */}
					{isCoordinator && (
							<div className="mb-6 space-y-3 [overflow-wrap:anywhere]">
								{/* Current foster (only if assigned) */}
								{group.current_foster_id && (
									<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#EDF5F2] px-3 py-2">
										<div className="text-sm">
											<span className="text-gray-500">
												Current foster:{" "}
											</span>
											{isLoadingFosterName ? (
												<span className="text-gray-400">
													Loading...
												</span>
											) : fosterName ? (
												<Link
													to={`/fosters/${group.current_foster_id}`}
													className="font-semibold text-[#175A56] underline underline-offset-2"
												>
													{safeFosterLabel(fosterName)}
												</Link>
											) : (
												<span className="text-gray-400">
													Unknown
												</span>
											)}
										</div>
										{/* Unassign button */}
										<button
											type="button"
											onClick={() => {
												setReview({ group, animals });
												setIsUnassignmentDialogOpen(true);
											}}
											className="min-h-11 rounded-lg border border-[#AAC4BF] px-3 text-sm font-semibold text-[#183D47] hover:bg-white"
										>
											Unassign
										</button>
									</div>
								)}

								<RequestDecisions
									key={JSON.stringify([user.id, profile.organization_id, id])}
									groupSize={group.animal_ids?.length ?? 0}
									name={group.name || "Unnamed Group"}
									rows={coordinatorPendingRequests}
									busy={checkingReview}
									ready={reviewReady && !reviewPaused}
									retry={() => void retryReview()}
								/>

								{/* Assign Foster Button (only if not assigned); disabled when group has no animals */}
								{!group.current_foster_id && (
									<div className="space-y-2">
										<button
											type="button"
											onClick={() => {
												const hasAnimals = (group.animal_ids?.length ?? 0) > 0;
												if (!hasAnimals) {
													setAssignmentError(
														"This group has no animals. Add animals to the group before assigning."
													);
													return;
												}
												setAssignmentError(null);
												setReview({ group, animals });
												setIsFosterSelectorOpen(true);
											}}
											className={`min-h-11 rounded-lg px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#183D47] ${
												(group.animal_ids?.length ?? 0) === 0
													? "bg-gray-300 text-gray-500 cursor-not-allowed"
													: coordinatorPendingRequests.length
														? "border border-[#9EB9B4] text-[#183D47] hover:bg-[#EDF5F2]"
														: "bg-[#183D47] text-white hover:bg-[#285965]"
											}`}
										>
											Assign Foster
										</button>

										{/* Assignment Error */}
										{assignmentError && (
											<div className="p-3 bg-red-50 border border-red-200 rounded-md">
												<p className="text-sm text-red-800">
													{assignmentError}
												</p>
											</div>
										)}
									</div>
								)}
							</div>
						)}

					{/* Foster Request Actions (foster only - moved to top) */}
					{!isCoordinator && (
						<div className="mb-6">
							<RequestStatus busy={requestStatus.isFetching} unavailable={requestStatus.isError || requestStatus.isPaused}
								retry={() => void refetchPendingRequest()} />
							{canRequest && (
								<button
									type="button"
									onClick={() => setRequestDraft(reviewRequestTarget(group, group.id))}
									className="min-h-11 rounded-lg bg-[#183D47] px-4 text-sm font-semibold text-white hover:bg-[#285965]"
								>
									Request to Foster
								</button>
							)}
							{pendingRequest && (
								<div className="px-3 py-1 bg-[#EDF5F2] rounded-lg">
									<p className="text-sm text-[#175A56]">
										You have a pending request for this group.{" "}
										<button
											type="button"
											onClick={() => id && setCancelTarget({ id, request: pendingRequest.id })}
											className="min-h-11 font-semibold underline underline-offset-4"
										>
											Cancel request
										</button>
									</p>
								</div>
							)}
							{group.current_foster_id === user.id && (
								<div className="p-3 bg-green-50 border border-green-200 rounded-md">
									<p className="text-sm text-green-800">
										This group is currently assigned to you.
									</p>
								</div>
							)}
						</div>
					)}

					{!isCoordinator ? (
						!complete ? <p role="alert">Group membership changed. Refresh to check the group.</p> : <>
							{hasConflict && <p role="alert">Availability varies. Check with the coordinator.</p>}
							<GroupListing group={group} org={profile.organization_id} openPhoto={handlePhotoClick}
								members={animals} visibility={groupFosterVisibility} />
						</>
					) : <>
						{/* Photos */}
						{photoUrls.length > 0 && (
							<div className="mb-6">
								<label className="block text-sm font-medium text-gray-500 mb-2">
									Photos
								</label>
								<div className="flex flex-wrap gap-2">
									{photoUrls.map((url, index) => (
										<button type="button" aria-label={`Open group photo ${index + 1}`}
											key={index}
											className="relative group cursor-pointer"
											onClick={() => handlePhotoClick(index)}
										>
										<RecordPhoto
											src={url}
											alt={`Group photo ${index + 1}`}
											loading="lazy"
											className="w-24 h-24 object-cover rounded border border-gray-300 hover:opacity-80 transition-opacity"
										/>
										</button>
									))}
								</div>
							</div>
						)}

						<div className="space-y-4 mb-6">
							{group.description && (
								<div>
									<label className="block text-sm font-medium text-gray-500 mb-1">
										Description
									</label>
									<p className="text-lg text-gray-900">
										{group.description}
									</p>
								</div>
							)}

							{/* Visibility on Fosters Needed page (label: first word capital) */}
							<FieldDisplay
								label="Visibility on Fosters Needed page"
								value={
									groupFosterVisibility
										? formatFosterVisibility(
												groupFosterVisibility
										  )
										: null
								}
							/>
							{hasConflict && (
								<div className="mt-2 p-3 bg-red-50 border border-red-200 rounded-md">
									<p className="text-sm text-red-800 font-medium">
										⚠️ Warning: Animals in this group have
										different visibility on Fosters Needed page
										values. This may indicate a data
										inconsistency.
									</p>
								</div>
							)}
						</div>

						{isLoadingAnimals && (
							<div className="mt-4">
								<LoadingSpinner message="Loading group members..." />
							</div>
						)}

						{isErrorAnimals && (
							<div className="mt-4 p-4 bg-red-50 border border-red-200 rounded-md">
								<p className="text-sm text-red-700">
									Failed to load group members. Please try
									refreshing the page.
								</p>
							</div>
						)}

						{!isLoadingAnimals &&
							!isErrorAnimals &&
							animals.length > 0 && (
								<div className="mt-6">
									<h2 className="text-lg font-semibold text-gray-900 mb-4">
										Animals in Group
									</h2>
									<div className="grid gap-1.5 grid-cols-1 min-[375px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
										{animals.map((animal) => (
											<AnimalCard
												key={animal.id}
												animal={{
													...animal,
													group_name: group.name,
												}}
												hideGroupIndicator={true}
												organizationId={profile.organization_id}
											/>
										))}
									</div>
								</div>
							)}

						{!isLoadingAnimals &&
							!isErrorAnimals &&
							animals.length === 0 &&
							(group.animal_ids?.length || 0) === 0 && (
								<div className="mt-6">
									<p className="text-gray-600">
										No animals in this group yet.
									</p>
								</div>
							)}
					</>}

					{/* Metadata Section (coordinators only) */}
					{isCoordinator && (
						<div className="pt-6 border-t border-gray-200 space-y-4 text-base">
							<div>
								<span className="text-gray-500">
									Created at:{" "}
								</span>
								<span className="text-gray-900">
									{formatDateForDisplay(group.created_at)}
								</span>
							</div>
							{hasMeaningfulUpdate(
								group.created_at,
								group.updated_at
							) && (
								<div>
									<span className="text-gray-500">
										Updated at:{" "}
									</span>
									<span className="text-gray-900">
										{formatDateForDisplay(
											group.updated_at!
										)}
									</span>
								</div>
							)}
						</div>
					)}
				</div>
			</div>

			{/* Photo Lightbox */}
			{photoUrls.length > 0 && (
				<PhotoLightbox
					key={`${lightboxIndex}-${lightboxOpen}`}
					photos={photoUrls}
					photoMetadata={group?.group_photos ?? []}
					initialIndex={lightboxIndex}
					isOpen={lightboxOpen}
					onClose={() => setLightboxOpen(false)}
					showUploaderMetadata={isCoordinator}
					organizationId={profile.organization_id}
				/>
			)}

			{/* Foster Selector */}
			<FosterSelector
				isOpen={isFosterSelectorOpen}
				onClose={() => setIsFosterSelectorOpen(false)}
				onSelect={handleFosterSelect}
				excludeFosterIds={
					group?.current_foster_id ? [group.current_foster_id] : []
				}
			/>

			{/* Assignment choice: some animals have different foster — choose who gets the group */}
			{showAssignChoiceModal &&
				selectedFosterId &&
				selectedFosterName &&
				assignChoiceOtherFosterId &&
				group && (
					<>
						<div
							className="fixed inset-0 z-40"
							style={{
								backgroundColor: "rgba(0, 0, 0, 0.65)",
								backdropFilter: "blur(4px)",
								WebkitBackdropFilter: "blur(4px)",
							}}
							onClick={() => {
								setShowAssignChoiceModal(false);
								setAssignChoiceOtherFosterId(null);
								setSelectedFosterId(null);
								setSelectedFosterName(null);
							}}
						/>
						<div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
							<div
								className="bg-white rounded-lg shadow-xl w-full max-w-md pointer-events-auto p-6"
								onClick={(e) => e.stopPropagation()}
							>
								<h3 className="text-lg font-semibold text-gray-900 mb-2">
									Animals assigned to different foster
								</h3>
								<p className="text-sm text-gray-600 mb-4">
									Some animals in this group are assigned to another foster. Assign
									the whole group to one foster so everyone matches.
								</p>
								<div className="flex flex-col gap-2">
									<button
										type="button"
										onClick={() => {
											setShowAssignChoiceModal(false);
											setAssignChoiceOtherFosterId(null);
											setSelectedFosterId(null);
											setSelectedFosterName(null);
										}}
										className="px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 text-sm font-medium"
									>
										Cancel
									</button>
									<button
										type="button"
										onClick={handleAssignChoiceAssignToSelected}
										className="px-4 py-2 bg-pink-500 text-white rounded-md hover:bg-pink-600 text-sm font-medium"
									>
										Assign {animals.filter((a) => a.current_foster_id !== selectedFosterId).length} animal(s) to {selectedFosterName}
									</button>
									{assignChoiceOtherFosterName && (
										<button
											type="button"
											onClick={handleAssignChoiceAssignToOther}
											className="px-4 py-2 bg-pink-500 text-white rounded-md hover:bg-pink-600 text-sm font-medium"
										>
											Assign group to {assignChoiceOtherFosterName}
										</button>
									)}
								</div>
							</div>
						</div>
					</>
				)}

			{/* Assignment Confirmation Dialog */}
			{selectedFosterId && selectedFosterName && group && (
				<AssignmentConfirmationDialog
					isOpen={isConfirmationDialogOpen}
					onClose={() => {
						setIsConfirmationDialogOpen(false);
						setSelectedFosterId(null);
						setSelectedFosterName(null);
						setAssignmentError(null);
					}}
					onConfirm={handleAssignmentConfirm}
					error={assignmentError}
					fosterName={selectedFosterName}
					animalOrGroupName={group.name || "Unnamed Group"}
					isGroup={true}
					animalCount={animals.length}
					groupAnimalNames={animals.map(
						(a) => a.name || "Unnamed animal"
					)}
				/>
			)}

			{/* Foster Request Dialog */}
			{requestDraft && requestDraft.origin === id && (
				<FosterRequestDialog
					isOpen
					onClose={() => setRequestDraft(null)}
					onConfirm={handleRequestConfirm}
					animalOrGroupName={requestDraft.name}
					isGroup
					animalCount={requestDraft.members.length}
				/>
			)}

			{/* Cancel Request Dialog */}
			{group && (
				<CancelRequestDialog
					key={cancelTarget?.request}
					isOpen={!!cancelTarget && cancelTarget.id === id}
					blocked={requestStatus.isFetching ? "checking" : !verified ? "unverified" :
						cancelTarget?.request !== pendingRequest?.id ? "changed" : undefined}
					onClose={() => setCancelTarget(null)}
					onConfirm={handleCancelRequest}
					animalOrGroupName={group.name || "Unnamed Group"}
				/>
			)}

			{/* Unassignment Dialog (coordinator) */}
			{group?.current_foster_id && fosterName && (
				<UnassignmentDialog
					isOpen={isUnassignmentDialogOpen}
					onClose={() => {
						setIsUnassignmentDialogOpen(false);
						setUnassignmentError(null);
					}}
					onConfirm={handleUnassign}
					error={unassignmentError}
					fosterName={fosterName}
					animalOrGroupName={group.name || "Unnamed Group"}
					isGroup={true}
					animalCount={animals.length}
					hasPendingRequests={coordinatorPendingRequests.length > 0}
					checkingRequests={!reviewReady || reviewPaused || checkingReview}
				/>
			)}

			{/* Unassignment Error Display */}
			{unassignmentError && !isUnassignmentDialogOpen && (
				<div className="fixed bottom-4 right-4 bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded z-50">
					<p className="text-sm">{unassignmentError}</p>
					<button
						type="button"
						onClick={() => setUnassignmentError(null)}
						className="absolute top-1 right-1 text-red-700 hover:text-red-900"
					>
						×
					</button>
				</div>
			)}
		</div>
	);
}
