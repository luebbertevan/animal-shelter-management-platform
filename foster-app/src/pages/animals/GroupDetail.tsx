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
import {
	approveFosterRequest,
	denyFosterRequest,
} from "../../lib/fosterRequestUtils";
import RequestApprovalDialog from "../../components/fosters/RequestApprovalDialog";
import RequestDenialDialog from "../../components/fosters/RequestDenialDialog";
import { isOffline } from "../../lib/errorUtils";
import { DETAIL_HEADER_BOTTOM } from "../../constants/detailPageLayout";
import {
	formatDateForDisplay,
	hasMeaningfulUpdate,
	formatFosterVisibility,
} from "../../lib/metadataUtils";
import { getGroupFosterVisibility } from "../../lib/groupUtils";
import { fetchFosterById } from "../../lib/fosterQueries";
import { getGroupPhotoPublicUrl, getThumbnailUrl } from "../../lib/photoUtils";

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

	// Coordinator request management state
	const [selectedRequest, setSelectedRequest] =
		useState<FosterRequestWithDetails | null>(null);
	const [isApprovalDialogOpen, setIsApprovalDialogOpen] = useState(false);
	const [isDenialDialogOpen, setIsDenialDialogOpen] = useState(false);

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
		enabled: !!group?.current_foster_id,
	});

	// Fetch pending request for this group (for fosters only)
	const requestStatus = useQuery<
		FosterRequest | null,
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
		retry: false,
	});
	const { refetch: refetchPendingRequest } = requestStatus;
	const verified = requestStatus.isSuccess && !requestStatus.isFetching && !requestStatus.isPaused;
	const pendingRequest = verified ? requestStatus.data : null;

	// Fetch all pending requests for this group (for coordinators)
	const {
		data: coordinatorPendingRequests = [],
		refetch: refetchCoordinatorPendingRequests,
	} = useQuery<FosterRequestWithDetails[], Error>({
		queryKey: [
			"coordinator-pending-requests-group",
			id,
			profile.organization_id,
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
		enabled: !!id && isCoordinator,
	});

	const photoUrls =
		group?.group_photos?.map((photo) =>
			getGroupPhotoPublicUrl(profile.organization_id, group.id, photo.url)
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

	// Check if foster can request this group
	const canRequest =
		!isCoordinator && verified &&
		(groupFosterVisibility === "available_now" || groupFosterVisibility === "available_future") &&
		!!group && animals.length === group.animal_ids.length &&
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

		await cancelFosterRequest(
			cancelTarget.request,
			user.id,
			profile.organization_id,
			message
		);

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

	// Handle approve request (coordinator)
	const handleApproveRequest = async (message: string) => {
		if (!selectedRequest) return;

		await approveFosterRequest(
			selectedRequest.id,
			profile.organization_id,
			user.id,
			message
		);

		// Invalidate queries
		await queryClient.invalidateQueries({
			queryKey: ["groups", user.id, profile.organization_id, id],
		});
		await queryClient.invalidateQueries({
			queryKey: ["group-animals", user.id, profile.organization_id],
		});
		await refetchCoordinatorPendingRequests();
		await queryClient.invalidateQueries({
			queryKey: ["fosters-needed-all-animals"],
		});
		await queryClient.invalidateQueries({
			queryKey: ["fosters-needed-groups"],
		});
		await queryClient.invalidateQueries({
			queryKey: ["org-pending-requests"],
		});
		await queryClient.invalidateQueries({
			queryKey: ["foster-requests"],
		});
	};

	// Handle deny request (coordinator)
	const handleDenyRequest = async (message: string) => {
		if (!selectedRequest) return;

		await denyFosterRequest(
			selectedRequest.id,
			profile.organization_id,
			user.id,
			message
		);

		// Invalidate queries
		await queryClient.invalidateQueries({
			queryKey: ["groups", user.id, profile.organization_id, id],
		});
		await queryClient.invalidateQueries({
			queryKey: ["group-animals", user.id, profile.organization_id],
		});
		await refetchCoordinatorPendingRequests();
		await queryClient.invalidateQueries({
			queryKey: ["fosters-needed-all-animals"],
		});
		await queryClient.invalidateQueries({
			queryKey: ["fosters-needed-groups"],
		});
		await queryClient.invalidateQueries({
			queryKey: ["org-pending-requests"],
		});
		await queryClient.invalidateQueries({
			queryKey: ["foster-requests"],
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
				queryKey: ["coordinator-pending-requests-group", id, profile.organization_id],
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
			<div className="min-h-screen p-4 bg-gray-50">
				<div className="max-w-4xl mx-auto">
					<div className="bg-white rounded-lg shadow-sm p-6">
						<LoadingSpinner message="Loading group details..." />
					</div>
				</div>
			</div>
		);
	}

	if (isError) {
		return (
			<div className="min-h-screen p-4 bg-gray-50">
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
			<div className="min-h-screen p-4 bg-gray-50">
				<div className="max-w-4xl mx-auto">
					<div className="bg-white rounded-lg shadow-sm p-6">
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
		<div className="min-h-screen p-4 bg-gray-50">
			<div className="max-w-4xl mx-auto">
				<div className="bg-white rounded-lg shadow-sm p-6">
					{isCoordinator && location.state?.placementWarning && (
						<p role="alert" className="mb-4 text-red-800">
							Group created. Assignment could not be confirmed. Check the current foster and chat before retrying.
						</p>
					)}
					<div className={DETAIL_HEADER_BOTTOM}>
						<div className="flex items-center justify-between mb-2">
							<h1 className="min-w-0 [overflow-wrap:anywhere] text-2xl font-bold text-gray-900">
								{group.name?.trim() || "Unnamed Group"}
							</h1>
							{isCoordinator && (
								<Link
									to={`/groups/${id}/edit`}
									className="px-4 py-2 border-2 border-pink-500 text-pink-600 rounded-md hover:bg-pink-50 focus:outline-none focus:ring-2 focus:ring-pink-500 focus:ring-offset-2 text-sm font-medium transition-colors"
								>
									Edit
								</Link>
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
								<span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-pink-100 text-pink-800">
									High Priority
								</span>
							)}
							{/* Requested Badge - for foster who has pending request */}
							{!isCoordinator && pendingRequest && (
								<button
									type="button"
									onClick={() => id && setCancelTarget({ id, request: pendingRequest.id })}
									className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-purple-100 text-purple-800 hover:bg-purple-200 transition-colors cursor-pointer"
								>
									Requested
								</button>
							)}
						</div>
					</div>

					{/* Coordinator placement + pending requests (always show for coordinators) */}
					{isCoordinator && (
							<div className="mb-6 space-y-3">
								{/* Current foster (only if assigned) */}
								{group.current_foster_id && (
									<div className="flex items-center justify-between">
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
													className="text-pink-600 hover:text-pink-700 hover:underline font-medium"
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
											className="px-3 py-1.5 border border-gray-300 text-gray-700 rounded text-sm font-medium hover:bg-gray-50 transition-colors"
										>
											Unassign
										</button>
									</div>
								)}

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
											className={`px-4 py-2 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500 focus:ring-offset-2 text-sm font-medium transition-colors ${
												(group.animal_ids?.length ?? 0) === 0
													? "bg-gray-300 text-gray-500 cursor-not-allowed"
													: "bg-pink-500 text-white hover:bg-pink-600"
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

								{coordinatorPendingRequests.length > 0 && (
									<div>
										<h3 className="text-sm font-medium text-gray-700 mb-2">
											Pending Requests (
											{coordinatorPendingRequests.length}
											)
										</h3>
										<ul className="space-y-2">
											{coordinatorPendingRequests.map(
												(request) => (
													<li
														key={request.id}
														className="flex items-center justify-between bg-white p-3 rounded border border-gray-200"
													>
														<div className="flex-1 min-w-0">
															<Link
																to={`/fosters/${request.foster_profile_id}`}
																className="text-pink-600 hover:text-pink-700 hover:underline font-medium"
															>
																{safeFosterLabel(
																	request.foster_name
																)}
															</Link>
															<p className="text-xs text-gray-500 mt-0.5">
																Requested{" "}
																{formatDateForDisplay(
																	request.created_at
																)}
															</p>
														</div>
														<div className="flex gap-2 ml-3">
															<button
																type="button"
																onClick={() => {
																	setSelectedRequest(
																		request
																	);
																	setIsApprovalDialogOpen(
																		true
																	);
																}}
																className="px-3 py-1.5 bg-green-500 text-white rounded text-sm font-medium hover:bg-green-600 transition-colors"
															>
																Accept
															</button>
															<button
																type="button"
																onClick={() => {
																	setSelectedRequest(
																		request
																	);
																	setIsDenialDialogOpen(
																		true
																	);
																}}
																className="px-3 py-1.5 bg-red-500 text-white rounded text-sm font-medium hover:bg-red-600 transition-colors"
															>
																Deny
															</button>
														</div>
													</li>
												)
											)}
										</ul>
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
									className="px-4 py-2 bg-pink-500 text-white rounded-md hover:bg-pink-600 focus:outline-none focus:ring-2 focus:ring-pink-500 focus:ring-offset-2 text-sm font-medium transition-colors"
								>
									Request to Foster
								</button>
							)}
							{pendingRequest && (
								<div className="p-3 bg-purple-50 border border-purple-200 rounded-md">
									<p className="text-sm text-purple-800">
										You have a pending request for this group.{" "}
										<button
											type="button"
											onClick={() => id && setCancelTarget({ id, request: pendingRequest.id })}
											className="font-medium underline hover:text-purple-900"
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

					{/* Photos */}
					{photoUrls.length > 0 && (
						<div className="mb-6">
							<label className="block text-sm font-medium text-gray-500 mb-2">
								Photos
							</label>
							<div className="flex flex-wrap gap-2">
								{photoUrls.map((url, index) => (
									<div
										key={index}
										className="relative group cursor-pointer"
										onClick={() => handlePhotoClick(index)}
									>
									<img
										src={getThumbnailUrl(url)}
										alt={`Group photo ${index + 1}`}
										loading="lazy"
										className="w-24 h-24 object-cover rounded border border-gray-300 hover:opacity-80 transition-opacity"
									/>
									</div>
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
					isOpen={!!cancelTarget && cancelTarget.id === id}
					onClose={() => setCancelTarget(null)}
					onConfirm={handleCancelRequest}
					animalOrGroupName={group.name || "Unnamed Group"}
				/>
			)}

			{/* Request Approval Dialog (coordinator) */}
			{selectedRequest && group && (
				<RequestApprovalDialog
					isOpen={isApprovalDialogOpen}
					onClose={() => {
						setIsApprovalDialogOpen(false);
						setSelectedRequest(null);
					}}
					onConfirm={handleApproveRequest}
					fosterName={selectedRequest.foster_name}
					animalOrGroupName={group.name || "Unnamed Group"}
				/>
			)}

			{/* Request Denial Dialog (coordinator) */}
			{selectedRequest && group && (
				<RequestDenialDialog
					isOpen={isDenialDialogOpen}
					onClose={() => {
						setIsDenialDialogOpen(false);
						setSelectedRequest(null);
					}}
					onConfirm={handleDenyRequest}
					fosterName={selectedRequest.foster_name}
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
