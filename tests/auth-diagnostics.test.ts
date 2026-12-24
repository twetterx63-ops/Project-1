import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAuthError } from '../src/lib/firebase.ts';

function firebaseErr(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

test('classifyAuthError distinguishes user cancellation, popup blocked/closed, OAuth config, callback, network, and backend token errors', () => {
  const cancelled = classifyAuthError(
    firebaseErr('auth/cancelled-popup-request', 'Firebase: Cancelled popup request.')
  );
  assert.equal(cancelled.category, 'user_cancelled');
  assert.equal(cancelled.code, 'auth/cancelled-popup-request');

  const blocked = classifyAuthError(
    firebaseErr('auth/popup-blocked', 'Firebase: Popup blocked by browser.')
  );
  assert.equal(blocked.category, 'popup_blocked_or_closed');
  assert.match(blocked.title, /blocked/i);

  const closed = classifyAuthError(
    firebaseErr('auth/popup-closed-by-user', 'Firebase: Popup closed by user.')
  );
  assert.equal(closed.category, 'popup_blocked_or_closed');
  assert.equal(closed.code, 'auth/popup-closed-by-user');
  assert.match(closed.message, /callback/i);

  const unauthDomain = classifyAuthError(
    firebaseErr('auth/unauthorized-domain', 'Firebase: Domain not authorized.')
  );
  assert.equal(unauthDomain.category, 'oauth_config');
  assert.equal(unauthDomain.code, 'auth/unauthorized-domain');

  const opNotAllowed = classifyAuthError(
    firebaseErr('auth/operation-not-allowed', 'Firebase: Provider not enabled.')
  );
  assert.equal(opNotAllowed.category, 'oauth_config');

  const internal = classifyAuthError(
    firebaseErr('auth/internal-error', 'Firebase: Internal callback error.')
  );
  assert.equal(internal.category, 'callback_failure');
  assert.equal(internal.code, 'auth/internal-error');

  const storage = classifyAuthError(
    firebaseErr('auth/web-storage-unsupported', 'Storage disabled.')
  );
  assert.equal(storage.category, 'callback_failure');

  const network = classifyAuthError(
    firebaseErr('auth/network-request-failed', 'Network failure.')
  );
  assert.equal(network.category, 'network');

  const backend = classifyAuthError(
    firebaseErr('backend/token-verification-failed', 'Invalid or expired session token.')
  );
  assert.equal(backend.category, 'backend_token');
  assert.equal(backend.message, 'Invalid or expired session token.');
});
