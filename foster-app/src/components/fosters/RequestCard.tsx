import type { ReactNode } from "react";
import { Link } from "react-router-dom";

interface Props {
	children: ReactNode;
	name: string;
	pending: boolean;
	onCancel?: () => void;
	requester?: string;
	fosterId?: string;
}

// Keep the action outside the link to the animal or group. Long labels
// must not cover names or intercept taps intended for the detail page.
export default function RequestCard({ children, name, pending, onCancel, requester, fosterId }: Props) {
	if (!pending && !requester) return children;
	const style = "flex min-h-11 items-center justify-center rounded-lg px-2 py-2 text-center text-sm font-medium text-purple-900 [overflow-wrap:anywhere]";
	return (
		<div className="min-w-0 self-start rounded-lg bg-purple-50">
			{children}
			{pending ? (
				<button type="button" className={style + " w-full underline"} onClick={onCancel}
					aria-label={`Cancel request for ${name}`}>
					Cancel request
				</button>
			) : fosterId ? (
				<Link to={`/fosters/${fosterId}`} className={style + " underline"}>
					<span className="line-clamp-2" title={requester}>{requester}</span>
				</Link>
			) : <p className={style}>{requester}</p>}
		</div>
	);
}
