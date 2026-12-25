import { useEffect, useRef, useState } from "react";
import { supabase } from "../../lib/supabase";
import { ALLOWED_PHOTO_MIME_TYPES, PHOTO_MAX_FILE_SIZE } from "../../lib/photoUtils";
import PhotoLightbox from "./PhotoLightbox";

// Older messages stored absolute public/render URLs. Only use the object key
// from our own project and thread, never fetch a sender-supplied URL.
function objectKey(value: string, prefix: string) {
	if (typeof value !== "string") return null;
	const base = import.meta.env.VITE_SUPABASE_URL.replace(/\/$/, "") + "/storage/v1/";
	const legacy = ["object/public/photos/", "render/image/public/photos/"]
		.map(route => base + route).find(route => value.startsWith(route));
	const path = legacy ? value.slice(legacy.length).split(/[?#]/)[0] : value;
	if (!path.startsWith(prefix)) return null;
	const name = decodeURIComponent(path.slice(prefix.length));
	if (!name || /[/\\?#%]/.test(name) || name === "." || name === "..") return null;
	return prefix + encodeURIComponent(name);
}

async function download(value: string, prefix: string) {
	try {
		const key = objectKey(value, prefix);
		if (!key) return null;
		const { data, error } = await supabase.storage.from("photos").download(key);
		if (error || !data || !data.size || data.size > PHOTO_MAX_FILE_SIZE ||
			!ALLOWED_PHOTO_MIME_TYPES.includes(data.type)) return null;
		return data;
	} catch {
		return null;
	}
}

type Props = { photos: string[]; organizationId: string; conversationId: string };

export default function ChatPhotos({ photos, organizationId, conversationId }: Props) {
	const group = useRef<HTMLDivElement>(null);
	const [images, setImages] = useState<(string | null)[]>([]);
	const [active, setActive] = useState<string>();
	const [attempt, setAttempt] = useState(0);
	// Polling rebuilds the array. Only restart when its contents change.
	const refs = JSON.stringify(photos.slice(0, 10));
	const prefix = organizationId + "/messages/" + conversationId + "/";

	useEffect(() => {
		const node = group.current;
		if (!node) return;
		let disposed = false;
		const urls: string[] = [];
		const observer = new IntersectionObserver(entries => {
			if (!entries.some(entry => entry.isIntersecting)) return;
			observer.disconnect();
			const paths: string[] = JSON.parse(refs);
			void Promise.all(paths.map(path => download(path, prefix))).then(files => {
				if (disposed) return;
				setImages(files.map(file => {
					if (!file) return null;
					const url = URL.createObjectURL(file);
					urls.push(url);
					return url;
				}));
			});
		}, { rootMargin: "200px" });
		observer.observe(node);
		return () => {
			disposed = true;
			observer.disconnect();
			urls.forEach(url => URL.revokeObjectURL(url));
		};
	}, [refs, prefix, attempt]);

	const available = images.filter((url): url is string => !!url);
	return (
		<div ref={group} className="mt-2 w-full max-w-[250px]">
			<div className={photos.length > 1 ? "grid grid-cols-2 gap-1.5" : ""}>
				{photos.slice(0, 10).map((_, i) => {
					const src = images[i];
					return src ? (
						<button type="button" key={i} aria-label={`Open photo ${i + 1}`}
							className="block aspect-square w-full overflow-hidden rounded-xl bg-[#EDF3F4] focus-visible:outline-2"
							onClick={() => setActive(src)}>
							<img src={src} alt="" className="size-full object-cover" onError={() =>
								setImages(previous => previous.map(value => value === src ? null : value))} />
						</button>
					) : (
						<div key={i} className="grid aspect-square place-items-center rounded-xl bg-[#EDF3F4] p-2 text-center text-sm">
							{src === null ? "Photo unavailable" : "Loading photo…"}
						</div>
					);
				})}
			</div>
			{images.includes(null) && <button type="button" className="min-h-11 px-2 text-sm font-semibold underline"
				onClick={() => { setImages([]); setAttempt(n => n + 1); }}>Retry photos</button>}
			{active && available.includes(active) && <PhotoLightbox photos={available}
				initialIndex={available.indexOf(active)} isOpen onClose={() => setActive(undefined)} />}
		</div>
	);
}
