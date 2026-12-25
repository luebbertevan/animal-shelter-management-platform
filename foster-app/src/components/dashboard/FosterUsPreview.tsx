import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useProtectedAuth } from "../../hooks/useProtectedAuth";
import AnimalCard from "../animals/AnimalCard";
import GroupCard from "../animals/GroupCard";
import CancelRequestDialog from "../fosters/CancelRequestDialog";
import LoadingSpinner from "../ui/LoadingSpinner";
import RequestStatus from "../../components/fosters/RequestStatus";
import { useFosterAvailability } from "../../hooks/useFosterAvailability";
import IncompleteAvailability from "../fosters/IncompleteAvailability";
import type { FostersNeededCombinedItem, buildFostersNeededAnimalDataMap } from "../../lib/fostersNeededList";
import type { FostersNeededFilters } from "../fosters/FostersNeededFilters";
import type { FosterRequest } from "../../types";

const DEFAULT_FILTERS: FostersNeededFilters = {};

const CAROUSEL_MAX_ITEMS = 10;

/**
 * Slightly wider than a strict grid column so the next card peeks in and hints at scrolling.
 * gap-1.5 = 0.375rem; aligns with Fosters Needed max-w-5xl content width.
 */
const CAROUSEL_CARD_WIDTH_CLASSES =
	"shrink-0 snap-start " +
	"w-[min(17rem,calc((100vw-3.5rem)*0.88))] " +
	"min-[375px]:w-[calc((min(100vw,64rem)-2rem-1*0.375rem)/2*1.08)] " +
	"sm:w-[calc((min(100vw,64rem)-2rem-2*0.375rem)/3*1.08)] " +
	"md:w-[calc((min(100vw,64rem)-2rem-3*0.375rem)/4*1.08)] " +
	"lg:w-[calc((min(100vw,64rem)-2rem-4*0.375rem)/5*1.1)]";

function renderCarouselCard(
	item: FostersNeededCombinedItem,
	pendingRequestsMap: Map<string, FosterRequest> | undefined,
	animalDataMap: ReturnType<typeof buildFostersNeededAnimalDataMap>,
	handleCancelRequest: (requestId: string, name: string) => void,
	organizationId: string
) {
	if (item.type === "animal") {
		const pendingRequest = pendingRequestsMap?.get("animal:" + item.data.id);
		return (
			<AnimalCard
				animal={item.data}
				organizationId={organizationId}
				foster_visibility={item.data.foster_visibility}
				hasPendingRequest={!!pendingRequest}
				requestId={pendingRequest?.id}
				onCancelRequest={
					pendingRequest
						? () =>
								handleCancelRequest(
									pendingRequest.id,
									item.data.name || "Unnamed Animal"
								)
						: undefined
				}
			/>
		);
	}

	const pendingRequest = pendingRequestsMap?.get("group:" + item.data.id);
	return (
		<GroupCard
			group={item.data}
			animalData={animalDataMap}
			organizationId={organizationId}
			foster_visibility={item.foster_visibility}
			hideEmptyGroupLabel
			hasPendingRequest={!!pendingRequest}
			requestId={pendingRequest?.id}
			onCancelRequest={
				pendingRequest
					? () =>
							handleCancelRequest(
								pendingRequest.id,
								item.data.name || "Unnamed Group"
							)
					: undefined
			}
		/>
	);
}

