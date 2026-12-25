import { useIntakeSignal } from "../../hooks/useIntakeSignal";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { saveIntake, attachIntakePhotos } from "../../lib/animalIntake";
import Button from "../../components/ui/Button";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { useAnimalForm } from "../../hooks/useAnimalForm";
import { useAnimalFormSuggestionQueries } from "../../hooks/useAnimalFormSuggestionQueries";
import AnimalForm from "../../components/animals/AnimalForm";
import AnimalFormPageHeader from "../../components/animals/AnimalFormPageHeader";
import AnimalSelector from "../../components/animals/AnimalSelector";
import { getErrorMessage, checkOfflineAndThrow } from "../../lib/errorUtils";
import { calculateDOBFromAge } from "../../lib/ageUtils";
import { uploadAnimalPhoto } from "../../lib/photoUtils";
import { animalToFormState } from "../../lib/animalFormUtils";
import type { Animal, PhotoMetadata } from "../../types";
import { animalStatusDropdownOptionsStandard } from "../../lib/animalStatusOptions";
import {
	ANIMAL_FORM_LIFE_STAGE_OPTIONS,
	ANIMAL_FORM_SEX_SPAY_NEUTER_OPTIONS,
} from "../../lib/animalFormOptions";

export default function NewAnimal() {
	const navigate = useNavigate();
	const intakeSignal = useIntakeSignal();
	const { user, profile } = useProtectedAuth();

	// Use the form hook for all form state management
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
	} = useAnimalForm();

	const [loading, setLoading] = useState(false);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const [animalId] = useState(() => crypto.randomUUID());
	const submitting = useRef(false);
	const [saved, setSaved] = useState(false);
	const [selectedPhotos, setSelectedPhotos] = useState<File[]>([]);
	const uploaded = useRef(new Map<File, PhotoMetadata>());
	const [photoError, setPhotoError] = useState("");
	// Copy from Animal state
	const [isAnimalSelectorOpen, setIsAnimalSelectorOpen] = useState(false);
	const [copiedFromAnimalName, setCopiedFromAnimalName] = useState<string | null>(null);

	const {
		breedSuggestions,
		isLoadingBreeds,
		physicalCharacteristicsSuggestions,
		isLoadingPhysicalCharacteristics,
	} = useAnimalFormSuggestionQueries(profile.organization_id);

	const statusOptions = animalStatusDropdownOptionsStandard();

	// Handle copying data from selected animal
	const handleCopyFromAnimal = (animal: Animal) => {
		// Use animalToFormState with exclusions for name, bio, and photos
		const copiedState = animalToFormState(animal, {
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
		const animalName = animal.name?.trim() || "Unnamed Animal";
		setCopiedFromAnimalName(animalName);

		// Clear the copied message after 5 seconds
		setTimeout(() => {
			setCopiedFromAnimalName(null);
		}, 5000);
	};

	// Once the row is confirmed, retries can only finish its photos.
	const finishPhotos = async () => {
		const signal = intakeSignal();
		if (signal?.aborted) return;
		if (submitting.current) return;
		submitting.current = true;
		setLoading(true);
		setPhotoError("");
		try {
			checkOfflineAndThrow();
			const results = await Promise.allSettled(selectedPhotos.map(async file => {
				if (uploaded.current.has(file)) return;
				const url = await uploadAnimalPhoto(file, profile.organization_id, animalId);
				uploaded.current.set(file, {
					url, uploaded_at: new Date().toISOString(), uploaded_by: user.id,
				});
			}));
			const photos = selectedPhotos.flatMap(file => uploaded.current.get(file) ?? []);
			if (photos.length) {
				await attachIntakePhotos(animalId, profile.organization_id, user.id, photos, signal);
			}
			if (signal?.aborted) return;
			const failed = results.filter(result => result.status === "rejected").length;
			if (failed) {
				setPhotoError(`${failed} of ${selectedPhotos.length} photos failed to upload. Retry to finish adding them.`);
			} else {
				navigate("/animals", { replace: true });
			}
		} catch (err) {
			setPhotoError(getErrorMessage(err, "Could not save the photos. Retry to finish."));
		} finally {
			submitting.current = false;
			setLoading(false);
		}
	};

	const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		if (submitting.current || saved || !validateForm()) return;
		submitting.current = true;
		setLoading(true);
		setSubmitError(null);
		try {
			checkOfflineAndThrow();
			const dob = formState.dateOfBirth || (formState.ageValue && formState.ageUnit
				? calculateDOBFromAge(formState.ageValue, formState.ageUnit) : null);
			await saveIntake([{
				id: animalId,
				name: formState.name.trim() || null,
				species: "cat",
				status: formState.status,
				created_by: user.id,
				organization_id: profile.organization_id,
				sex_spay_neuter_status: formState.sexSpayNeuterStatus || null,
				life_stage: formState.lifeStage || null,
				primary_breed: formState.primaryBreed.trim() || null,
				physical_characteristics: formState.physicalCharacteristics.trim() || null,
				medical_needs: formState.medicalNeeds.trim() || null,
				behavioral_needs: formState.behavioralNeeds.trim() || null,
				bio: formState.bio.trim() || null,
				priority: formState.priority,
				foster_visibility: formState.fosterVisibility,
				date_of_birth: dob || null,
			}], intakeSignal());
		} catch (err) {
			setSubmitError(getErrorMessage(err, "Could not confirm the animal. Retry this form."));
			submitting.current = false;
			setLoading(false);
			return;
		}

		if (!selectedPhotos.length) {
			navigate("/animals", { replace: true });
			return;
		}
		setSaved(true);
		submitting.current = false;
		await finishPhotos();
	};

	if (saved) {
		return (
			<main className="mx-auto max-w-md space-y-4 p-5">
				<h1 className="text-xl font-bold break-words">
					{formState.name.trim() || "Animal"} saved
				</h1>
				{loading && <p role="status">Saving photos…</p>}
				{photoError && (
					<>
						<p role="alert" className="text-red-800">{photoError}</p>
						<Button onClick={finishPhotos}>Retry photos</Button>
						<Link className="block text-center underline" to={`/animals/${animalId}`}>
							Review saved animal
						</Link>
					</>
				)}
			</main>
		);
	}

	return (
		<div className="min-h-screen p-4 bg-gray-50">
			<div className="max-w-4xl mx-auto">
				<div className="bg-white rounded-lg shadow-md p-3 sm:p-6">
					<AnimalFormPageHeader
						title="Create New Animal"
						onCancel={() => navigate("/animals")}
						onFillClick={() => setIsAnimalSelectorOpen(true)}
						fillDisabled={loading}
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
						uploadingPhotos={false}
						photoUploadError={null}
						onSubmit={handleSubmit}
						loading={loading}
						submitError={submitError}
						successMessage={null}
						submitButtonText="Create Animal"
						fosterVisibilityLabel="Visibility on Fosters Needed Page"
					/>
				</div>
			</div>

			{/* Animal Selector Modal for Copy from Animal */}
			<AnimalSelector
				isOpen={isAnimalSelectorOpen}
				onClose={() => setIsAnimalSelectorOpen(false)}
				onSelect={handleCopyFromAnimal}
				title="Copy data from animal"
			/>
		</div>
	);
}
