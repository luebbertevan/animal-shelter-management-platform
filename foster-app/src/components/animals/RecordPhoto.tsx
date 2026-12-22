import { useEffect, useRef, useState, type ImgHTMLAttributes } from "react";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import { ALLOWED_PHOTO_MIME_TYPES, PHOTO_MAX_FILE_SIZE } from "../../lib/photoUtils";
import { supabase } from "../../lib/supabase";

type Props = Pick<ImgHTMLAttributes<HTMLImageElement>, "className" | "loading" | "decoding"> & {
	src: string;
	alt: string;
	retry?: boolean;
};

// Keep the object URL local to this mounted view. A changed account, image
// or record must never paint the previous image while the next read runs.
export default function RecordPhoto(props: Props) {
	const { profile, user } = useProtectedAuth();
	const [attempt, setAttempt] = useState(0);
	const src = props.src.startsWith(profile.organization_id + "/") ? props.src : "";
	return <Download key={JSON.stringify([user.id, profile.organization_id, src, attempt])}
		{...props} src={src} reload={() => setAttempt(n => n + 1)} />;
}

function Download({ src, alt, loading, className, decoding, retry, reload }: Props & { reload: () => void }) {
	const placeholder = useRef<HTMLSpanElement>(null);
	const [url, setUrl] = useState<string | null>();
	useEffect(() => {
		let closed = false;
		let local: string | undefined;
		async function load() {
			try {
				if (!src) throw new Error();
				const { data, error } = await supabase.storage.from("photos").download(src);
				if (closed) return;
				if (error || !data?.size || data.size > PHOTO_MAX_FILE_SIZE ||
					!ALLOWED_PHOTO_MIME_TYPES.includes(data.type)) throw new Error();
				local = URL.createObjectURL(data);
				setUrl(local);
			} catch {
				if (!closed) setUrl(null);
			}
		}
		let observer: IntersectionObserver | undefined;
		if (loading === "lazy" && placeholder.current) {
			observer = new IntersectionObserver(entries => {
				if (closed || !entries.some(entry => entry.isIntersecting)) return;
				observer?.disconnect();
				void load();
			}, { rootMargin: "240px" });
			observer.observe(placeholder.current);
		} else void load();
		return () => {
			closed = true;
			observer?.disconnect();
			if (local) URL.revokeObjectURL(local);
		};
	}, [src, loading]);

	if (url) return <img src={url} className={className} alt={alt} decoding={decoding} onError={() => setUrl(null)} />;
	if (url === null && retry) return (
		<div className="text-center text-white">
			<p role="status">Photo unavailable</p>
			<button type="button" onClick={reload} className="mt-2 min-h-11 rounded-lg bg-white px-4 font-semibold text-[#183D47]">Retry photo</button>
		</div>
	);
	return (
		<span ref={placeholder} role="img" aria-label={url === null ? "Photo unavailable" : "Loading photo"}
			className={className + " grid place-items-center bg-[#F7F2EB] text-[#49686D]"}>
			{url === null ? <svg aria-hidden="true" className="size-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
				<rect x="3" y="4" width="18" height="16" rx="3" /><path d="m3 16 5-5 5 5 3-3 5 5M3 2l18 20" />
			</svg> : <span className="size-5 rounded-full border-2 border-[#96B1AE] border-t-[#183D47] motion-safe:animate-spin" />}
		</span>
	);
}
