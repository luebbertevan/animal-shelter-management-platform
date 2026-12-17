import { useState, useRef, useEffect } from "react";
import { MagnifyingGlassIcon, XMarkIcon } from "@heroicons/react/24/outline";

interface SearchInputProps {
	value: string;
	onSearch: (searchTerm: string) => void;
	label: string;
	placeholder?: string;
	disabled?: boolean;
}

export default function SearchInput({
	value, onSearch, label, placeholder = label, disabled = false,
}: SearchInputProps) {
	const [localValue, setLocalValue] = useState(value);
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		setLocalValue(value);
	}, [value]);

	const search = () => onSearch(localValue.trim());

	return (
		<div className="flex min-w-0 flex-1 items-center gap-2">
			<div className="relative min-w-0 flex-1">
				<input
					ref={inputRef}
					type="text"
					role="searchbox"
					aria-label={label}
					enterKeyHint="search"
					value={localValue}
					onChange={event => setLocalValue(event.target.value)}
					onKeyDown={event => {
						if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
						event.preventDefault();
						search();
					}}
					placeholder={placeholder}
					disabled={disabled}
					className="min-h-11 w-full rounded-full border border-pink-300 bg-white px-11 py-2 text-base text-gray-900 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-pink-500 disabled:bg-gray-100"
				/>
				<button type="button" onClick={search} disabled={disabled} aria-label="Search"
					className="absolute inset-y-0 left-0 grid w-11 place-items-center rounded-full text-pink-700 focus:ring-2 focus:ring-pink-500 sm:hidden">
					<MagnifyingGlassIcon className="size-5" aria-hidden="true" />
				</button>
				<MagnifyingGlassIcon aria-hidden="true" className="pointer-events-none absolute left-3 top-3 hidden size-5 text-gray-500 sm:block" />
				{localValue && (
					<button type="button" aria-label="Clear search" disabled={disabled}
						className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-full text-gray-600 focus:ring-2 focus:ring-pink-500"
						onClick={() => {
							setLocalValue("");
							onSearch("");
							inputRef.current?.focus();
						}}>
						<XMarkIcon className="size-5" aria-hidden="true" />
					</button>
				)}
			</div>
			<button type="button" onClick={search} disabled={disabled}
				className="hidden min-h-11 rounded-full bg-pink-700 px-4 font-medium text-white hover:bg-pink-800 focus:ring-2 focus:ring-pink-500 disabled:opacity-50 sm:block">
				Search
			</button>
		</div>
	);
}
