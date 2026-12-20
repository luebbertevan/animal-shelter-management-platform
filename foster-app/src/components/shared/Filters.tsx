import { useId, useState, useEffect, useRef } from "react";
import {
	ChevronDownIcon,
	ChevronUpIcon,
	XMarkIcon,
	FunnelIcon,
} from "@heroicons/react/24/outline";
import Toggle from "../ui/Toggle";
import Select from "../ui/Select";

// PriorityFilter - Toggle for high priority
interface PriorityFilterProps {
	value: boolean;
	onChange: (value: boolean) => void;
	disabled?: boolean;
	compact?: boolean;
}

export function PriorityFilter({
	value,
	onChange,
	disabled = false,
	compact = false,
}: PriorityFilterProps) {
	return (
		<Toggle
			label={compact ? "High Priority:" : "High Priority"}
			checked={value}
			onChange={onChange}
			disabled={disabled}
		/>
	);
}

// SelectFilter - Generic dropdown filter component
interface SelectFilterProps {
	label?: string; // Optional label - omitted for compact filter use
	value: string;
	onChange: (value: string) => void;
	options: { value: string; label: string }[];
	disabled?: boolean;
	placeholder?: string;
	compact?: boolean;
}

export function SelectFilter({
	label,
	value,
	onChange,
	options,
	disabled = false,
	placeholder = "All",
	compact = false,
}: SelectFilterProps) {
	// Add "All" option at the beginning
	const allOptions = [{ value: "", label: placeholder }, ...options];

	return (
		<Select
			label={label}
			aria-label={label || placeholder}
			value={value}
			onChange={(e) => onChange(e.target.value)}
			options={allOptions}
			disabled={disabled}
			compact={compact}
		/>
	);
}

// ToggleFilter - Generic toggle/checkbox filter
interface ToggleFilterProps {
	label: string;
	value: boolean;
	onChange: (value: boolean) => void;
	disabled?: boolean;
	compact?: boolean;
}

export function ToggleFilter({
	label,
	value,
	onChange,
	disabled = false,
	compact = false,
}: ToggleFilterProps) {
	return (
		<Toggle
			label={compact ? label + ":" : label}
			checked={value}
			onChange={onChange}
			disabled={disabled}
		/>
	);
}

// SortFilter - Dropdown for sorting
interface SortFilterProps {
	label?: string; // Optional label - omitted for compact filter use
	value: string;
	onChange: (value: string) => void;
	options: { value: string; label: string }[];
	disabled?: boolean;
	compact?: boolean;
}

export function SortFilter({
	label,
	value,
	onChange,
	options,
	disabled = false,
	compact = false,
}: SortFilterProps) {
	return (
		<Select
			label={label}
			aria-label={label || "Sort order"}
			value={value}
			onChange={(e) => onChange(e.target.value)}
			options={options}
			disabled={disabled}
			compact={compact}
		/>
	);
}

// FilterChip - Removable chip component for displaying active filters
interface FilterChipProps {
	label: string;
	onRemove: () => void;
}

