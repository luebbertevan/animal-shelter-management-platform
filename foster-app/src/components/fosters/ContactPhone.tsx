import { useSyncExternalStore, type ReactNode } from "react";
import { onlineManager } from "@tanstack/react-query";
import { PhoneIcon } from "@heroicons/react/24/outline";
import { dialNumber } from "../../lib/fosterPhone";

const subscribe = (refresh: () => void) => onlineManager.subscribe(refresh);
const online = () => onlineManager.isOnline();

// Unmount both private directory views immediately on disconnect. Each
// remount requires a fresh contact read before any saved details appear.
export function ConnectedContacts({ children }: { children: ReactNode }) {
	const connected = useSyncExternalStore(subscribe, online);
	if (!connected) return (
		<div role="status" className="mx-auto my-4 max-w-4xl border-l-4 border-[#EAA977] bg-[#FCFAF6] p-4 text-[#183D47]">
			Reconnect to verify contact details.
		</div>
	);
	return children;
}

export default function ContactPhone({ value, name }: { value: string; name: string }) {
	const number = dialNumber(value);
	if (!number) return <p className="text-sm [overflow-wrap:anywhere]">Phone · {value}</p>;
	return (
		<a href={"tel:" + number} aria-label={`Call ${name} at ${value}`}
			className="relative inline-flex min-h-11 max-w-full items-center gap-2 rounded-lg bg-[#EDF5F2] px-3 text-sm font-semibold text-[#175A56] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2">
			<PhoneIcon className="size-4 shrink-0" aria-hidden="true" />
			<span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>
		</a>
	);
}
