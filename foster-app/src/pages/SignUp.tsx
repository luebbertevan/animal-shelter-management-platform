import { useState } from "react";
import type { FormEvent } from "react";
import { useNavigate, Link } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { isNetworkError, checkOfflineAndThrow } from "../lib/errorUtils";
import FormContainer from "../components/ui/FormContainer";
import Input from "../components/ui/Input";
import Button from "../components/ui/Button";
import ErrorMessage from "../components/ui/ErrorMessage";

export default function SignUp() {
	const [name, setName] = useState("");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [passwordConfirm, setPasswordConfirm] = useState("");
	const [checkEmail, setCheckEmail] = useState(false);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const navigate = useNavigate();

	const handleSignUp = async (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		setLoading(true);
		setError(null);

		if (!name.trim()) {
			setError("Enter your name.");
			setLoading(false);
			return;
		}

		if (password.length < 6) {
			setError("Password must be at least 6 characters long.");
			setLoading(false);
			return;
		}

		if (password !== passwordConfirm) {
			setError("Passwords do not match.");
			setLoading(false);
			return;
		}

		try {
			// Check if we're offline before making the request
			checkOfflineAndThrow();

			const { data, error: signUpError } = await supabase.auth.signUp({
				email: email.trim(),
				password: password,
				options: {
					data: {
						full_name: name.trim(),
					},
				},
			});

			if (signUpError) {
				throw signUpError;
			} else if (data.session) {
				navigate("/dashboard", { replace: true });
			} else {
				setPassword("");
				setPasswordConfirm("");
				setCheckEmail(true);
			}
		} catch (err) {
			setError(isNetworkError(err)
				? "Check your connection and try signing up again."
				: "Could not sign up. Check your approved email or ask your coordinator for help.");
		} finally {
			setLoading(false);
		}
	};

	if (checkEmail) {
		return (
			<FormContainer title="Check your email">
				<p role="status" className="mb-4 text-sm">
					Follow the confirmation link in your email, then log in.
					If it does not arrive, check your spam folder or ask your coordinator for help.
				</p>
				<Link to="/login" className="inline-flex min-h-11 min-w-11 items-center font-semibold underline underline-offset-4">Log in</Link>
			</FormContainer>
		);
	}

	return (
		<FormContainer
			title="Sign up"
			subtitle="Use the email your coordinator approved for fostering."
			footer={
				<div className="text-center">
					<p className="text-sm text-[#395B62]">
						Already have an account?{" "}
						<Link
							to="/login"
							className="inline-flex min-h-11 min-w-11 items-center font-semibold text-[#183D47] underline underline-offset-4"
						>
							Log in
						</Link>
					</p>
				</div>
			}
		>
			<form onSubmit={handleSignUp} className="space-y-2 sm:space-y-4">
				<Input
					className="min-h-11 text-base"
					label="Name"
					type="text"
					name="full_name"
					autoComplete="name"
					value={name}
					onChange={(e) => setName(e.target.value)}
					required
					disabled={loading}
				/>

				<Input
					className="min-h-11 text-base"
					label="Email"
					type="email"
					autoComplete="email"
					value={email}
					onChange={(e) => setEmail(e.target.value)}
					required
					disabled={loading}
				/>

				<Input
					className="min-h-11 text-base"
					label="Password"
					aria-describedby="password-tip"
					type="password"
					autoComplete="new-password"
					value={password}
					onChange={(e) => setPassword(e.target.value)}
					required
					disabled={loading}
					minLength={6}
				/>
				<p id="password-tip" className="text-sm text-[#395B62]">Use at least 6 characters.</p>

				<Input
					className="min-h-11 text-base"
					label="Confirm Password"
					type="password"
					autoComplete="new-password"
					value={passwordConfirm}
					onChange={(e) => setPasswordConfirm(e.target.value)}
					required
					disabled={loading}
				/>

				{error && <div role="alert"><ErrorMessage>{error}</ErrorMessage></div>}

				<Button className="min-h-11" type="submit" disabled={loading}>
					{loading ? "Creating account..." : "Sign up"}
				</Button>
			</form>
		</FormContainer>
	);
}