export function FilterChip({ label, onRemove }: FilterChipProps) {
	return (
		<span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium bg-[#FCE4CA] text-[#70452D] border border-[#B1CAC8]">
			<span>{label}</span>
			<button
				type="button"
				onClick={onRemove}
				className="ml-0.5 inline-flex items-center justify-center w-7 h-7 rounded-full hover:bg-[#F8CA9D] focus:outline-none focus:ring-2 focus:ring-[#183D47] focus:ring-offset-1 transition-colors"
				aria-label={`Remove ${label} filter`}
			>
				<XMarkIcon className="h-3 w-3" />
			</button>
		</span>
	);
}

// FilterButton - Small button that expands to show filters below
interface FilterButtonProps {
	title: string;
	children: React.ReactNode;
	activeCount?: number;
	defaultOpen?: boolean;
	storageKey?: string;
	className?: string;
}

export function FilterButton({
	title,
	children,
	activeCount = 0,
	defaultOpen = false,
	storageKey,
	className = "",
}: FilterButtonProps) {
	const getInitialState = () => {
		if (storageKey) {
			const stored = localStorage.getItem(storageKey);
			if (stored !== null) {
				return stored === "true";
			}
		}
		return defaultOpen;
	};

	const [isOpen, setIsOpen] = useState(getInitialState);
	const panelId = useId();
	const trigger = useRef<HTMLButtonElement>(null);
	const dropdownRef = useRef<HTMLDivElement>(null);

	// Save state to localStorage when it changes
	useEffect(() => {
		if (storageKey) {
			localStorage.setItem(storageKey, String(isOpen));
		}
	}, [isOpen, storageKey]);

	// Close dropdown when clicking outside
	useEffect(() => {
		const handleClickOutside = (event: MouseEvent) => {
			if (
				dropdownRef.current &&
				!dropdownRef.current.contains(event.target as Node)
			) {
				setIsOpen(false);
			}
		};

		if (isOpen) {
			document.addEventListener("mousedown", handleClickOutside);
		}

		return () => {
			document.removeEventListener("mousedown", handleClickOutside);
		};
	}, [isOpen]);

	const toggleOpen = () => {
		setIsOpen(!isOpen);
	};

	return (
		<div className={`relative ${className}`} ref={dropdownRef}
			onKeyDown={event => {
				if (event.key === "Escape" && isOpen) {
					event.preventDefault();
					event.stopPropagation();
					setIsOpen(false);
					trigger.current?.focus();
				}
			}}>
			{/* Small button */}
			<button
				type="button"
				ref={trigger}
				aria-controls={isOpen ? panelId : undefined}
				onClick={toggleOpen}
				className={`flex min-h-11 items-center gap-1.5 px-3 sm:px-4 py-2 sm:py-2.5 text-sm sm:text-base font-medium border border-[#96B1AE] rounded-[36px] bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-[#183D47] focus:ring-offset-1 transition-colors ${
					activeCount > 0
						? "text-[#183D47] bg-[#E0EFEC]"
						: "text-gray-700"
				}`}
				aria-expanded={isOpen}
			>
				<FunnelIcon className="h-4 w-4" />
				<span>{title}</span>
				{activeCount > 0 && (
					<span className="px-1.5 py-0.5 text-xs font-semibold bg-[#183D47] text-white rounded-full">
						{activeCount}
					</span>
				)}
				{isOpen ? (
					<ChevronUpIcon className="h-3 w-3" />
				) : (
					<ChevronDownIcon className="h-3 w-3" />
				)}
			</button>

			{/* Dropdown content */}
			{isOpen && (
				<div id={panelId} className="absolute top-full right-0 mt-2 w-fit max-w-[calc(100vw-2rem)] max-h-[60dvh] overflow-y-auto border border-[#96B1AE] rounded-[36px] bg-white shadow-lg z-50">
					<div className="px-5 py-4 sm:px-6 sm:py-5">{children}</div>
				</div>
			)}
		</div>
	);
}

// FilterSection - Collapsible wrapper component for filter groups
interface FilterSectionProps {
	title: string;
	children: React.ReactNode;
	defaultOpen?: boolean;
	storageKey?: string; // Optional localStorage key for remembering state
}

export function FilterSection({
	title,
	children,
	defaultOpen = false,
	storageKey,
}: FilterSectionProps) {
	// Get initial state from localStorage if storageKey provided, otherwise use defaultOpen
	const getInitialState = () => {
		if (storageKey) {
			const stored = localStorage.getItem(storageKey);
			if (stored !== null) {
				return stored === "true";
			}
		}
		return defaultOpen;
	};

	const [isOpen, setIsOpen] = useState(getInitialState);

	// Save state to localStorage when it changes
	useEffect(() => {
		if (storageKey) {
			localStorage.setItem(storageKey, String(isOpen));
		}
	}, [isOpen, storageKey]);

	const toggleOpen = () => {
		setIsOpen(!isOpen);
	};

	return (
		<div className="border border-[#96B1AE] rounded-[36px] bg-white shadow-sm overflow-hidden">
			{/* Header with toggle button */}
			<button
				type="button"
				onClick={toggleOpen}
				className="w-full flex items-center justify-between px-3 py-2 text-left focus:outline-none focus:ring-2 focus:ring-[#183D47] focus:ring-offset-1 hover:bg-gray-50 transition-colors"
				aria-expanded={isOpen}
				aria-controls={`filter-section-${title
					.toLowerCase()
					.replace(/\s+/g, "-")}`}
			>
				<span className="text-sm font-medium text-gray-900">
					{title}
				</span>
				{isOpen ? (
					<ChevronUpIcon className="h-4 w-4 text-gray-500" />
				) : (
					<ChevronDownIcon className="h-4 w-4 text-gray-500" />
				)}
			</button>

			{/* Collapsible content */}
			{isOpen && (
				<div
					id={`filter-section-${title
						.toLowerCase()
						.replace(/\s+/g, "-")}`}
					className="px-3 pb-3 pt-2"
				>
					{children}
				</div>
			)}
		</div>
	);
}
