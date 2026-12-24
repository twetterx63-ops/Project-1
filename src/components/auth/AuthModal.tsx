import { useState } from 'react';
import { X, LogIn, Mail, Lock, User, AlertCircle, CheckCircle2, ExternalLink } from 'lucide-react';
import {
  classifyAuthError,
  isEmbeddedPreview,
  loginWithEmail,
  sendPasswordRecovery,
  signInWithGoogle,
  signUpWithEmail,
  verifyBackendSession,
  type ClassifiedAuthError,
} from '../../lib/firebase';
import { Logo } from '../ui/Logo';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export function AuthModal({ open, onClose, onSuccess }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorInfo, setErrorInfo] = useState<ClassifiedAuthError | null>(null);
  const [info, setInfo] = useState('');

  if (!open) return null;

  const clearFeedback = () => {
    setErrorInfo(null);
    setInfo('');
  };

  const handleGoogle = async () => {
    clearFeedback();
    setLoading(true);
    try {
      await signInWithGoogle();
      // Confirm the resulting Firebase ID token reaches Express and passes adminAuth.verifyIdToken
      await verifyBackendSession();
      onSuccess('Signed in with Google. Your private workspace is ready.');
      onClose();
    } catch (err) {
      setErrorInfo(classifyAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setLoading(true);
    try {
      if (mode === 'login') {
        await loginWithEmail(email.trim(), password);
        await verifyBackendSession();
        onSuccess('Welcome back. Your private workspace is loaded.');
        onClose();
      } else if (mode === 'register') {
        await signUpWithEmail(email.trim(), password, displayName);
        await verifyBackendSession();
        onSuccess('Account created. Your private workspace is ready.');
        onClose();
      } else {
        await sendPasswordRecovery(email.trim());
        setInfo('Password recovery email sent if an account exists for this address.');
      }
    } catch (err) {
      setErrorInfo(classifyAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  const showStandaloneLink =
    errorInfo?.category === 'popup_blocked_or_closed' ||
    errorInfo?.category === 'callback_failure';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pg-auth-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-[#3F4654] bg-[#20242D] p-6 shadow-2xl shadow-black/70 space-y-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <Logo className="h-6 w-6" />
            <h2 id="pg-auth-title" className="text-lg font-semibold text-white mt-3">
              {mode === 'login'
                ? 'Sign in to your workspace'
                : mode === 'register'
                  ? 'Create a Project 1 account'
                  : 'Reset your password'}
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Sign in to save your prompt history, projects, AI usage records, and policy checks.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="text-slate-400 hover:text-white p-1"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Google Sign-In (primary provisioned method) */}
        <button
          type="button"
          onClick={handleGoogle}
          disabled={loading}
          className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-lg bg-white text-slate-900 hover:bg-slate-100 disabled:opacity-50 text-sm font-semibold transition-colors"
        >
          <LogIn className="h-4 w-4" />
          <span>{loading ? 'Completing sign-in...' : 'Continue with Google'}</span>
        </button>

        <div className="flex items-center gap-3 text-[11px] text-slate-500">
          <div className="h-px flex-1 bg-[#353B46]" />
          <span>or use email</span>
          <div className="h-px flex-1 bg-[#353B46]" />
        </div>

        {errorInfo && (
          <div className="rounded-lg border border-red-500/40 bg-red-950/20 px-3 py-2.5 text-xs text-red-200 leading-relaxed space-y-1.5">
            <div className="flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-400" />
              <div className="space-y-1 min-w-0">
                <p className="font-semibold text-red-100">{errorInfo.title}</p>
                <p className="text-red-200/95">{errorInfo.message}</p>
                {errorInfo.code && errorInfo.code !== 'unknown' && (
                  <p className="font-mono text-[11px] text-red-300/80 break-all">
                    Code: {errorInfo.code}
                  </p>
                )}
                {showStandaloneLink && isEmbeddedPreview() && typeof window !== 'undefined' && (
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1 pt-0.5 font-medium text-blue-300 hover:text-blue-200 underline underline-offset-2"
                  >
                    <span>Open Project 1 in a new tab</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          </div>
        )}

        {info && (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/20 px-3 py-2.5 text-xs text-emerald-200 leading-relaxed">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
            <span>{info}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === 'register' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300 mb-1">
                Full name
              </label>
              <div className="relative">
                <User className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your name"
                  className="w-full rounded-lg border border-[#353B46] bg-[#101217] pl-9 pr-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1">
              Email address
            </label>
            <div className="relative">
              <Mail className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="w-full rounded-lg border border-[#353B46] bg-[#101217] pl-9 pr-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          {mode !== 'reset' && (
            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300 mb-1">
                Password
              </label>
              <div className="relative">
                <Lock className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full rounded-lg border border-[#353B46] bg-[#101217] pl-9 pr-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-sm font-medium text-white transition-colors"
          >
            {loading
              ? 'Please wait...'
              : mode === 'login'
                ? 'Sign in'
                : mode === 'register'
                  ? 'Create account'
                  : 'Send recovery email'}
          </button>
        </form>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#2E3440] text-xs text-slate-400">
          {mode === 'login' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  clearFeedback();
                }}
                className="hover:text-white transition-colors"
              >
                Create an account
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('reset');
                  clearFeedback();
                }}
                className="hover:text-white transition-colors"
              >
                Forgot password?
              </button>
            </>
          )}
          {mode !== 'login' && (
            <button
              type="button"
              onClick={() => {
                setMode('login');
                clearFeedback();
              }}
              className="hover:text-white transition-colors"
            >
              Back to sign in
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
