interface FormContainerProps {
	title: string;
	subtitle?: string;
	children: React.ReactNode;
	footer?: React.ReactNode;
}

export default function FormContainer({ title, subtitle, children, footer }: FormContainerProps) {
	return (
		<main className="grid min-h-dvh place-items-center bg-[#FCFAF6] p-2 text-[#183D47] sm:p-6">
			<div className="w-full max-w-sm rounded-2xl border border-[#CCDBD8] bg-white px-4 py-3 sm:px-7 sm:py-6">
				<header className="mb-2 flex items-center gap-2 sm:mb-5">
					<img src="/co_kitty_coalition_logo.avif" alt="Colorado Kitty Coalition"
						className="size-11 shrink-0 object-contain sm:size-14" />
					<span translate="no" className="font-logo text-xl font-black sm:text-2xl">Fosty</span>
					<h1 className="ml-auto border-l-4 border-[#EAA977] pl-2 text-lg font-bold leading-tight sm:text-xl">
						{title}
					</h1>
				</header>
				{subtitle && <p className="mb-2 text-sm leading-5 text-[#395B62]">{subtitle}</p>}
				{children}
				{footer && <div className="mt-1 text-center text-sm text-[#395B62]">{footer}</div>}
			</div>
		</main>
	);
}
