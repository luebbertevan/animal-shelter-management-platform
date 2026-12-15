import { isNetworkError } from "./errorUtils";

export function placementError(error: { code: string; message: string }) {
	if (error.code === "P0001") return new Error(error.message);
	if (isNetworkError(error) || !error.code) {
		return new Error("Could not confirm the change. Refresh and check placement and chat before retrying.");
	}
	if (error.code === "PGRST202") {
		return new Error("This database does not have the placement update yet.");
	}
	return new Error("Could not save this change. Check the placement and chat before retrying.");
}
