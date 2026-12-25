import { useState, useRef, useLayoutEffect } from "react";
import type { FormEvent } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { animalReview } from "../../lib/animalUtils";
import { saveRecord } from "../../lib/recordLifecycle";
import { useIntakeSignal } from "../../hooks/useIntakeSignal";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { useAnimalForm } from "../../hooks/useAnimalForm";
import { useAnimalFormSuggestionQueries } from "../../hooks/useAnimalFormSuggestionQueries";
import LoadingSpinner from "../../components/ui/LoadingSpinner";
import ErrorMessage from "../../components/ui/ErrorMessage";
import AnimalForm from "../../components/animals/AnimalForm";
import AnimalFormPageHeader from "../../components/animals/AnimalFormPageHeader";
import AnimalSelector from "../../components/animals/AnimalSelector";
import Button from "../../components/ui/Button";
import ConfirmModal from "../../components/ui/ConfirmModal";
import { getErrorMessage, checkOfflineAndThrow } from "../../lib/errorUtils";
import { fetchAnimalById, fetchAnimalsByIds } from "../../lib/animalQueries";
import { fetchGroupById } from "../../lib/groupQueries";
import { fetchFosterById } from "../../lib/fosterQueries";
import {
	formatFosterVisibility,
	isDeceasedOrEuthanized,
} from "../../lib/metadataUtils";
import { wouldFosterVisibilityChangeConflict } from "../../lib/groupUtils";
import { calculateDOBFromAge } from "../../lib/ageUtils";
import { uploadAnimalPhoto } from "../../lib/photoUtils";
import { animalToFormState } from "../../lib/animalFormUtils";
import { animalStatusDropdownOptionsWithTerminal } from "../../lib/animalStatusOptions";
import type { PhotoMetadata, Animal } from "../../types";
import {
	ANIMAL_FORM_LIFE_STAGE_OPTIONS,
	ANIMAL_FORM_SEX_SPAY_NEUTER_OPTIONS,
} from "../../lib/animalFormOptions";

export default function EditAnimal() {
	const { id } = useParams<{ id: string }>();
	return <Editor key={id} id={id} />;
}

