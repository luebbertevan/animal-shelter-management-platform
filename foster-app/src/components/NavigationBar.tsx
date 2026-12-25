import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { onlineManager, useQuery } from "@tanstack/react-query";
import {
	UsersIcon, UserGroupIcon, CalendarDaysIcon, ChatBubbleLeftIcon, Bars3Icon,
	XMarkIcon, HeartIcon, InboxIcon, HomeModernIcon,
} from "@heroicons/react/24/outline";
import { useUnreadChats } from "../hooks/useUnreadChats";
import { useProtectedAuth } from "../hooks/useProtectedAuth";
import { supabase } from "../lib/supabase";

const primary = [
	{ to: "/animals", label: "Animals", Icon: HeartIcon },
	{ to: "/foster-requests", label: "Requests", Icon: InboxIcon },
];
const directories = [
	{ to: "/groups", label: "Groups", Icon: UserGroupIcon },
	{ to: "/fosters", label: "Fosters", Icon: UsersIcon },
	{ to: "/fosters-needed", label: "Fosters Needed", Icon: HomeModernIcon },
];

function active(path: string, to: string) {
	return path === to || path.startsWith(to + "/");
}

const target = "relative inline-flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 rounded-lg text-[11px] min-[360px]:text-xs font-semibold tracking-tight leading-tight text-[#335861] hover:bg-[#EFF6F4] focus-visible:outline-2 focus-visible:outline-[#183D47] aria-[current=page]:bg-[#DCEEE8] aria-[current=page]:text-[#12343D] sm:gap-1 sm:px-2 sm:text-sm sm:tracking-normal lg:flex-row lg:gap-2 xl:px-3";
const icon = "size-5 shrink-0 sm:size-6 lg:size-5";
const subscribe = (notify: () => void) => onlineManager.subscribe(notify);
const online = () => onlineManager.isOnline();

function Badge({ unknown, count }: { unknown: boolean; count?: number }) {
	if (!unknown && !count) return null;
	return (
		<span aria-hidden className="absolute right-0 top-0 min-w-4 rounded-full bg-[#963F27] px-0.5 text-center text-[11px] font-bold leading-4 text-white lg:-top-1">
			{unknown ? "!" : count && count > 99 ? "99+" : count}
		</span>
	);
}

function Destination({ item, className = "" }: { item: typeof primary[number]; className?: string }) {
	const { pathname } = useLocation();
	const { to, Icon, label } = item;
	return (
		<Link className={target + " " + className} to={to} aria-current={active(pathname, to) ? "page" : undefined}>
			<Icon className={icon} aria-hidden />
			{label}
		</Link>
	);
}

// A disclosure with ordinary links so Tab, Shift+Tab and browser Back still work.
function DirectoryMenu() {
	const { pathname } = useLocation();
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const current = directories.find(item => active(pathname, item.to));
	useEffect(() => {
		if (!open) return;
		const wide = window.matchMedia("(min-width: 48rem)");
		function dismiss() { setOpen(false); }
		function outside(event: PointerEvent) {
			if (!root.current?.contains(event.target as Node)) dismiss();
		}
		function escape(event: KeyboardEvent) {
			if (event.key === "Escape") {
				dismiss();
				trigger.current?.focus();
			}
		}
		wide.addEventListener("change", dismiss);
		document.addEventListener("pointerdown", outside);
		document.addEventListener("keydown", escape);
		return () => {
			wide.removeEventListener("change", dismiss);
			document.removeEventListener("pointerdown", outside);
			document.removeEventListener("keydown", escape);
		};
	}, [open]);

	return (
		<div ref={root} className="relative md:hidden"
			onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
			<button type="button" ref={trigger} className={target + " w-full aria-expanded:bg-[#FCE6D1]" + (current ? " bg-[#DCEEE8]" : "")}
				aria-expanded={open} aria-controls={open ? "directories" : undefined}
				title={current?.label} onClick={() => setOpen(!open)}>
				{open ? <XMarkIcon className={icon} aria-hidden /> : <Bars3Icon className={icon} aria-hidden />}
				Menu
			</button>
			{open && (
				<div id="directories" className="absolute right-0 top-full mt-1 max-h-[calc(100dvh-5rem)] w-56 overflow-y-auto rounded-xl border border-[#C6DAD5] bg-[#FCFAF6] p-1.5 shadow-lg">
					{directories.map(({ to, label, Icon }) => (
						<Link key={to} to={to} onClick={() => setOpen(false)}
							aria-current={to === current?.to ? "page" : undefined}
							className="flex min-h-12 items-center gap-3 rounded-lg px-3 font-semibold text-[#183D47] hover:bg-white focus-visible:outline-2 aria-[current=page]:bg-[#DCEEE8]">
							<Icon className="size-5" aria-hidden />{label}
						</Link>
					))}
				</div>
			)}
		</div>
	);
}

