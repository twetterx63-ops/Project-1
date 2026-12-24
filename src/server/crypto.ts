import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { ProviderKey } from './policyRules.ts';

export const CURRENT_KEY_VERSION = 1;
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export class CredentialConfigError extends Error {
  readonly statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'CredentialConfigError';
  }
}

export class CredentialDecryptError extends Error {
  readonly statusCode = 500;
  constructor(message: string) {
    super(message);
    this.name = 'CredentialDecryptError';
  }
}

export interface CredentialContext {
  workspaceId: number;
  ownerUserId: number;
  provider: ProviderKey;
  keyVersion?: number;
}

export interface EncryptedCredential {
  ciphertext: string; // base64
  iv: string; // base64
  authTag: string; // base64
  keyVersion: number;
  last4: string;
}

/**
 * Parses and validates the 32-byte server-only master encryption key.
 * Accepts either 64 hex characters or base64 decoding to exactly 32 bytes.
 * Fails safely if missing or invalid — never falls back to a weak or hardcoded key.
 */
export function parseMasterKey(raw?: string): Buffer {
  const value = (raw ?? process.env['CREDENTIALS_ENCRYPTION_KEY'] ?? '').trim();
  if (!value) {
    throw new CredentialConfigError(
      'Server credential encryption key (CREDENTIALS_ENCRYPTION_KEY) is not configured. BYOK storage is temporarily unavailable.'
    );
  }
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, 'hex');
  }
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length === 32 && decoded.toString('base64') === value.replace(/\s+/g, '')) {
    return decoded;
  }
  throw new CredentialConfigError(
    'Server credential encryption key (CREDENTIALS_ENCRYPTION_KEY) is invalid. Provide a 32-byte base64 or 64-character hex secret.'
  );
}

export function isEncryptionKeyConfigured(): boolean {
  try {
    parseMasterKey();
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds Additional Authenticated Data (AAD) bound strictly to
 * workspace, individual owner, provider, and key version.
 */
export function buildCredentialAad(ctx: CredentialContext): Buffer {
  const version = ctx.keyVersion ?? CURRENT_KEY_VERSION;
  return Buffer.from(
    `policyguard:ws:${ctx.workspaceId}:user:${ctx.ownerUserId}:provider:${ctx.provider}:v${version}`,
    'utf8'
  );
}

export function extractKeyLast4(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 4) return '••••';
  return trimmed.slice(-4);
}

export function maskApiKey(provider: ProviderKey, last4: string): string {
  const prefix = provider === 'openai' ? 'sk-' : provider === 'anthropic' ? 'sk-ant-' : 'AI';
  const safeLast4 = last4 && last4.length <= 4 ? last4 : '••••';
  return `${prefix}••••••${safeLast4}`;
}

export function encryptCredential(
  plaintextApiKey: string,
  ctx: CredentialContext,
  masterKeyOverride?: string
): EncryptedCredential {
  const trimmed = plaintextApiKey.trim();
  if (trimmed.length < 10) {
    throw new Error('API key appears too short to be valid.');
  }
  const key = parseMasterKey(masterKeyOverride);
  const keyVersion = ctx.keyVersion ?? CURRENT_KEY_VERSION;
  const iv = randomBytes(IV_BYTES);
  const aad = buildCredentialAad({ ...ctx, keyVersion });

  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyVersion,
    last4: extractKeyLast4(trimmed),
  };
}

export function decryptCredential(
  record: {
    ciphertext: string;
    iv: string;
    authTag: string;
    keyVersion: number;
  },
  ctx: CredentialContext,
  masterKeyOverride?: string
): string {
  const key = parseMasterKey(masterKeyOverride);
  const iv = Buffer.from(record.iv, 'base64');
  const authTag = Buffer.from(record.authTag, 'base64');
  const ciphertext = Buffer.from(record.ciphertext, 'base64');

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES || ciphertext.length === 0) {
    throw new CredentialDecryptError('Stored credential payload is malformed.');
  }

  const aad = buildCredentialAad({ ...ctx, keyVersion: record.keyVersion });
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    throw new CredentialDecryptError(
      'Unable to decrypt stored provider credential. It may have been tampered with or encrypted with a different key.'
    );
  }
}

/**
 * Strips potential leaked API keys or secret-like tokens from upstream error messages
 * before storing lastError or returning HTTP errors to the client.
 */
export function sanitizeErrorMessage(message: string, knownSecret?: string): string {
  let out = String(message || 'Provider request failed.');
  if (knownSecret && knownSecret.length >= 6) {
    out = out.split(knownSecret).join('[REDACTED_KEY]');
  }
  out = out
    .replace(/\bgsk_[a-zA-Z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\bsk-[a-zA-Z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\bAIza[a-zA-Z0-9_-]{12,}\b/g, '[REDACTED_KEY]')
    .replace(/\bBearer\s+[a-zA-Z0-9._-]{10,}\b/gi, 'Bearer [REDACTED]')
    .replace(/(api[_-]?key\s*[=:]\s*)["']?[^\s"',;]+["']?/gi, '$1[REDACTED]');
  return out.slice(0, 320);
}
