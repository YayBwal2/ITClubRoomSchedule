"use client";

import { useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { EyeIcon, EyeSlashIcon } from "@phosphor-icons/react";
import { signInAndCreateSession } from "@/lib/firebase/auth-client";
import { requestPasswordReset } from "@/actions/passwords";
import { homePath } from "@/lib/permissions";
import { Profile } from "@/types/database";

export default function LoginPage() {
    const router = useRouter();
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    // "Forgot password?" swaps the form for a request to the Admins.
    const [forgot, setForgot] = useState(false);
    const [requestSent, setRequestSent] = useState<string | null>(null);

    const routeFor = (profile: Profile) =>
        profile.must_change_password
            ? "/new-password"
            : profile.role === "admin"
              ? "/admin"
              : homePath(profile);

    const showForgot = (on: boolean) => {
        setForgot(on);
        setErrorMessage(null);
        setRequestSent(null);
    };

    const handleRequest = async (e: React.SyntheticEvent) => {
        e.preventDefault();
        setErrorMessage(null);
        setIsSubmitting(true);
        try {
            const res = await requestPasswordReset(username);
            if (res.success) setRequestSent(res.message ?? "Request sent.");
            else setErrorMessage(res.error);
        } catch {
            setErrorMessage("Could not reach the server. Check your connection.");
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleSubmit = async (e: React.SyntheticEvent) => {
        e.preventDefault();
        setErrorMessage(null);
        setIsSubmitting(true);

        try {
            const profile = await signInAndCreateSession(username, password);
            router.push(routeFor(profile));
        } catch (err: unknown) {
            const message =
                err instanceof Error
                    ? err.message
                    : "Invalid username/email or password.";
            setErrorMessage(
                message.includes("auth/invalid-credential") ||
                    message.includes("auth/user-not-found") ||
                    message.includes("auth/wrong-password")
                    ? "Invalid email/username or password."
                    : message
            );
        } finally {
            setIsSubmitting(false);
        }
    };

    const fieldClass =
        "w-full h-11 rounded-xl border border-line bg-white px-3 text-base text-stone-950 outline-none focus:border-stone-950 focus:ring-1 focus:ring-stone-950";

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto">
            {/* The college's wave artwork */}
            <div
                className="fixed inset-0 -z-10 bg-cover bg-center bg-no-repeat"
                style={{ backgroundImage: "url('/login-bg.webp')" }}
            />

            <div data-animate="rise" className="my-auto w-full max-w-sm rounded-3xl border border-line bg-white px-6 py-8 sm:px-8">
                <Image
                    src="/s1st-portrait.png"
                    alt="Strategy First International College"
                    width={120}
                    height={125}
                    priority
                    className="mx-auto object-contain select-none"
                />
                <h1 className="mt-6 text-center text-xl font-bold text-stone-950">
                    Room booking
                </h1>

                {forgot ? (
                    <div className="mt-6 space-y-4">
                        <h2 className="text-base font-semibold text-stone-950">Forgot your password?</h2>
                        {requestSent ? (
                            <p role="status" className="rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
                                {requestSent}
                            </p>
                        ) : (
                            <form onSubmit={handleRequest} className="space-y-4">
                                <p className="text-sm text-stone-600">
                                    Enter your email or username. An Admin will set a temporary
                                    password and give it to you in person. You will choose your
                                    own password when you sign in with it.
                                </p>
                                <div>
                                    <label htmlFor="reset-username" className="mb-1 block text-sm text-stone-700">
                                        Email or username
                                    </label>
                                    <input
                                        type="text"
                                        id="reset-username"
                                        value={username}
                                        onChange={(e) => setUsername(e.target.value)}
                                        required
                                        maxLength={200}
                                        autoComplete="username"
                                        className={fieldClass}
                                    />
                                </div>
                                {errorMessage && (
                                    <p role="alert" className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
                                        {errorMessage}
                                    </p>
                                )}
                                <button
                                    type="submit"
                                    disabled={isSubmitting}
                                    className="h-11 w-full rounded-full bg-[#DE0808] hover:bg-[#C20707] text-base font-semibold text-white disabled:opacity-60 cursor-pointer"
                                >
                                    {isSubmitting ? "Sending..." : "Ask an Admin"}
                                </button>
                            </form>
                        )}
                        <button
                            type="button"
                            onClick={() => showForgot(false)}
                            className="w-full text-center text-sm text-stone-700 underline underline-offset-2 cursor-pointer"
                        >
                            Back to sign in
                        </button>
                    </div>
                ) : (
                <form onSubmit={handleSubmit} className="mt-6 space-y-4">
                    <div>
                        <label htmlFor="username" className="mb-1 block text-sm text-stone-700">
                            Email or username
                        </label>
                        <input
                            type="text"
                            name="username"
                            id="username"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            required
                            autoComplete="username"
                            className={fieldClass}
                        />
                    </div>

                    <div>
                        <label htmlFor="password" className="mb-1 block text-sm text-stone-700">
                            Password
                        </label>
                        <div className="relative">
                            <input
                                type={showPassword ? "text" : "password"}
                                name="password"
                                id="password"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                required
                                autoComplete="current-password"
                                className={`${fieldClass} pr-12`}
                            />
                            <button
                                type="button"
                                onClick={() => setShowPassword(!showPassword)}
                                className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-stone-500 hover:text-stone-950 cursor-pointer"
                                aria-label={showPassword ? "Hide password" : "Show password"}
                            >
                                {showPassword ? (
                                    <EyeSlashIcon className="w-5 h-5" aria-hidden="true" />
                                ) : (
                                    <EyeIcon className="w-5 h-5" aria-hidden="true" />
                                )}
                            </button>
                        </div>
                    </div>

                    {errorMessage && (
                        <p role="alert" className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
                            {errorMessage}
                        </p>
                    )}

                    <button
                        type="submit"
                        disabled={isSubmitting}
                        className="h-11 w-full rounded-full bg-[#DE0808] hover:bg-[#C20707] text-base font-semibold text-white disabled:opacity-60 cursor-pointer"
                    >
                        {isSubmitting ? "Signing in..." : "Sign in"}
                    </button>
                    <button
                        type="button"
                        onClick={() => showForgot(true)}
                        className="w-full text-center text-sm text-stone-700 underline underline-offset-2 cursor-pointer"
                    >
                        Forgot password?
                    </button>
                </form>
                )}
            </div>
        </div>
    );
}