export default function NavigationBar() {
	const navigate = useNavigate();
	const { pathname, key } = useLocation();
	const { user, profile, isCoordinator } = useProtectedAuth();
	const connected = useSyncExternalStore(subscribe, online);
	const { unread, isError: alertsFailed } = useUnreadChats(true);
	// Only request the count outside the agenda. No appointment details
	// are needed to alert a coordinator or foster on another screen.
	const { data: count, isError: countFailed, isPaused: countPaused } = useQuery({
		queryKey: ["appointment-alerts", profile.organization_id, user.id, profile.role],
		queryFn: async () => {
			let query = supabase.from("appointments").select("id", { head: true, count: "exact" })
				.eq("organization_id", profile.organization_id)
				.gt("starts_at", new Date().toISOString());
			query = isCoordinator
				? query.neq("status", "cancelled").or("status.eq.change_requested,placement_review.eq.true")
				: query.eq("foster_id", user.id).eq("status", "scheduled").eq("placement_review", false);
			const { count, error } = await query;
			if (error || count === null) throw new Error("Schedule count unavailable");
			return count;
		},
		refetchInterval: 30_000,
		retry: false,
	});
	const scheduleUnknown = !connected || countFailed || countPaused;
	const chatUnknown = !connected || alertsFailed;
	const scheduleLabel = scheduleUnknown ? "Schedule, status unavailable" : count
		? isCoordinator ? `Schedule, ${count} appointment${count === 1 ? "" : "s"} to review`
			: `Schedule, ${count} awaiting confirmation`
		: "Schedule";
	const chatLabel = chatUnknown ? "Chat, unread status unavailable" : unread.size
		? `Chat, ${unread.size} unread ${unread.size === 1 ? "conversation" : "conversations"}` : "Chat";
	const inChat = active(pathname, "/chat") || active(pathname, "/chats");

	return (
		<nav aria-label="Main" className="fixed inset-x-0 top-0 z-50 border-b border-[#CFDED9] bg-white">
			<div className={"mx-auto grid h-12 max-w-7xl items-center gap-x-0.5 px-1 sm:h-16 sm:px-3 md:flex md:h-20 md:justify-between lg:px-5 " +
				(isCoordinator
					? "grid-cols-[1fr_1.15fr_1.3fr_1.3fr_1fr_1fr]"
					: "grid-cols-[1fr_2fr_1fr_1fr]")}>
				<button type="button" aria-label="Home" title="Home" onClick={() => navigate("/dashboard")}
					aria-current={pathname === "/dashboard" ? "page" : undefined}
					className="flex min-h-11 min-w-11 flex-col items-center justify-center rounded-lg text-xs font-semibold text-[#183D47] hover:bg-[#EFF6F4] aria-[current=page]:bg-[#DCEEE8] sm:flex-row sm:gap-1 md:mr-auto md:px-2">
					<img src="/co_kitty_coalition_logo.avif" alt="" className="size-6 object-contain sm:size-9 md:size-10 lg:size-12" />
					<span className="sm:hidden">Home</span>
					<span translate="no" className="hidden font-logo text-base font-black sm:block md:text-lg lg:text-2xl">Fosty</span>
				</button>
				{isCoordinator ? <>
					{primary.map(item => <Destination key={item.to} item={item} />)}
					<div className="hidden items-center gap-0.5 md:flex">
						{directories.map(item => <Destination key={item.to} item={item} />)}
					</div>
				</> : <Destination item={directories[2]} />}
				<Link to="/schedule" className={target} aria-label={scheduleLabel} title={scheduleLabel}
					aria-current={pathname === "/schedule" ? "page" : undefined}>
					<CalendarDaysIcon className={icon} aria-hidden />Schedule
					<Badge unknown={scheduleUnknown} count={count} />
				</Link>
				<button type="button" className={target} aria-label={chatLabel} title={chatLabel}
					onClick={() => navigate(isCoordinator ? "/chats" : "/chat")}
					aria-current={inChat ? "page" : undefined}>
					<ChatBubbleLeftIcon className={icon} aria-hidden />Chat
					<Badge unknown={chatUnknown} count={unread.size} />
				</button>
				{isCoordinator && <DirectoryMenu key={key} />}
			</div>
		</nav>
	);
}