function Editor({ id }: { id: string | undefined }) {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const fromRoster = useLocation().state?.rosterEdit === id;
	useLayoutEffect(() => {
		if (fromRoster) window.scrollTo(0, 0);
	}, [fromRoster]);
	const { user, profile, isCoordinator } = useProtectedAuth();

	// Keep one snapshot for the life of this form, including confirmation dialogs.
	const [reviewId] = useState(() => crypto.randomUUID());
	const uploads = useRef(new Map<File, PhotoMetadata>());
	const getSignal = useIntakeSignal();
	const {
		data: review,
		isLoading: isLoadingAnimal,
		isError: isErrorAnimal,
		error: animalError,
	} = useQuery({
		queryKey: ["animal-review", user.id, profile.organization_id, id, reviewId],
		staleTime: Infinity,
		gcTime: 0,
		queryFn: async () => {
			if (!id) {
				throw new Error("Animal ID is required");
			}
			const animal = await fetchAnimalById(id, profile.organization_id);
			const group = animal.group_id ? await fetchGroupById(animal.group_id, profile.organization_id) : null;
			const members = group ? await fetchAnimalsByIds(group.animal_ids, profile.organization_id,
				{ fields: ["id", "updated_at", "foster_visibility"] }) : [];
			const snapshot = animalReview(animal, group && { ...group, reviewed: members });
			return { animal, group, members, snapshot };
		},
		enabled: !!id && isCoordinator,
	});

	const animal = review?.animal;
	const group = review?.group;
	const groupAnimals = review?.members ?? [];

	// Use the form hook with existing animal data (must be before early return)
	const {
		formState,
		setName,
		setStatus,
		setFosterVisibility,
		setSexSpayNeuterStatus,
		setLifeStage,
		setPrimaryBreed,
		setPhysicalCharacteristics,
		setMedicalNeeds,
		setBehavioralNeeds,
		setBio,
		setPriority,
		handleDOBChange,
		handleDOBBlur,
		handleAgeValueChange,
		handleAgeValueBlur,
		handleAgeUnitChange,
		getTodayDateString,
		validateForm,
		errors,
	} = useAnimalForm({ initialAnimal: animal || null });

	const [loading, setLoading] = useState(false);
	const [submitError, setSubmitError] = useState<string | null>(null);

	const [selectedPhotos, setSelectedPhotos] = useState<File[]>([]);
	const [uploadingPhotos, setUploadingPhotos] = useState(false);
	const [photoUploadError, setPhotoUploadError] = useState<string | null>(
		null
	);
	const [photosToDelete, setPhotosToDelete] = useState<string[]>([]);
	const [deleting, setDeleting] = useState(false);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

	// Group conflict modal state (visibility)
	const [showGroupConflictModal, setShowGroupConflictModal] = useState(false);

	// Group status modal (apply status to group or only this animal)
	const [showGroupStatusModal, setShowGroupStatusModal] = useState(false);
	// When true, show visibility modal after user chooses an option in status modal (both status and visibility changed)
	const [pendingVisibilityModalAfterStatus, setPendingVisibilityModalAfterStatus] =
		useState(false);
	// Staged status choice: true = change all, false = only this animal, null = not from status flow (visibility-only)
	// Form is not submitted until all modals are answered; cancel on visibility modal = no submit
	const [stagedApplyStatusToAll, setStagedApplyStatusToAll] = useState<
		boolean | null
	>(null);

	// Copy from Animal state
	const [isAnimalSelectorOpen, setIsAnimalSelectorOpen] = useState(false);
	const [copiedFromAnimalName, setCopiedFromAnimalName] = useState<
		string | null
	>(null);

	// Confirmation when saving as deceased/euthanized (removal from group and/or unassignment)
	const [showDeceasedEuthanizedConfirm, setShowDeceasedEuthanizedConfirm] =
		useState(false);

	const {
		breedSuggestions,
		isLoadingBreeds,
		physicalCharacteristicsSuggestions,
		isLoadingPhysicalCharacteristics,
	} = useAnimalFormSuggestionQueries(profile.organization_id);

	// Fetch current foster name for deceased/euthanized confirmation dialog
	const { data: currentFoster } = useQuery({
		queryKey: ["foster", animal?.current_foster_id],
		queryFn: async () => {
			if (!animal?.current_foster_id) return null;
			return fetchFosterById(
				animal.current_foster_id,
				profile.organization_id
			);
		},
		enabled: !!animal?.current_foster_id && isCoordinator,
	});

	// Redirect non-coordinators (after all hooks)
	if (!isCoordinator) {
		navigate("/animals", { replace: true });
		return null;
	}

	// Edit Animal is the only place where deceased/euthanized can be selected
	const statusOptions = animalStatusDropdownOptionsWithTerminal();

	// Handle copying data from selected animal
	const handleCopyFromAnimal = (sourceAnimal: Animal) => {
		// Use animalToFormState with exclusions for name, bio, and photos
		const copiedState = animalToFormState(sourceAnimal, {
			exclude: ["name", "bio"],
		});

		// Update all form fields with copied values
		setStatus(copiedState.status);
		setFosterVisibility(copiedState.fosterVisibility);
		setSexSpayNeuterStatus(copiedState.sexSpayNeuterStatus);
		setLifeStage(copiedState.lifeStage);
		setPrimaryBreed(copiedState.primaryBreed);
		setPhysicalCharacteristics(copiedState.physicalCharacteristics);
		setMedicalNeeds(copiedState.medicalNeeds);
		setBehavioralNeeds(copiedState.behavioralNeeds);
		setPriority(copiedState.priority);

		// Handle date of birth - use handleDOBChange to properly calculate age
		if (copiedState.dateOfBirth) {
			handleDOBChange(copiedState.dateOfBirth);
		} else {
			// Clear DOB if source animal doesn't have one
			handleDOBChange("");
		}

		// Set success message with animal name
		const animalName = sourceAnimal.name?.trim() || "Unnamed Animal";
		setCopiedFromAnimalName(animalName);

		// Clear the copied message after 5 seconds
		setTimeout(() => {
			setCopiedFromAnimalName(null);
		}, 5000);
	};

	// Handle photo removal - track photos to delete
	const handleRemovePhoto = (photoUrl: string) => {
		setPhotosToDelete((prev) => [...prev, photoUrl]);
	};

	const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		if (showDeleteConfirm || deleting || loading) return;
		setSubmitError(null);

		if (!validateForm()) {
			return;
		}

		if (!id || !animal || !review || animal.id !== id) {
			setSubmitError("Animal ID is required");
			return;
		}

		const visibilityConflict =
			animal.group_id &&
			group &&
			groupAnimals.length > 0 &&
			wouldFosterVisibilityChangeConflict(
				animal,
				formState.fosterVisibility,
				groupAnimals
			);
		const statusChanged = formState.status !== animal.status;
		const newStatusIsDeceasedOrEuthanized =
			isDeceasedOrEuthanized(formState.status);

		// When marking deceased/euthanized: only show confirmation if animal is in a group or assigned (removal/unassignment will occur)
		if (newStatusIsDeceasedOrEuthanized) {
			if (animal.group_id || animal.current_foster_id) {
				setShowDeceasedEuthanizedConfirm(true);
				return;
			}
			await performSubmit(false, false);
			return;
		}

		// If animal is in a group and status changed, show status modal first (then visibility modal if both changed)
		if (
			animal.group_id &&
			group &&
			group.animal_ids &&
			group.animal_ids.length > 0 &&
			statusChanged
		) {
			setPendingVisibilityModalAfterStatus(!!visibilityConflict);
			setShowGroupStatusModal(true);
			return;
		}

		// If animal is in a group and visibility change would conflict (status unchanged), show visibility modal only
		if (visibilityConflict) {
			setShowGroupConflictModal(true);
			return;
		}

		// No group, proceed with normal submit
		await performSubmit(false, false);
	};

	const performSubmit = async (updateAllVisibility: boolean, updateAllStatus: boolean) => {
		if (!review || !animal || animal.id !== id || loading || deleting) return;
		const signal = getSignal();
		setLoading(true);
		setSubmitError(null);
		setPhotoUploadError(null);
		try {
			checkOfflineAndThrow();
			const photos = (animal.photos ?? []).filter(photo => !photosToDelete.includes(photo.url));
			setUploadingPhotos(selectedPhotos.length > 0);
			for (const file of selectedPhotos) {
				let photo = uploads.current.get(file);
				if (!photo) {
					try {
						const url = await uploadAnimalPhoto(file, profile.organization_id, id);
						photo = { url, uploaded_at: new Date().toISOString(), uploaded_by: user.id };
						uploads.current.set(file, photo);
					} catch {
						setPhotoUploadError("Upload failed. Retry or remove the file before saving.");
						throw new Error("The animal was not updated. Check the selected photos.");
					}
				}
				signal?.throwIfAborted();
				photos.push(photo);
			}
			const dob = formState.dateOfBirth || (formState.ageValue && formState.ageUnit
				? calculateDOBFromAge(formState.ageValue, formState.ageUnit) : null);
			await saveRecord(queryClient, "review_animal_edit", {
				...review.snapshot, p_org: profile.organization_id, p_archive: false,
				p_all_visibility: updateAllVisibility, p_all_status: updateAllStatus,
				p_fields: {
					name: formState.name.trim() || null, status: formState.status,
					foster_visibility: formState.fosterVisibility, priority: formState.priority,
					sex_spay_neuter_status: formState.sexSpayNeuterStatus || null,
					life_stage: formState.lifeStage || null, primary_breed: formState.primaryBreed.trim() || null,
					physical_characteristics: formState.physicalCharacteristics.trim() || null,
					medical_needs: formState.medicalNeeds.trim() || null,
					behavioral_needs: formState.behavioralNeeds.trim() || null,
					bio: formState.bio.trim() || null, date_of_birth: dob || null, photos,
				},
			});
			if (!signal?.aborted) {
				if (fromRoster) navigate(-1);
				else navigate(`/animals/${id}`, { replace: true });
			}
		} catch (err) {
			setSubmitError(getErrorMessage(err, "Could not save the animal."));
			setLoading(false);
		} finally {
			setUploadingPhotos(false);
		}
	};

	const handleDelete = async () => {
		if (!review || !animal || animal.id !== id || loading || deleting) return;
		if (animal.current_foster_id) {
			setDeleteError("Return this animal from foster care before archiving.");
			return;
		}
		if (!showDeleteConfirm) {
			setShowDeleteConfirm(true);
			return;
		}
		const signal = getSignal();
		setDeleting(true);
		setDeleteError(null);
		try {
			await saveRecord(queryClient, "review_animal_edit", {
				...review.snapshot, p_org: profile.organization_id, p_archive: true,
				p_all_visibility: false, p_all_status: false, p_fields: {},
			});
			if (!signal?.aborted) {
				if (fromRoster) navigate(-1);
				else navigate("/animals", { replace: true });
			}
		} catch (err) {
			setDeleteError(getErrorMessage(err, "Could not archive the animal."));
			setDeleting(false);
			setShowDeleteConfirm(false);
		}
	};

	if (isLoadingAnimal) {
		return (
			<div className="min-h-screen bg-[#FCFAF6] p-3 flex items-center justify-center">
				<LoadingSpinner />
			</div>
		);
	}

	if (isErrorAnimal || !animal) {
		return (
			<div className="min-h-screen bg-[#FCFAF6] p-3">
				<div className="max-w-4xl mx-auto">
					<div className="mb-6"></div>
					<div className="bg-white rounded-lg shadow-sm p-6">
						<ErrorMessage>
							{animalError
								? getErrorMessage(
										animalError,
										"Failed to load animal. Please try again."
								  )
								: "Animal not found."}
						</ErrorMessage>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="min-h-screen bg-[#FCFAF6] p-3">
			<div className="max-w-4xl mx-auto">
				<div className="rounded-xl border border-[#CCDBD8] bg-white p-3 sm:p-6">
					<AnimalFormPageHeader
						title="Edit Animal"
						onCancel={() =>
							fromRoster ? navigate(-1) : navigate(id ? `/animals/${id}` : "/animals")
						}
						onFillClick={() => setIsAnimalSelectorOpen(true)}
						fillDisabled={loading || uploadingPhotos}
					/>

					{/* Success message when data is copied */}
					{copiedFromAnimalName && (
						<div className="mb-6 p-3 bg-green-50 border border-green-200 rounded-md flex items-center gap-2">
							<svg
								className="w-5 h-5 text-green-600 flex-shrink-0"
								fill="currentColor"
								viewBox="0 0 20 20"
							>
								<path
									fillRule="evenodd"
									d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z"
									clipRule="evenodd"
								/>
							</svg>
							<span className="text-sm text-green-800">
								Data copied from <strong>{copiedFromAnimalName}</strong>
							</span>
						</div>
					)}

					<AnimalForm
						formState={formState}
						setName={setName}
						setStatus={setStatus}
						setFosterVisibility={setFosterVisibility}
						setSexSpayNeuterStatus={setSexSpayNeuterStatus}
						setLifeStage={setLifeStage}
						setPrimaryBreed={setPrimaryBreed}
						setPhysicalCharacteristics={setPhysicalCharacteristics}
						setMedicalNeeds={setMedicalNeeds}
						setBehavioralNeeds={setBehavioralNeeds}
						setBio={setBio}
						setPriority={setPriority}
						handleDOBChange={handleDOBChange}
						handleDOBBlur={handleDOBBlur}
						handleAgeValueChange={handleAgeValueChange}
						handleAgeValueBlur={handleAgeValueBlur}
						handleAgeUnitChange={handleAgeUnitChange}
						getTodayDateString={getTodayDateString}
						errors={errors}
						statusOptions={statusOptions}
						sexSpayNeuterOptions={ANIMAL_FORM_SEX_SPAY_NEUTER_OPTIONS}
						lifeStageOptions={ANIMAL_FORM_LIFE_STAGE_OPTIONS}
						breedSuggestions={breedSuggestions}
						isLoadingBreeds={isLoadingBreeds}
						physicalCharacteristicsSuggestions={
							physicalCharacteristicsSuggestions
						}
						isLoadingPhysicalCharacteristics={
							isLoadingPhysicalCharacteristics
						}
						onPhotosChange={setSelectedPhotos}
						existingPhotos={(animal.photos || []).filter(
							(photo) => !photosToDelete.includes(photo.url)
						)}
						onRemovePhoto={handleRemovePhoto}
						uploadingPhotos={uploadingPhotos}
						photoUploadError={photoUploadError}
						onSubmit={handleSubmit}
						loading={loading}
						submitError={submitError}
						successMessage={null}
						submitButtonText="Update Animal"
						fosterVisibilityLabel="Visibility on Fosters Needed Page"
						visibilityDropdownDisabled={isDeceasedOrEuthanized(
							formState.status
						)}
						showDeleteButton={true}
						deleteError={deleteError}
						showDeleteConfirm={showDeleteConfirm}
						onDeleteClick={handleDelete}
						onDeleteCancel={() => {
							setShowDeleteConfirm(false);
							setDeleteError(null);
						}}
						onDeleteConfirm={handleDelete}
						deleting={deleting}
					/>

					{/* Deceased/euthanized confirmation: removal from group and/or unassignment */}
					<ConfirmModal
						isOpen={showDeceasedEuthanizedConfirm}
						title={
							formState.status === "deceased"
								? "Confirm Deceased status change"
								: "Confirm Euthanized status change"
						}
						message={
							<div className="space-y-2">
								{animal?.group_id && group && (
									<p>
										<strong>{animal?.name || "This animal"}</strong> will be
										removed from{" "}
										<strong>{group.name || "Unnamed Group"}</strong>
									</p>
								)}
								{animal?.current_foster_id && (
									<p>
										<strong>{animal?.name || "This animal"}</strong> will be
										unassigned from{" "}
										<strong>
											{currentFoster?.full_name ||
												currentFoster?.email ||
												"the current foster"}
										</strong>
									</p>
								)}
							</div>
						}
						confirmLabel="Confirm"
						cancelLabel="Cancel"
						onConfirm={async () => {
							setShowDeceasedEuthanizedConfirm(false);
							await performSubmit(false, false);
						}}
						onCancel={() => setShowDeceasedEuthanizedConfirm(false)}
						variant="default"
					/>

					{/* Group visibility conflict modal */}
					{group && (
						<ConfirmModal
							isOpen={showGroupConflictModal}
							title="Group visibility conflict"
							message={
								<>
									<p className="mb-2">
										{animal.name || "This animal"} is in
										group:{" "}
										<strong>
											{group.name || "Unnamed Group"}
										</strong>
									</p>
									<p className="mb-2">
										All animals in a group must have the
										same visibility on Fosters Needed page.
									</p>
									<p>
										Would you like to change all animals in
										this group to{" "}
										<strong>
											{formatFosterVisibility(
												formState.fosterVisibility
											)}
										</strong>
										?
									</p>
								</>
							}
							confirmLabel={`Change all animals in group to ${formatFosterVisibility(
								formState.fosterVisibility
							)}`}
							cancelLabel="Cancel"
							onConfirm={async () => {
								setShowGroupConflictModal(false);
								// Apply visibility to all; if we came from status modal, use staged status choice for updateAllStatus
								const updateAllStatus = stagedApplyStatusToAll ?? false;
								setStagedApplyStatusToAll(null);
								await performSubmit(true, updateAllStatus);
							}}
							onCancel={() => {
								setShowGroupConflictModal(false);
								setStagedApplyStatusToAll(null);
							}}
							variant="default"
							buttonsLayout="column"
						/>
					)}

					{/* Group status modal: apply status to all in group or only this animal */}
					{group && showGroupStatusModal && (
						<>
							<div
								className="fixed inset-0 z-40"
								style={{
									backgroundColor: "rgba(0, 0, 0, 0.65)",
									backdropFilter: "blur(4px)",
									WebkitBackdropFilter: "blur(4px)",
								}}
								onClick={() => setShowGroupStatusModal(false)}
							/>
							<div className="fixed inset-0 z-50 flex items-center justify-center p-4">
								<div
									className="bg-white rounded-lg shadow-xl max-w-md w-full p-4 sm:p-6 break-words max-h-[90dvh] overflow-y-auto"
									onClick={(e) => e.stopPropagation()}
								>
									<h3 className="text-lg font-semibold text-gray-900 mb-4">
										Change status
									</h3>
									<p className="text-gray-700 mb-2">
										{animal.name || "This animal"} is in
										group:{" "}
										<strong>
											{group.name || "Unnamed Group"}
										</strong>
									</p>
									<p className="text-gray-700 mb-6">
										Would you like to change all animals in
										this group to{" "}
										<strong>
											{statusOptions.find(
												(o) => o.value === formState.status
											)?.label ?? formState.status}
										</strong>
										?
									</p>
									<div className="flex flex-col gap-3">
										<Button
											variant="outline"
											onClick={() => {
												setShowGroupStatusModal(false);
												setPendingVisibilityModalAfterStatus(false);
												setStagedApplyStatusToAll(null);
											}}
										>
											Cancel
										</Button>
										<Button
											variant="primary"
											onClick={async () => {
												const showVisibilityAfter = pendingVisibilityModalAfterStatus;
												setStagedApplyStatusToAll(false);
												setShowGroupStatusModal(false);
												setPendingVisibilityModalAfterStatus(false);
												if (showVisibilityAfter) {
													setShowGroupConflictModal(true);
												} else {
													await performSubmit(false, false);
												}
											}}
										>
											Only change{" "}
											{animal.name || "this animal"} to{" "}
											{statusOptions.find(
												(o) => o.value === formState.status
											)?.label ?? formState.status}
										</Button>
										<Button
											variant="primary"
											onClick={async () => {
												const showVisibilityAfter = pendingVisibilityModalAfterStatus;
												setStagedApplyStatusToAll(true);
												setShowGroupStatusModal(false);
												setPendingVisibilityModalAfterStatus(false);
												if (showVisibilityAfter) {
													setShowGroupConflictModal(true);
												} else {
													await performSubmit(false, true);
												}
											}}
										>
											Change all animals in this group to{" "}
											{statusOptions.find(
												(o) => o.value === formState.status
											)?.label ?? formState.status}
										</Button>
									</div>
								</div>
							</div>
						</>
					)}
				</div>
			</div>

			{/* Animal Selector Modal for Copy from Animal */}
			<AnimalSelector
				isOpen={isAnimalSelectorOpen}
				onClose={() => setIsAnimalSelectorOpen(false)}
				onSelect={handleCopyFromAnimal}
				title="Copy data from animal"
				excludeAnimalIds={id ? [id] : []}
			/>
		</div>
	);
}