export default function FosterUsPreview() {
	const { profile, isFoster, isCoordinator } = useProtectedAuth();

	const showPreview = isFoster && !isCoordinator;

	const {
		combinedItems, animalDataMap, requests, pendingRequestsMap, isLoading, isRefetching,
		isError, error, incomplete, handleRefetch, handleCancelRequest, cancelDialog,
	} = useFosterAvailability(DEFAULT_FILTERS, "", showPreview);

	const carouselItems = useMemo(
		() => combinedItems.slice(0, CAROUSEL_MAX_ITEMS),
		[combinedItems]
	);

	const moreBeyondCarousel = Math.max(0, combinedItems.length - CAROUSEL_MAX_ITEMS);

	const scrollerRef = useRef<HTMLDivElement>(null);
	const carouselTrackRef = useRef<HTMLDivElement>(null);
	const [canScrollRight, setCanScrollRight] = useState(false);

	const updateScrollHint = useCallback(() => {
		const el = scrollerRef.current;
		if (!el) return;
		const { scrollLeft, scrollWidth, clientWidth } = el;
		setCanScrollRight(scrollLeft + clientWidth < scrollWidth - 2);
	}, []);

	useEffect(() => {
		updateScrollHint();
		const track = carouselTrackRef.current;
		if (!track) return;
		const ro = new ResizeObserver(() => {
			updateScrollHint();
		});
		ro.observe(track);
		return () => ro.disconnect();
	}, [carouselItems.length, moreBeyondCarousel, updateScrollHint]);

	if (!showPreview) {
		return null;
	}

	return (
		<div className="mb-6">
			<div className="flex items-center justify-between gap-3 mb-2">
				<h2 className="text-lg sm:text-xl font-semibold text-[#183D47]">
					Foster us!
				</h2>
				{!isError && combinedItems.length > 0 && (
					<Link
						to="/fosters-needed"
						className="inline-flex min-h-11 items-center text-sm underline underline-offset-4 font-medium shrink-0"
					>
						View more
					</Link>
				)}
			</div>

			{!isCoordinator && (
				<RequestStatus busy={requests.isFetching} unavailable={requests.isError || requests.isPaused}
					retry={() => void requests.refetch()} />
			)}
			{incomplete && <IncompleteAvailability retry={handleRefetch} busy={isRefetching} />}
			{isLoading && (
				<LoadingSpinner message="Loading foster opportunities..." />
			)}

			{!isLoading && isError && (
				<div role="alert" className="text-sm text-red-700">
					{error instanceof Error
						? error.message
						: "Unable to load foster opportunities right now."}
					<button type="button" onClick={handleRefetch} disabled={isRefetching}
						className="block min-h-11 font-semibold underline">Retry availability</button>
				</div>
			)}

			{!isLoading && !isError && !incomplete && combinedItems.length === 0 && (
				<p className="text-sm text-gray-600">
					No foster opportunities are listed right now.
				</p>
			)}

			{!isLoading && !isError && carouselItems.length > 0 && (
				<div className="relative">
					<div
						ref={scrollerRef}
						onScroll={updateScrollHint}
						className="overflow-x-auto overflow-y-visible pb-1 snap-x snap-mandatory scroll-smooth [-webkit-overflow-scrolling:touch] touch-pan-x [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
					>
						<div
							ref={carouselTrackRef}
							className="flex flex-nowrap gap-1.5 items-stretch"
						>
							{carouselItems.map((item) => (
								<div
									key={
										item.type === "animal"
											? `animal-${item.data.id}`
											: `group-${item.data.id}`
									}
									className={CAROUSEL_CARD_WIDTH_CLASSES}
								>
									{renderCarouselCard(
										item,
										pendingRequestsMap,
										animalDataMap,
										handleCancelRequest,
										profile.organization_id
									)}
								</div>
							))}
							{moreBeyondCarousel > 0 && (
								<Link
									to="/fosters-needed"
									aria-label={`View ${moreBeyondCarousel} more foster opportunities on Fosters Needed`}
									className="shrink-0 snap-start self-center whitespace-nowrap py-2 text-sm font-semibold text-[#183D47] hover:text-[#183D47] hover:underline"
								>
									+ {moreBeyondCarousel} more
								</Link>
							)}
						</div>
					</div>
					{canScrollRight && (
						<div
							className="pointer-events-none absolute inset-y-0 -right-px z-[1] w-[calc(3rem+1px)] bg-[linear-gradient(to_left,rgb(249_250_251)_0%,rgb(249_250_251)_28%,rgba(249,250,251,0.75)_55%,rgba(249,250,251,0.28)_78%,transparent_100%)] [transform:translateZ(0)]"
							aria-hidden={true}
						/>
					)}
				</div>
			)}

			{cancelDialog && <CancelRequestDialog {...cancelDialog} />}
		</div>
	);
}
