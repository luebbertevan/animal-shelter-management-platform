import type { Animal, AnimalGroup, FosterVisibility } from "../../types";
import { calculateAgeFromDOB, formatBirthday } from "../../lib/ageUtils";
import { formatFosterVisibility } from "../../lib/metadataUtils";
import { getAnimalPhotoPublicUrl, getGroupPhotoPublicUrl, getThumbnailUrl } from "../../lib/photoUtils";
import AnimalCard from "../animals/AnimalCard";

interface Display {
	org: string;
	openPhoto?: (index: number) => void;
}

function Photos({ urls, openPhoto }: { urls: string[] } & Pick<Display, "openPhoto">) {
	if (!urls.length) return null;
	return (
		<div className="flex self-start snap-x gap-2 overflow-x-auto rounded-xl bg-[#F7F2EB]" tabIndex={urls.length > 1 ? 0 : undefined}>
			{urls.map((url, index) => {
				const image = <img alt={`Photo ${index + 1} of ${urls.length}`} loading="lazy"
					src={getThumbnailUrl(url)} className="h-48 w-full object-contain sm:h-64" />;
				const size = urls.length === 1 ? "w-full" : "w-4/5 shrink-0 snap-start";
				return openPhoto ? (
					<button className={size + " focus-visible:outline-offset-[-3px]"} type="button" key={index}
						onClick={() => openPhoto(index)}>{image}</button>
				) : <div key={index} className={size}>{image}</div>;
			})}
		</div>
	);
}

const panel = "grid min-w-0 gap-4 text-[#183D47] [overflow-wrap:anywhere] md:grid-cols-2";
const label = "text-sm font-semibold text-[#45615F]";
const care = "space-y-2 rounded-xl border-l-4 border-[#EAA977] bg-[#FCF6ED] p-3 whitespace-pre-wrap";

export function AnimalListing({ animal, org, openPhoto }: Display & { animal: Animal }) {
	const urls = (animal.photos ?? []).map(photo => getAnimalPhotoPublicUrl(org, animal.id, photo.url));
	const age = animal.date_of_birth && calculateAgeFromDOB(animal.date_of_birth.split("T")[0]);
	const facts = [
		["Age", age && age.value + " " + (age.value === 1 ? age.unit.slice(0, -1) : age.unit)],
		["Born", animal.date_of_birth && formatBirthday(animal.date_of_birth)],
		["Life stage", animal.life_stage],
		["Sex", animal.sex_spay_neuter_status?.replaceAll("_", " ")],
		["Breed", animal.primary_breed],
		["Appearance", animal.physical_characteristics],
	].filter(([, value]) => value && value !== "unknown");
	return (
		<section aria-label="Animal details" className={panel}>
			<Photos urls={urls} openPhoto={openPhoto} />
			<div className={"min-w-0 space-y-4 " + (!urls.length ? "md:col-span-2" : "")}>
				<dl className={care}>
					<dt className="font-bold">Medical needs</dt>
					<dd>{animal.medical_needs?.trim() || "Not provided"}</dd>
					<dt className="font-bold">Behavioral needs</dt>
					<dd>{animal.behavioral_needs?.trim() || "Not provided"}</dd>
				</dl>
				{facts.length > 0 && <dl className="grid grid-cols-2 gap-3">
					{facts.map(([key, value]) => (
						<div key={key} className={key === "Appearance" ? "col-span-2" : ""}>
							<dt className={label}>{key}</dt>
							<dd className="whitespace-pre-wrap first-letter:uppercase">{value}</dd>
						</div>
					))}
				</dl>}
				{animal.bio && <div><h2 className={label}>Adoption bio</h2>
					<p className="whitespace-pre-wrap">{animal.bio}</p></div>}
			</div>
		</section>
	);
}

interface GroupProps extends Display {
	group: AnimalGroup;
	members: Animal[];
	visibility: FosterVisibility | null;
}

export function GroupListing({ group, org, openPhoto, members, visibility }: GroupProps) {
	const urls = (group.group_photos ?? []).map(photo => getGroupPhotoPublicUrl(org, group.id, photo.url));
	const byId = new Map(members.map(row => [row.id, row]));
	const ordered = (group.animal_ids ?? []).map(id => byId.get(id));
	return (
		<section aria-label="Group details" className={panel}>
			<Photos urls={urls} openPhoto={openPhoto} />
			<div className={"space-y-2 " + (!urls.length ? "md:col-span-2" : "")}>
				{visibility && visibility !== "not_visible" && <p className="font-semibold text-[#176552]">{formatFosterVisibility(visibility)}</p>}
				{group.description && <p className={care}>{group.description}</p>}
			</div>
			<div className="md:col-span-2">
				<h2 className="mb-3 text-lg font-bold">In this group ({ordered.length})</h2>
				<div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
					{ordered.map((row, index) => row && (
						<AnimalCard key={row.id} groupPosition={index + 1} preview={!openPhoto} animal={row} hideGroupIndicator organizationId={org} />
					))}
				</div>
			</div>
		</section>
	);
}
