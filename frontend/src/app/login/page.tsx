'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import Image from 'next/image';
import { useAuth } from '@/contexts/AuthContext';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  HeartPulse,
  Eye,
  EyeOff,
  AlertCircle,
  X,
  Phone,
  Mail,
  Shield,
} from 'lucide-react';

const WORKSTATION_STORAGE_KEY = 'clinic_remembered_workstation';

interface DemoAccount {
  label: string;
  username: string;
  password: string;
}

const DEMO_ACCOUNTS: DemoAccount[] = [
  { label: 'Doctor', username: 'doctor', password: 'Doctor@123' },
  { label: 'Nurse', username: 'nurse', password: 'Nurse@123' },
  { label: 'Receptionist', username: 'receptionist', password: 'Reception@123' },
  { label: 'Lab Tech', username: 'labtech', password: 'Lab@123' },
  { label: 'Admin', username: 'admin', password: 'Admin@123' },
];

function getSafeRedirect(rawRedirect: string | null): string | null {
  if (!rawRedirect) return null;
  if (rawRedirect.startsWith('/') && !rawRedirect.startsWith('//')) {
    return rawRedirect;
  }
  return null;
}

function LoginContent() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberWorkstation, setRememberWorkstation] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);

  const [touched, setTouched] = useState<{ username: boolean; password: boolean }>({
    username: false,
    password: false,
  });
  const [submitError, setSubmitError] = useState('');
  const [loading, setLoading] = useState(false);

  const [showHelpModal, setShowHelpModal] = useState(false);
  const [showDemoAccounts, setShowDemoAccounts] = useState(false);

  const usernameInputRef = useRef<HTMLInputElement>(null);
  const helpCloseBtnRef = useRef<HTMLButtonElement>(null);

  const { login, isAuthenticated, loading: authLoading } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      const target = getSafeRedirect(searchParams.get('redirect')) || '/dashboard';
      router.replace(target);
    }
  }, [authLoading, isAuthenticated, router, searchParams]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(WORKSTATION_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { username?: string };
        if (parsed.username) {
          setUsername(parsed.username);
          setRememberWorkstation(true);
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }, []);

  useEffect(() => {
    if (!showHelpModal) return;
    helpCloseBtnRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowHelpModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showHelpModal]);

  const trimmedUsername = username.trim();
  const usernameError =
    touched.username && !trimmedUsername ? 'Enter your Staff ID.' : '';
  const passwordError =
    touched.password && !password ? 'Enter your password.' : '';

  const handlePasswordKeyEvent = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (typeof e.getModifierState === 'function') {
      setCapsLockOn(e.getModifierState('CapsLock'));
    }
  };

  const quickFillDemo = (account: DemoAccount) => {
    setUsername(account.username);
    setPassword(account.password);
    setTouched({ username: false, password: false });
    setSubmitError('');
    usernameInputRef.current?.focus();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouched({ username: true, password: true });
    setSubmitError('');

    if (!trimmedUsername || !password) {
      return;
    }

    setLoading(true);

    try {
      if (rememberWorkstation) {
        localStorage.setItem(
          WORKSTATION_STORAGE_KEY,
          JSON.stringify({ username: trimmedUsername, savedAt: new Date().toISOString() })
        );
      } else {
        localStorage.removeItem(WORKSTATION_STORAGE_KEY);
      }
    } catch {
      // Non-blocking storage preference
    }

    const result = await login(trimmedUsername, password);

    if (result.success) {
      const target = getSafeRedirect(searchParams.get('redirect')) || '/dashboard';
      router.push(target);
      return;
    }

    setSubmitError(
      result.error || 'Invalid Staff ID or password.'
    );
    setLoading(false);
  };

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden grid grid-cols-1 lg:grid-cols-12 bg-white text-slate-900">
      <a
        href="#staff-login-form"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-teal-700 focus:px-4 focus:py-2.5 focus:text-sm focus:font-medium focus:text-white focus:outline-none"
      >
        Skip to sign in
      </a>

      {/* Left Architectural Clinic Panel */}
      <aside
        aria-label="Clinic facility"
        className="hidden lg:block lg:col-span-6 xl:col-span-7 relative bg-slate-100 overflow-hidden"
      >
        <Image
          src="/images/clinic-interior.jpg"
          alt="Sunlit outpatient clinic reception counter and consultation corridor"
          fill
          priority
          sizes="(min-width: 1280px) 58vw, 50vw"
          className="object-cover object-center"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-slate-950/70 via-slate-950/15 to-transparent"
        />
        <div className="absolute inset-x-0 bottom-0 p-10 xl:p-12 text-white">
          <p className="text-xl xl:text-2xl font-medium tracking-tight max-w-md leading-snug">
            Outpatient clinical operations, from walk-in triage to discharge.
          </p>
          <p className="text-xs text-slate-200/90 mt-2 max-w-md leading-relaxed">
            Authorized clinic personnel only. Patient records accessed in this portal are logged under your Staff ID.
          </p>
        </div>
      </aside>

      {/* Right Focused Sign-In Column */}
      <main
        id="staff-login-form"
        className="lg:col-span-6 xl:col-span-5 flex flex-col justify-between px-6 py-6 sm:px-10 lg:px-12 xl:px-16 bg-white"
      >
        {/* Top Wordmark */}
        <header className="w-full max-w-[380px] mx-auto flex items-center space-x-2.5">
          <div className="h-8 w-8 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0">
            <HeartPulse className="h-4 w-4" aria-hidden="true" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-slate-900">
            Clinic Management System
          </span>
        </header>

        {/* Centered Sign-In Form */}
        <section
          aria-labelledby="login-heading"
          className="w-full max-w-[380px] mx-auto my-auto py-8"
        >
          <div className="mb-6">
            <h1
              id="login-heading"
              className="text-2xl font-semibold tracking-tight text-slate-900"
            >
              Staff sign in
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Enter your Staff ID and password to open your workstation.
            </p>
          </div>

          {submitError && (
            <div
              role="alert"
              aria-live="assertive"
              className="mb-5 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 flex items-start space-x-2.5 text-sm text-red-800"
            >
              <AlertCircle
                className="h-4 w-4 mt-0.5 shrink-0 text-red-700"
                aria-hidden="true"
              />
              <span>{submitError}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="username"
                className="block text-sm font-medium text-slate-700"
              >
                Staff ID
              </label>
              <input
                ref={usernameInputRef}
                id="username"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
                value={username}
                aria-invalid={Boolean(usernameError)}
                aria-describedby={usernameError ? 'username-error' : undefined}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (submitError) setSubmitError('');
                }}
                onBlur={() =>
                  setTouched((prev) => ({ ...prev, username: true }))
                }
                placeholder="Enter your Staff ID"
                className={`w-full min-h-[44px] rounded-lg border bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors duration-150 motion-reduce:transition-none focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                  usernameError
                    ? 'border-red-500 focus-visible:ring-red-500/30'
                    : 'border-slate-300 hover:border-slate-400 focus:border-teal-700 focus-visible:ring-teal-700/25'
                }`}
              />
              {usernameError && (
                <p
                  id="username-error"
                  role="alert"
                  className="text-xs font-medium text-red-700"
                >
                  {usernameError}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="password"
                  className="block text-sm font-medium text-slate-700"
                >
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => setShowHelpModal(true)}
                  className="text-xs font-medium text-teal-700 hover:text-teal-800 hover:underline rounded px-1 py-0.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
                >
                  Forgot password?
                </button>
              </div>

              <div className="relative">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  aria-invalid={Boolean(passwordError)}
                  aria-describedby={
                    passwordError
                      ? 'password-error'
                      : capsLockOn
                      ? 'capslock-hint'
                      : undefined
                  }
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (submitError) setSubmitError('');
                  }}
                  onKeyUp={handlePasswordKeyEvent}
                  onKeyDown={handlePasswordKeyEvent}
                  onBlur={() => {
                    setTouched((prev) => ({ ...prev, password: true }));
                    setCapsLockOn(false);
                  }}
                  placeholder="Enter your password"
                  className={`w-full min-h-[44px] rounded-lg border bg-white pl-3.5 pr-11 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors duration-150 motion-reduce:transition-none focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                    passwordError
                      ? 'border-red-500 focus-visible:ring-red-500/30'
                      : 'border-slate-300 hover:border-slate-400 focus:border-teal-700 focus-visible:ring-teal-700/25'
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] rounded-md flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors duration-150 motion-reduce:transition-none cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>

              {passwordError && (
                <p
                  id="password-error"
                  role="alert"
                  className="text-xs font-medium text-red-700"
                >
                  {passwordError}
                </p>
              )}

              {capsLockOn && !passwordError && (
                <p
                  id="capslock-hint"
                  className="text-xs font-medium text-amber-800"
                >
                  Caps Lock is on
                </p>
              )}
            </div>

            <label
              htmlFor="remember-workstation"
              className="inline-flex items-center space-x-2.5 min-h-[40px] cursor-pointer select-none"
            >
              <input
                id="remember-workstation"
                type="checkbox"
                checked={rememberWorkstation}
                onChange={(e) => setRememberWorkstation(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 accent-teal-700 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 focus-visible:ring-offset-2"
              />
              <span className="text-sm text-slate-700">
                Remember my Staff ID on this workstation
              </span>
            </label>

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-teal-700/60 disabled:cursor-not-allowed text-white text-sm font-medium transition-colors duration-150 motion-reduce:transition-none flex items-center justify-center space-x-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 focus-visible:ring-offset-2"
            >
              {loading ? (
                <>
                  <span
                    className="animate-spin motion-reduce:animate-none rounded-full h-4 w-4 border-2 border-white/30 border-t-white"
                    aria-hidden="true"
                  />
                  <span>Signing in...</span>
                </>
              ) : (
                <span>Sign in</span>
              )}
            </button>
          </form>

          {/* Quiet Support & Optional Demo Disclosure */}
          <div className="mt-6 flex items-center justify-between text-xs text-slate-600">
            <button
              type="button"
              onClick={() => setShowHelpModal(true)}
              className="hover:text-slate-900 hover:underline cursor-pointer rounded py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
            >
              Contact IT Admin
            </button>
            <button
              type="button"
              onClick={() => setShowDemoAccounts((prev) => !prev)}
              aria-expanded={showDemoAccounts}
              aria-controls="demo-accounts-panel"
              className="hover:text-slate-900 hover:underline cursor-pointer rounded py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
            >
              {showDemoAccounts ? 'Hide demo access' : 'Demo access'}
            </button>
          </div>

          {showDemoAccounts && (
            <div
              id="demo-accounts-panel"
              className="mt-3 pt-3 border-t border-slate-200 flex flex-wrap gap-1.5"
            >
              {DEMO_ACCOUNTS.map((account) => (
                <button
                  key={account.username}
                  type="button"
                  onClick={() => quickFillDemo(account)}
                  className="min-h-[34px] px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:border-slate-300 text-xs font-medium text-slate-700 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
                >
                  {account.label}
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Quiet Bottom Notice */}
        <footer className="w-full max-w-[380px] mx-auto flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>© 2026 Clinic Management System</span>
          <span>Sign out on shared workstations</span>
        </footer>
      </main>

      {/* Password & Account Recovery Dialog */}
      {showHelpModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="it-help-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowHelpModal(false);
            }
          }}
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full shadow-lg overflow-hidden">
            <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="flex items-center space-x-2">
                <Shield className="h-4 w-4 text-teal-700" aria-hidden="true" />
                <h2
                  id="it-help-title"
                  className="text-sm font-semibold text-slate-900"
                >
                  Password &amp; Account Recovery
                </h2>
              </div>
              <button
                ref={helpCloseBtnRef}
                type="button"
                onClick={() => setShowHelpModal(false)}
                aria-label="Close recovery dialog"
                className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-sm text-slate-700">
              <p className="leading-relaxed">
                Staff credentials are managed centrally by Clinic IT Administration and cannot be reset over public email.
              </p>

              <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 space-y-2.5 text-sm">
                <div className="flex items-center space-x-2.5 text-slate-800">
                  <Phone className="h-4 w-4 text-teal-700 shrink-0" aria-hidden="true" />
                  <span>
                    Internal Helpdesk Ext. <strong className="font-semibold">4100</strong>
                  </span>
                </div>
                <div className="flex items-center space-x-2.5 text-slate-800">
                  <Mail className="h-4 w-4 text-teal-700 shrink-0" aria-hidden="true" />
                  <span className="font-mono text-xs sm:text-sm">it-support@clinic.local</span>
                </div>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">
                Provide your Staff ID and department when contacting support to reactivate a locked account or receive a temporary password.
              </p>

              <button
                type="button"
                onClick={() => setShowHelpModal(false)}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 focus-visible:ring-offset-2"
              >
                Return to sign in
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-white flex items-center justify-center p-6">
          <span className="text-sm text-slate-600">Loading...</span>
        </div>
      }
    >
      <LoginContent />
    </Suspense>
  );
}
