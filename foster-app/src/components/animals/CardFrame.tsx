import type { ReactNode } from "react";
import { Link } from "react-router-dom";

interface Props {
	to: string;
	preview: boolean;
	children: ReactNode;
}

export default function CardFrame({ to, preview, children }: Props) {
	const style = "relative block min-w-0 self-start overflow-hidden rounded-xl border border-[#CCDCD8] bg-white";
	return preview ? (
		<article className={style}>{children}</article>
	) : (
		<Link to={to} className={style + " transition-colors hover:border-[#38605F] focus-visible:outline-2 focus-visible:outline-[#183D47]"}>
			{children}
		</Link>
	);
}
