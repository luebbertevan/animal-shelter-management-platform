import { fetchGroupById } from "../../lib/groupQueries";
import RequestStatus from "../../components/fosters/RequestStatus";
import { changeAnimalPlacement } from "../../lib/animalPlacement";
import { useState } from "react";
import { useParams, Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import type {
	Animal,
	SexSpayNeuterStatus,
	LifeStage,
	FosterRequest,
} from "../../types";
import LoadingSpinner from "../../components/ui/LoadingSpinner";
import FieldDisplay from "../../components/animals/FieldDisplay";
import PhotoLightbox from "../../components/messaging/PhotoLightbox";
import FosterSelector from "../../components/fosters/FosterSelector";
import AssignmentConfirmationDialog from "../../components/animals/AssignmentConfirmationDialog";
import FosterRequestDialog from "../../components/fosters/FosterRequestDialog";
import CancelRequestDialog from "../../components/fosters/CancelRequestDialog";
import { fetchAnimalById } from "../../lib/animalQueries";
import { fetchFosterById } from "../../lib/fosterQueries";
import UnassignmentDialog from "../../components/animals/UnassignmentDialog";
import type { AnimalStatus, FosterVisibility } from "../../types";
import {
	reviewRequestTarget, submitReviewedRequest, type RequestReview,
	cancelFosterRequest,
} from "../../lib/fosterRequestUtils";
import {
	fetchPendingRequestForAnimal, fetchPendingRequestForGroup,
	fetchPendingRequestsForAnimalWithDetails,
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
import { calculateAgeFromDOB } from "../../lib/ageUtils";
import { getAnimalPhotoPublicUrl, getThumbnailUrl } from "../../lib/photoUtils";
import {
	formatDateForDisplay,
	hasMeaningfulUpdate,
} from "../../lib/metadataUtils";
import FosterAdoptionEditorModal from "../../components/animals/FosterAdoptionEditorModal";
import { animalStatusLabel } from "../../lib/animalStatusOptions";
import { getFosterVisibilityBadge } from "../../lib/fosterVisibilityBadge";

// Helper function to format sex/spay-neuter status for display
function formatSexSpayNeuterStatus(status: SexSpayNeuterStatus): string {
	switch (status) {
		case "male":
			return "Male";
		case "female":
			return "Female";
		case "spayed_female":
			return "Spayed Female";
		case "neutered_male":
			return "Neutered Male";
		default:
			return status;
	}
}

// Helper function to format life stage for display
function formatLifeStage(lifeStage: LifeStage): string {
	switch (lifeStage) {
		case "kitten":
			return "Kitten";
		case "adult":
			return "Adult";
		case "senior":
			return "Senior";
		case "unknown":
			return "Unknown";
		default:
			return lifeStage;
	}
}

// Helper function to get status badge color
function getStatusBadgeColor(status: string): string {
	switch (status) {
		case "in_foster":
			return "bg-blue-100 text-blue-800";
		case "adopted":
			return "bg-green-100 text-green-800";
		case "medical_hold":
			return "bg-yellow-100 text-yellow-800";
		case "in_shelter":
			return "bg-gray-100 text-gray-800";
		case "transferring":
			return "bg-purple-100 text-purple-800";
		case "deceased":
		case "euthanized":
			return "bg-gray-200 text-gray-700";
		default:
			return "bg-gray-100 text-gray-800";
	}
}

// React renders a React element's children as-is; if we ever get a foster/profile
// object in a place where a string label is expected, this prevents a
// "Objects are not valid as a React child" crash.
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

// Helper function to format age for display
function formatAgeForDisplay(
	dateOfBirth: string | undefined | null
): string | null {
	// If DOB exists, calculate age from DOB
	if (dateOfBirth) {
		try {
			// Extract just the date part (YYYY-MM-DD) from ISO string if needed
			const dateOnly = dateOfBirth.split("T")[0];
			const age = calculateAgeFromDOB(dateOnly);
			if (!age) {
				return null;
			}
			const unitLabel =
				age.unit === "years"
					? "year"
					: age.unit === "months"
					? "month"
					: age.unit === "weeks"
					? "week"
					: "day";
			return `${age.value} ${unitLabel}${age.value !== 1 ? "s" : ""} old`;
		} catch {
			return null;
		}
	}

	return null;
}

export default function AnimalDetail() {
	const { id } = useParams<{ id: string }>();
	const { user, profile, isCoordinator } = useProtectedAuth();
	const queryClient = useQueryClient();
	const [isFosterAdoptionEditorOpen, setIsFosterAdoptionEditorOpen] = useState(false);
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
	const [review, setReview] = useState<Animal | null>(null);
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
	const [unassignBlockedError, setUnassignBlockedError] = useState<string | null>(null);

	// Group assignment dialog state
	const [isGroupAssignmentDialogOpen, setIsGroupAssignmentDialogOpen] = useState(false);

	const {
		data: animal,
		isLoading,
		isError,
		error,
	} = useQuery<Animal, Error>({
		queryKey: ["animals", user.id, profile.organization_id, id],
		queryFn: async () => {
			if (!id) {
				throw new Error("Animal ID is required");
			}
			return fetchAnimalById(id, profile.organization_id);
		},
		enabled: !!id,
	});

	// Fetch group name if animal is in a group
	const memberGroup = useQuery({
		queryKey: ["request-group", user.id, profile.organization_id, animal?.group_id],
		queryFn: () => fetchGroupById(animal!.group_id!, profile.organization_id),
		enabled: !!animal?.group_id,
		retry: false,
	});
	const groupName = memberGroup.data?.name;


	// Fetch foster name if animal has a current foster
	const { data: fosterName, isLoading: isLoadingFosterName } = useQuery<
		string | null,
		Error
	>({
		queryKey: ["foster", animal?.current_foster_id],
		queryFn: async () => {
			if (!animal?.current_foster_id) {
				return null;
			}
			try {
				const foster = await fetchFosterById(
					animal.current_foster_id,
					profile.organization_id
				);
				return foster.full_name || foster.email || null;
			} catch (error) {
				console.error("Error fetching foster:", error);
				return null;
			}
		},
		enabled: !!animal?.current_foster_id,
	});

	// Fetch pending request for this animal (for fosters only)
	const requestStatus = useQuery<
		FosterRequest | null,
		Error
	>({
		queryKey: [
			"pending-request-animal",
			id, animal?.group_id,
			user.id,
			profile.organization_id,
		],
		queryFn: async () => {
			if (!id || isCoordinator) {
				return null;
			}
			if (animal?.group_id) {
				return fetchPendingRequestForGroup(animal.group_id, user.id, profile.organization_id);
			}
			return fetchPendingRequestForAnimal(
				id,
				user.id,
				profile.organization_id
			);
		},
		enabled: !!id && !!animal && !isCoordinator,
		retry: false,
	});
	const { refetch: refetchPendingRequest } = requestStatus;
	const verified = requestStatus.isSuccess && !requestStatus.isFetching && !requestStatus.isPaused;
	const pendingRequest = verified ? requestStatus.data : null;

	// Fetch all pending requests for this animal (for coordinators)
	const {
		data: coordinatorPendingRequests = [],
		refetch: refetchCoordinatorPendingRequests,
	} = useQuery<FosterRequestWithDetails[], Error>({
		queryKey: [
			"coordinator-pending-requests-animal",
			id,
			profile.organization_id,
		],
		queryFn: async () => {
			if (!id || !isCoordinator) {
				return [];
			}
			// If animal is in a group, fetch group requests instead
			if (animal?.group_id) {
				return fetchPendingRequestsForGroupWithDetails(
					animal.group_id,
					profile.organization_id
				);
			}
			return fetchPendingRequestsForAnimalWithDetails(
				id,
				profile.organization_id
			);
		},
		enabled: !!id && isCoordinator && !!animal,
	});

	if (isLoading) {
		return (
			<div className="min-h-screen p-4 bg-gray-50">
				<div className="max-w-4xl mx-auto">
					<div className="bg-white rounded-lg shadow-sm p-6">
						<LoadingSpinner message="Loading animal details..." />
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
									: "Unable to load animal details. Please try again."}
							</p>
						</div>
					</div>
				</div>
			</div>
		);
	}

	if (!animal) {
		return (
			<div className="min-h-screen p-4 bg-gray-50">
				<div className="max-w-4xl mx-auto">
					<div className="bg-white rounded-lg shadow-sm p-6">
						{isOffline() ? (
							<div className="text-red-700">
								<p className="font-medium mb-4">
									Unable to load animal details.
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
									Animal not found.
								</p>
							</>
						)}
					</div>
				</div>
			</div>
		);
	}

	// Extract photo URLs for lightbox (normalize legacy filename/path values)
	const photoUrls =
		animal.photos?.map((photo) =>
			getAnimalPhotoPublicUrl(
				profile.organization_id,
				animal.id,
				photo.url
			)
		) || [];

	// Handle photo click
	const handlePhotoClick = (index: number) => {
		setLightboxIndex(index);
		setLightboxOpen(true);
	};

	// Calculate age for display
	// Note: age is calculated from DOB only (age_value and age_unit are not stored in Animal type)
	const ageDisplay = formatAgeForDisplay(animal.date_of_birth);
	const isAssignedToCurrentUser = animal.current_foster_id === user.id;
	const showAssignedTag = isAssignedToCurrentUser;
	const visibilityBadge = getFosterVisibilityBadge(animal.foster_visibility);
	const showVisibilityBadge = Boolean(
		visibilityBadge &&
			!(
				!isCoordinator &&
				pendingRequest &&
				animal.foster_visibility === "foster_pending"
			)
	);

	// Handle foster selection
	const handleFosterSelect = (fosterId: string, fosterName: string) => {
		setSelectedFosterId(fosterId);
		setSelectedFosterName(fosterName);
		setIsFosterSelectorOpen(false);
		setIsConfirmationDialogOpen(true);
		setAssignmentError(null);
	};

	// Handle assignment confirmation (status/visibility from dialog; defaults: In foster, Not visible)
	const handleAssignmentConfirm = async (
		message: string,
		includeTag: boolean,
		notifyFoster: boolean,
		newStatus?: AnimalStatus,
		newVisibility?: FosterVisibility
	) => {
		if (!selectedFosterId || !id || !review || review.id !== id || review.current_foster_id) {
			return;
		}

		setAssignmentError(null);

		try {
			await changeAnimalPlacement({
				review, organizationId: profile.organization_id, fosterId: selectedFosterId,
				message, includeTag, notifyFoster,
				status: newStatus ?? "in_foster",
				visibility: newVisibility ?? "not_visible",
			});
			await queryClient.invalidateQueries({ queryKey: ["fosters-needed-all-animals"] });

			// Invalidate queries to refresh data
			await queryClient.invalidateQueries({
				queryKey: ["animals", user.id, profile.organization_id, id],
			});
			await queryClient.invalidateQueries({
				queryKey: ["foster", selectedFosterId],
			});

			// Close dialog and reset state
			setIsConfirmationDialogOpen(false);
			setSelectedFosterId(null);
			setSelectedFosterName(null);
		} catch (error) {
			setAssignmentError(
				error instanceof Error
					? error.message
					: "Failed to assign animal. Please try again."
			);
		}
	};


	// Check if foster can request this animal
	const canRequest =
		!isCoordinator && verified &&
		(animal.foster_visibility === "available_now" || animal.foster_visibility === "available_future") &&
		animal.current_foster_id !== user.id && !pendingRequest &&
		(!animal.group_id || (memberGroup.isSuccess && memberGroup.data.animal_ids?.includes(animal.id)));

	const handleRequestClick = () => {
		const target = animal.group_id ? memberGroup.data : animal;
		if (target && canRequest) setRequestDraft(reviewRequestTarget(target, animal.id));
	};

	// Handle request confirmation
	const handleRequestConfirm = async (message: string) => {
		if (!requestDraft || requestDraft.origin !== id) throw new Error("Reopen this request.");
		await submitReviewedRequest(requestDraft, user.id, profile.organization_id, message);

		// Invalidate queries
		await queryClient.invalidateQueries({
			queryKey: ["animals", user.id, profile.organization_id, id],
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
			queryKey: ["animals", user.id, profile.organization_id, id],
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
			queryKey: ["animals", user.id, profile.organization_id, id],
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
			queryKey: ["animals", user.id, profile.organization_id, id],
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
		if (!id || !review?.current_foster_id || review.id !== id) return;

		setUnassignmentError(null);

		try {
			await changeAnimalPlacement({
				review, organizationId: profile.organization_id, fosterId: null,
				message, includeTag, notifyFoster,
				status: newStatus, visibility: newVisibility,
			});

			// Invalidate queries
			await queryClient.invalidateQueries({
				queryKey: ["animals", user.id, profile.organization_id, id],
			});
			await queryClient.invalidateQueries({
				queryKey: ["foster", review.current_foster_id],
			});
			await queryClient.invalidateQueries({
				queryKey: ["fosters-needed-all-animals"],
			});
			await queryClient.invalidateQueries({
				queryKey: ["fosters-needed-groups"],
			});
			await queryClient.invalidateQueries({
				queryKey: ["coordinator-pending-requests-animal", id, profile.organization_id],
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
					: "Failed to unassign. Please try again."
			);
		}
	};

	return (
		<div className="min-h-screen p-4 bg-gray-50">
			<div className="max-w-4xl mx-auto">
				<div className="bg-white rounded-lg shadow-sm p-6">
					<div className={DETAIL_HEADER_BOTTOM}>
						<div className="flex items-center justify-between mb-2">
							<h1 className="min-w-0 [overflow-wrap:anywhere] text-2xl font-bold text-gray-900">
								{animal.name?.trim() || "Unnamed Animal"}
							</h1>
							{isCoordinator && (
								<Link
									to={`/animals/${id}/edit`}
									className="px-4 py-2 border-2 border-pink-500 text-pink-600 rounded-md hover:bg-pink-50 focus:outline-none focus:ring-2 focus:ring-pink-500 focus:ring-offset-2 text-sm font-medium transition-colors"
								>
									Edit
								</Link>
							)}
						</div>
						<div className="flex flex-wrap items-center gap-2">
							{/* Status Badge */}
							{isCoordinator && animal.status && (
								<span
									className={`inline-flex items-center px-3 py-1 rounded-full text-sm font-medium whitespace-nowrap ${getStatusBadgeColor(
										animal.status
									)}`}
								>
									{animalStatusLabel(animal.status)}
								</span>
								)}
							{/* Visibility Badge (coordinator only) */}
							{isCoordinator &&
								animal.foster_visibility === "not_visible" && (
									<span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-gray-300 text-gray-800">
										Not Visible
									</span>
								)}
							{/* Assigned to You Badge */}
							{showAssignedTag && (
								<span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-pink-100 text-pink-800">
									Assigned to you
								</span>
							)}
							{/* Priority Badge */}
							{animal.priority && (
								<span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-pink-100 text-pink-800">
									High Priority
								</span>
							)}
							{/* Visibility on Fosters Needed Badge */}
							{showVisibilityBadge && visibilityBadge && (
								<span
									className={`inline-flex items-center px-3 py-1 rounded-full text-sm font-medium whitespace-nowrap ${visibilityBadge.className}`}
								>
									{visibilityBadge.text}
								</span>
							)}
							{/* Requested Badge - for foster who has pending request */}
							{!isCoordinator && pendingRequest && (
								<button
									type="button"
									onClick={() => id && setCancelTarget({ id, request: pendingRequest.id })}
									className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-purple-100 text-purple-800 hover:bg-purple-200 transition-colors cursor-pointer"
								>
									<span>Requested</span>
									<span
										aria-hidden="true"
										className="ml-1.5 text-xs leading-none"
									>
										×
									</span>
								</button>
							)}
						</div>
						{/* Group Indicator */}
					</div>

					{/* Coordinator placement + pending requests (always show for coordinators) */}
					{isCoordinator && (
							<div className="mb-6 space-y-3">
								{/* Current group (only if animal is in a group) */}
								{animal.group_id && (
									<div className="flex items-center justify-between">
										<div className="text-sm">
											<span className="text-gray-500">
												Current group:{" "}
											</span>
											<Link
												to={`/groups/${animal.group_id}`}
												className="text-pink-600 hover:text-pink-700 hover:underline font-medium"
											>
												{groupName || "View group"}
											</Link>
										</div>
									</div>
								)}

								{/* Current foster (only if assigned) */}
								{animal.current_foster_id && (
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
													to={`/fosters/${animal.current_foster_id}`}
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
										{/* Unassign button - when in a group, show error below instead of opening dialog */}
										<div className="space-y-2">
											<button
												type="button"
												onClick={() => {
													if (animal.group_id) {
														setUnassignBlockedError(
															"This animal is part of a group. Please manage assignments from the group detail page."
														);
														return;
													}
													setUnassignBlockedError(null);
													setReview(animal);
													setIsUnassignmentDialogOpen(true);
												}}
												className={`px-3 py-1.5 border border-gray-300 text-gray-700 rounded text-sm font-medium transition-colors ${
													animal.group_id
														? "opacity-50 cursor-not-allowed"
														: "hover:bg-gray-50"
												}`}
											>
												Unassign
											</button>
											{unassignBlockedError && (
												<div className="p-3 bg-red-50 border border-red-200 rounded-md">
													<p className="text-sm text-red-800">
														{unassignBlockedError}
													</p>
												</div>
											)}
										</div>
									</div>
								)}

								{/* Assign Foster Button - always show when not assigned, disabled if in a group */}
								{!animal.current_foster_id && (
									<div className="space-y-2">
										<button
											type="button"
											onClick={() => {
												if (animal.group_id) {
													setIsGroupAssignmentDialogOpen(true);
													return;
												}
												setReview(animal);
												setIsFosterSelectorOpen(true);
												setAssignmentError(null);
											}}
											className={`px-4 py-2 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500 focus:ring-offset-2 text-sm font-medium transition-colors ${
												animal.group_id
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

								{/* Pending requests list (only if there are requests) */}
								{coordinatorPendingRequests.length > 0 && (
									<div>
										{animal.group_id && (
											<p className="text-sm text-gray-600 mb-2">
												Requests for this animal are
												managed at the group level.{" "}
												<Link
													to={`/groups/${animal.group_id}`}
													className="text-pink-600 hover:text-pink-700 hover:underline font-medium"
												>
													View group
												</Link>
											</p>
										)}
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
																{safeFosterLabel(request.foster_name)}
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
						<div className="mb-6 space-y-3">
							<RequestStatus busy={requestStatus.isFetching} unavailable={requestStatus.isError || requestStatus.isPaused}
								retry={() => void refetchPendingRequest()} />
							{animal.group_id && (memberGroup.isError ||
								(memberGroup.isSuccess && !memberGroup.data.animal_ids?.includes(animal.id))) && (
								<p role="alert">Could not verify this animal’s group.{" "}
									<button className="underline" onClick={() => memberGroup.refetch()}>Retry group</button>
								</p>
							)}
							{canRequest && (
								<button
									type="button"
									onClick={handleRequestClick}
									className="px-4 py-2 bg-pink-500 text-white rounded-md hover:bg-pink-600 focus:outline-none focus:ring-2 focus:ring-pink-500 focus:ring-offset-2 text-sm font-medium transition-colors"
								>
									Request to Foster
								</button>
							)}
							{animal.current_foster_id === user.id && (
								<button
									type="button"
									onClick={() => setIsFosterAdoptionEditorOpen(true)}
									className="px-4 py-2 bg-pink-500 text-white rounded-md hover:bg-pink-600 focus:outline-none focus:ring-2 focus:ring-pink-500 focus:ring-offset-2 text-sm font-medium transition-colors"
								>
									Update Adoption Photos & Bio
								</button>
							)}
						</div>
					)}

					<div className="space-y-6">
						{/* Date of Birth and Age (next to each other) */}
						<div className="grid grid-cols-1 min-[375px]:grid-cols-2 gap-4">
							<FieldDisplay
								label="Date of Birth"
								value={
									animal.date_of_birth
										? new Date(
												animal.date_of_birth
										  ).toLocaleDateString()
										: null
								}
							/>
							<div>
								<label className="block text-sm font-medium text-gray-500 mb-1">
									Age
								</label>
								{ageDisplay ? (
									<p className="text-lg font-medium text-gray-900">
										{ageDisplay}
									</p>
								) : (
									<p className="text-lg font-medium text-gray-400 italic">
										Not provided
									</p>
								)}
							</div>
						</div>

						{/* Sex and Life Stage (next to each other) */}
						<div className="grid grid-cols-1 min-[375px]:grid-cols-2 gap-4">
							<FieldDisplay
								label="Sex"
								value={
									animal.sex_spay_neuter_status
										? formatSexSpayNeuterStatus(
												animal.sex_spay_neuter_status
										  )
										: null
								}
							/>
							<FieldDisplay
								label="Life Stage"
								value={
									animal.life_stage
										? formatLifeStage(animal.life_stage)
										: null
								}
							/>
						</div>

						{/* Photos */}
						<div>
							<label className="block text-sm font-medium text-gray-500 mb-2">
								Photos
							</label>
							{photoUrls.length > 0 ? (
								<div className="flex flex-wrap gap-2">
									{photoUrls.map((url, index) => (
										<div
											key={index}
											className="relative group"
										>
											<img
												src={getThumbnailUrl(url)}
												alt={`Photo ${index + 1}`}
												loading="lazy"
												className="w-20 h-20 object-cover rounded border border-gray-300 cursor-pointer hover:opacity-90 transition-opacity"
												onClick={() =>
													handlePhotoClick(index)
												}
											/>
										</div>
									))}
								</div>
							) : (
								<p className="text-lg font-medium text-gray-400 italic">
									Not provided
								</p>
							)}
						</div>

						{/* Primary Breed */}
						<FieldDisplay
							label="Primary Breed"
							value={animal.primary_breed || null}
						/>

						{/* Physical Characteristics */}
						<FieldDisplay
							label="Physical Characteristics"
							value={animal.physical_characteristics || null}
						/>

						{/* Medical Needs */}
						<FieldDisplay
							label="Medical Needs"
							value={animal.medical_needs || null}
						/>

						{/* Behavioral Needs */}
						<FieldDisplay
							label="Behavioral Needs"
							value={animal.behavioral_needs || null}
						/>

						{/* Adoption Bio */}
						<FieldDisplay
							label="Adoption Bio"
							value={animal.bio || null}
						/>

						{/* Metadata Section (coordinators only) */}
						{isCoordinator && (
							<div className="pt-6 border-t border-gray-200 space-y-4 text-base">
								<div>
									<span className="text-gray-500">
										Created at:{" "}
									</span>
									<span className="text-gray-900">
										{formatDateForDisplay(
											animal.created_at
										)}
									</span>
								</div>
								{hasMeaningfulUpdate(
									animal.created_at,
									animal.updated_at
								) && (
									<div>
										<span className="text-gray-500">
											Updated at:{" "}
										</span>
										<span className="text-gray-900">
											{formatDateForDisplay(
												animal.updated_at!
											)}
										</span>
									</div>
								)}
							</div>
						)}
					</div>
				</div>
			</div>

			{/* Photo Lightbox */}
			{photoUrls.length > 0 && (
				<PhotoLightbox
					key={`${lightboxIndex}-${lightboxOpen}`}
					photos={photoUrls}
					photoMetadata={animal.photos ?? []}
					initialIndex={lightboxIndex}
					isOpen={lightboxOpen}
					onClose={() => setLightboxOpen(false)}
					showUploaderMetadata={isCoordinator}
					organizationId={profile.organization_id}
				/>
			)}

			{/* Foster Adoption Editor Modal */}
			{isFosterAdoptionEditorOpen && !isCoordinator && animal.current_foster_id === user.id && (
				<FosterAdoptionEditorModal
					key={animal.id}
					version={animal.updated_at}
					onClose={() => setIsFosterAdoptionEditorOpen(false)}
					animalId={id || ""}
					organizationId={profile.organization_id}
					fosterProfileId={user.id}
					initialBio={animal.bio}
					initialPhotos={animal.photos ?? []}
					onSaved={() => {
						queryClient.invalidateQueries({
							queryKey: [
								"animals",
								user.id,
								profile.organization_id,
								id,
							],
						});
						queryClient.invalidateQueries({
							queryKey: ["fosters-needed-all-animals"],
						});
						queryClient.invalidateQueries({
							queryKey: ["fosters-needed-groups"],
						});
					}}
				/>
			)}

			{/* Foster Selector */}
			<FosterSelector
				isOpen={isFosterSelectorOpen}
				onClose={() => setIsFosterSelectorOpen(false)}
				onSelect={handleFosterSelect}
				excludeFosterIds={
					animal.current_foster_id
						? [animal.current_foster_id]
						: []
				}
			/>

			{/* Assignment Confirmation Dialog */}
			{selectedFosterId && selectedFosterName && (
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
					animalOrGroupName={animal.name || "Unnamed Animal"}
					isGroup={false}
				/>
			)}

			{/* Foster Request Dialog */}
			{requestDraft && requestDraft.origin === id && (
				<FosterRequestDialog
					isOpen
					onClose={() => setRequestDraft(null)}
					onConfirm={handleRequestConfirm}
					animalOrGroupName={requestDraft.name}
					isGroup={!!requestDraft.groupId}
					animalCount={requestDraft.members.length}
					groupConfirmation={requestDraft.groupId ? {
						groupId: requestDraft.groupId, groupName: requestDraft.name,
					} : undefined}
				/>
			)}

			{/* Cancel Request Dialog */}
			<CancelRequestDialog
				isOpen={!!cancelTarget && cancelTarget.id === id}
				onClose={() => setCancelTarget(null)}
				onConfirm={handleCancelRequest}
				animalOrGroupName={animal.group_id ? groupName || "this group" : animal.name || "Unnamed Animal"}
			/>

			{/* Request Approval Dialog (coordinator) */}
			{selectedRequest && (
				<RequestApprovalDialog
					isOpen={isApprovalDialogOpen}
					onClose={() => {
						setIsApprovalDialogOpen(false);
						setSelectedRequest(null);
					}}
					onConfirm={handleApproveRequest}
					fosterName={selectedRequest.foster_name}
					animalOrGroupName={animal.name || "Unnamed Animal"}
				/>
			)}

			{/* Request Denial Dialog (coordinator) */}
			{selectedRequest && (
				<RequestDenialDialog
					isOpen={isDenialDialogOpen}
					onClose={() => {
						setIsDenialDialogOpen(false);
						setSelectedRequest(null);
					}}
					onConfirm={handleDenyRequest}
					fosterName={selectedRequest.foster_name}
					animalOrGroupName={animal.name || "Unnamed Animal"}
				/>
			)}

			{/* Group Assignment Dialog */}
			{isGroupAssignmentDialogOpen && animal.group_id && (
				<>
					{/* Backdrop */}
					<div
						className="fixed inset-0 z-40"
						style={{
							backgroundColor: "rgba(0, 0, 0, 0.65)",
							backdropFilter: "blur(4px)",
							WebkitBackdropFilter: "blur(4px)",
						}}
						onClick={() => setIsGroupAssignmentDialogOpen(false)}
					/>

					{/* Dialog */}
					<div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
						<div
							className="bg-white rounded-lg shadow-xl w-full max-w-md pointer-events-auto"
							onClick={(e) => e.stopPropagation()}
						>
							{/* Header */}
							<div className="p-6 border-b border-gray-200">
								<h3 className="text-lg font-semibold text-gray-900">
									Animal is in a Group
								</h3>
							</div>

							{/* Content */}
							<div className="p-6">
								<p className="text-sm text-gray-700 mb-6">
									This animal is part of a group. Please manage
									assignments from the group detail page.
								</p>

								{/* Footer */}
								<div className="flex justify-end gap-3">
									<button
										type="button"
										onClick={() =>
											setIsGroupAssignmentDialogOpen(false)
										}
										className="px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-gray-500 focus:ring-offset-2 text-sm font-medium transition-colors"
									>
										Cancel
									</button>
									<Link
										to={`/groups/${animal.group_id}`}
										onClick={() =>
											setIsGroupAssignmentDialogOpen(false)
										}
										className="px-4 py-2 bg-pink-500 text-white rounded-md hover:bg-pink-600 focus:outline-none focus:ring-2 focus:ring-pink-500 focus:ring-offset-2 text-sm font-medium transition-colors"
									>
										Go to Group Page
									</Link>
								</div>
							</div>
						</div>
					</div>
				</>
			)}

			{/* Unassignment Dialog (coordinator) */}
			{animal.current_foster_id && fosterName && (
				<UnassignmentDialog
					isOpen={isUnassignmentDialogOpen}
					onClose={() => {
						setIsUnassignmentDialogOpen(false);
						setUnassignmentError(null);
						setUnassignBlockedError(null);
					}}
					onConfirm={handleUnassign}
					error={unassignmentError}
					fosterName={fosterName}
					animalOrGroupName={animal.name || "Unnamed Animal"}
					isGroup={false}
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
