import { useState } from "react";
import type { FormEvent } from "react";
import { useNavigate, useLocation, Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { isNetworkError, checkOfflineAndThrow } from "../lib/errorUtils";
import FormContainer from "../components/ui/FormContainer";
import Input from "../components/ui/Input";
import Button from "../components/ui/Button";
import ErrorMessage from "../components/ui/ErrorMessage";

export default function Login() {
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const { state } = useLocation();
	const navigate = useNavigate();

	const handleLogin = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		setLoading(true);
		setError(null);

		try {
			// Check if we're offline before making the request
			checkOfflineAndThrow();

			const { data, error: signInError } =
				await supabase.auth.signInWithPassword({
					email: email.trim(),
					password: password,
				});

			if (signInError) throw signInError;
			if (data.session) navigate("/dashboard", { replace: true });
			else setError("Could not log in. Please try again.");
		} catch (err) {
			setError(isNetworkError(err)
				? "Check your connection and try logging in again."
				: "Could not log in. Check your email and password. If you just signed up, confirm your email first.");
		} finally {
			setLoading(false);
		}
	};

	return (
		<FormContainer
			title="Log in"
			footer={
				<div className="text-center">
					<p className="text-sm text-[#395B62]">
						Don't have an account?{" "}
						<Link
							to="/signup"
							className="inline-flex min-h-11 min-w-11 items-center font-semibold text-[#183D47] underline underline-offset-4"
						>
							Sign up
						</Link>
					</p>
				</div>
			}
		>
			{state?.expiredLink && !error && (
				<div role="alert" className="mb-3 rounded-xl bg-[#FCF4E9] px-3 py-2 text-sm leading-5">
					<p className="font-semibold">This link is no longer valid.</p>
					If you already confirmed, log in below. Otherwise, open your latest email or ask your coordinator for help.
				</div>
			)}
			{state?.localLogout && (
				<p role="status" className="mb-4 text-sm">
					Signed out on this browser. We could not reach the server to revoke the session.
				</p>
			)}
			<form onSubmit={handleLogin} className="space-y-2.5 sm:space-y-4">
				<Input
					className="min-h-11 text-base"
					label="Email"
					type="email"
					autoComplete="username"
					value={email}
					onChange={(e) => setEmail(e.target.value)}
					required
					disabled={loading}
				/>

				<Input
					className="min-h-11 text-base"
					label="Password"
					type="password"
					autoComplete="current-password"
					value={password}
					onChange={(e) => setPassword(e.target.value)}
					required
					disabled={loading}
				/>

				{error && <div role="alert"><ErrorMessage>{error}</ErrorMessage></div>}

				<Button className="min-h-11" type="submit" disabled={loading}>
					{loading ? "Logging in..." : "Log in"}
				</Button>
			</form>
		</FormContainer>
	);
}
