import { useIntakeSignal } from "../../hooks/useIntakeSignal";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { useBulkAddRows } from "../../hooks/useBulkAddRows";
import { bulkCreateAnimals } from "../../lib/bulkAnimalUtils";
import { getErrorMessage, checkOfflineAndThrow } from "../../lib/errorUtils";
import BulkAddAnimalRows from "../../components/animals/BulkAddAnimalRows";
import Button from "../../components/ui/Button";
import ErrorMessage from "../../components/ui/ErrorMessage";

export default function BulkAddAnimals() {
	const navigate = useNavigate();
	const intakeSignal = useIntakeSignal();
	const { user, profile, isCoordinator } = useProtectedAuth();

	const {
		rows,
		addRow,
		removeRow,
		updateRow,
		setRowCount,
		canAddMore,
		maxRows,
	} = useBulkAddRows();

	const [loading, setLoading] = useState(false);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const submitting = useRef(false);

	if (!isCoordinator) {
		navigate("/animals", { replace: true });
		return null;
	}

	const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		if (submitting.current) return;
		setSubmitError(null);

		if (rows.length === 0) {
			setSubmitError(
				"Add at least one animal before submitting."
			);
			return;
		}

		submitting.current = true;
		setLoading(true);

		try {
			checkOfflineAndThrow();

			await bulkCreateAnimals(rows, {
				organizationId: profile.organization_id,
				createdBy: user.id,
			}, intakeSignal());

			navigate("/animals", { replace: true });
		} catch (err) {
			console.error("Error creating animals:", err);
			setSubmitError(
				getErrorMessage(
					err,
					"Failed to create animals. Please try again."
				)
			);
			submitting.current = false;
			setLoading(false);
		}
	};

	return (
		<div className="min-h-screen p-4 bg-gray-50">
			<div className="max-w-4xl mx-auto">
				<div className="bg-white rounded-lg shadow-md p-3 sm:p-6">
					<div className="flex flex-wrap gap-2 items-center justify-between mb-6">
						<h1 className="text-xl sm:text-2xl font-bold text-gray-900">
							Bulk Add Animals
						</h1>
						<div className="flex items-center gap-2">
							<Button
								type="button"
								variant="outline"
								onClick={() => navigate("/animals")}
								className="w-auto py-1 px-2 text-sm whitespace-nowrap"
							>
								Cancel
							</Button>
						</div>
					</div>

					<form onSubmit={handleSubmit} className="space-y-6">
						<BulkAddAnimalRows
							rows={rows}
							onAddRow={addRow}
							onRemoveRow={removeRow}
							onUpdateRow={updateRow}
							onSetRowCount={setRowCount}
							canAddMore={canAddMore}
							maxRows={maxRows}
							disabled={loading}
							showPerRowStatusVisibility
						/>

						{submitError && (
							<div role="alert"><ErrorMessage>{submitError}</ErrorMessage></div>
						)}

						<div className="flex gap-4">
							<Button
								type="submit"
								disabled={loading || rows.length === 0}
								className="w-auto"
							>
								{loading
									? "Creating..."
									: `Create ${rows.length} Animal${rows.length !== 1 ? "s" : ""}`}
							</Button>
						</div>
					</form>
				</div>
			</div>
		</div>
	);
}
