import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  browserPopupRedirectResolver,
  signInWithPopup,
  signOut,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  updateProfile,
  type UserCredential,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export type AuthErrorCategory =
  | 'user_cancelled'
  | 'popup_blocked_or_closed'
  | 'oauth_config'
  | 'callback_failure'
  | 'network'
  | 'backend_token'
  | 'credentials'
  | 'unknown';

export interface ClassifiedAuthError {
  category: AuthErrorCategory;
  title: string;
  message: string;
  code: string;
  rawMessage: string;
}

export function isEmbeddedPreview(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function classifyAuthError(err: unknown): ClassifiedAuthError {
  const code =
    typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code) : 'unknown';
  const rawMessage =
    err instanceof Error && err.message
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Unexpected authentication error.';

  // 1. Explicit user cancellation / superseded popup
  if (code === 'auth/cancelled-popup-request' || code === 'auth/user-cancelled') {
    return {
      category: 'user_cancelled',
      title: 'Sign-in cancelled',
      message: 'The previous Google sign-in attempt was cancelled before completion. Click Continue with Google to try again.',
      code,
      rawMessage,
    };
  }

  // 2. Popup blocked or closed (including iframe/COOP/storage handoff interruption)
  if (code === 'auth/popup-blocked') {
    return {
      category: 'popup_blocked_or_closed',
      title: 'Popup blocked by browser',
      message:
        'Your browser blocked the Google sign-in popup. Allow popups for this site and click Continue with Google again.',
      code,
      rawMessage,
    };
  }

  if (code === 'auth/popup-closed-by-user') {
    const iframeHint = isEmbeddedPreview()
      ? ' This can happen inside an embedded preview iframe when browser privacy, COOP, or third-party cookie restrictions interrupt the popup callback. Try opening PolicyGuard directly in a standalone browser tab and signing in again.'
      : ' If this happened right after selecting your Google account, browser privacy shields or third-party cookie blocking may have interrupted the Firebase callback.';
    return {
      category: 'popup_blocked_or_closed',
      title: 'Sign-in window closed before completing authentication',
      message: `The Google sign-in popup closed before returning a credential.${iframeHint}`,
      code,
      rawMessage,
    };
  }

  // 3. OAuth / Firebase project configuration errors
  if (
    code === 'auth/unauthorized-domain' ||
    code === 'auth/operation-not-allowed' ||
    code === 'auth/invalid-api-key' ||
    code === 'auth/app-not-authorized' ||
    code === 'auth/invalid-oauth-client-id' ||
    code === 'auth/auth-domain-config-required'
  ) {
    const specific =
      code === 'auth/unauthorized-domain'
        ? `This origin (${typeof window !== 'undefined' ? window.location.hostname : 'unknown'}) is not in Firebase Authorized Domains.`
        : code === 'auth/operation-not-allowed'
          ? 'This sign-in provider is not enabled in Firebase Authentication Console.'
          : 'Firebase OAuth configuration rejected this request.';
    return {
      category: 'oauth_config',
      title: 'OAuth configuration error',
      message: `${specific} Check Firebase Authentication settings and authorized domains.`,
      code,
      rawMessage,
    };
  }

  // 4. Firebase callback / browser storage failures
  if (
    code === 'auth/internal-error' ||
    code === 'auth/web-storage-unsupported' ||
    code === 'auth/missing-initial-state' ||
    code === 'auth/account-exists-with-different-credential'
  ) {
    return {
      category: 'callback_failure',
      title: 'Authentication callback failed',
      message:
        'Firebase could not finish processing the OAuth callback. Check browser storage/cookie permissions or try opening the app in a standalone tab.',
      code,
      rawMessage,
    };
  }

  // 5. Network / rate limit failures
  if (code === 'auth/network-request-failed' || code === 'auth/too-many-requests') {
    return {
      category: 'network',
      title: 'Network or rate-limit error',
      message:
        code === 'auth/too-many-requests'
          ? 'Too many authentication attempts. Wait a moment and try again.'
          : 'Could not reach Google / Firebase authentication servers. Check your connection and retry.',
      code,
      rawMessage,
    };
  }

  // 6. Backend ID token verification failures
  if (code === 'backend/token-verification-failed' || code === 'backend/session-failed') {
    return {
      category: 'backend_token',
      title: 'Backend session verification failed',
      message: rawMessage,
      code,
      rawMessage,
    };
  }

  // 7. Email/password credential errors
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found'
  ) {
    return {
      category: 'credentials',
      title: 'Invalid credentials',
      message: 'Invalid email or password. Please check your credentials and try again.',
      code,
      rawMessage,
    };
  }
  if (code === 'auth/email-already-in-use') {
    return {
      category: 'credentials',
      title: 'Email already registered',
      message: 'An account with this email already exists. Try signing in instead.',
      code,
      rawMessage,
    };
  }
  if (code === 'auth/weak-password') {
    return {
      category: 'credentials',
      title: 'Weak password',
      message: 'Choose a password with at least 6 characters.',
      code,
      rawMessage,
    };
  }

  return {
    category: 'unknown',
    title: 'Authentication failed',
    message: rawMessage,
    code,
    rawMessage,
  };
}

function logAuthDiagnostic(stage: string, info: ClassifiedAuthError) {
  if (typeof console !== 'undefined' && import.meta.env.DEV) {
    console.warn('[PolicyGuard Auth Diagnostic]', {
      stage,
      category: info.category,
      code: info.code,
      embeddedIframe: isEmbeddedPreview(),
      origin: typeof window !== 'undefined' ? window.location.origin : 'server',
      authDomain: firebaseConfig.authDomain,
      message: info.rawMessage,
    });
  }
}

export async function signInWithGoogle(): Promise<UserCredential | { user: NonNullable<typeof auth.currentUser> }> {
  try {
    return await signInWithPopup(auth, googleAuthProvider, browserPopupRedirectResolver);
  } catch (err) {
    const code =
      typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code) : '';

    // Race-condition guard: Firebase sometimes closes the popup and reports
    // popup-closed-by-user right as auth.currentUser finishes updating.
    if (code === 'auth/popup-closed-by-user' || code === 'auth/internal-error') {
      await new Promise((resolve) => setTimeout(resolve, 600));
      if (auth.currentUser) {
        return { user: auth.currentUser };
      }
    }

    logAuthDiagnostic('google_popup_sign_in', classifyAuthError(err));
    throw err;
  }
}

export async function signUpWithEmail(email: string, password: string, displayName: string) {
  const credential = await createUserWithEmailAndPassword(auth, email, password);
  if (displayName.trim()) {
    await updateProfile(credential.user, { displayName: displayName.trim() });
  }
  return credential;
}

export const loginWithEmail = (email: string, password: string) =>
  signInWithEmailAndPassword(auth, email, password);

export const sendPasswordRecovery = (email: string) => sendPasswordResetEmail(auth, email);

export const logOut = () => signOut(auth);

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required. Please sign in.');
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}

export async function verifyBackendSession(): Promise<void> {
  const res = await authFetch('/api/me');
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    const err = new Error(
      body?.error || `Server rejected session verification (HTTP ${res.status}).`
    ) as Error & { code: string };
    err.code =
      res.status === 401 || res.status === 403
        ? 'backend/token-verification-failed'
        : 'backend/session-failed';
    throw err;
  }
}
