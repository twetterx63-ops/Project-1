import { useState, useEffect, useCallback } from 'react';
import {
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Clock,
  Loader2,
  Trash2,
  RefreshCw,
  Shield,
  ExternalLink,
  Info,
  Star,
} from 'lucide-react';
import { ProviderId } from '../../types';
import { authFetch } from '../../lib/firebase';
import { ProviderMark } from '../ui/ProviderMark';
import { ErrorBanner, SkeletonBlock } from '../ui/StateViews';

export interface VerifiedModelOption {
  id: string;
  displayName: string;
  provider: ProviderId;
  source: string;
  capabilities: string[];
}

export interface ConnectedProviderView {
  id: number;
  provider: ProviderId;
  credentialScope: string;
  keyLast4: string;
  keyMasked: string;
  status: 'verified' | 'error' | 'untested';
  lastError: string;
  lastTestedAt: string | null;
  availableModels: VerifiedModelOption[];
  modelsVerifiedAt: string | null;
  defaultModel: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

const PROVIDER_CARDS: {
  id: ProviderId;
  name: string;
  subtitle: string;
  keyPlaceholder: string;
  portalUrl: string;
  portalLabel: string;
}[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    subtitle: 'OpenAI Platform API key (separate from ChatGPT Plus/Pro)',
    keyPlaceholder: 'sk-proj-...',
    portalUrl: 'https://platform.openai.com/api-keys',
    portalLabel: 'OpenAI API keys',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    subtitle: 'Anthropic Console API key (separate from Claude Pro/Max)',
    keyPlaceholder: 'sk-ant-api03-...',
    portalUrl: 'https://console.anthropic.com/settings/keys',
    portalLabel: 'Anthropic Console',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    subtitle: 'Gemini Developer API key (separate from Gemini consumer plan)',
    keyPlaceholder: 'AIza...',
    portalUrl: 'https://aistudio.google.com/apikey',
    portalLabel: 'Google AI Studio keys',
  },
];

interface ConnectedProvidersSectionProps {
  isAuthenticated: boolean;
  onOpenAuth?: () => void;
  onProvidersChanged?: (connections: ConnectedProviderView[]) => void;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

export function ConnectedProvidersSection({
  isAuthenticated,
  onOpenAuth,
  onProvidersChanged,
  onNotify,
}: ConnectedProvidersSectionProps) {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [byokEnabled, setByokEnabled] = useState(false);
  const [encryptionConfigured, setEncryptionConfigured] = useState(true);
  const [connections, setConnections] = useState<ConnectedProviderView[]>([]);

  // Transient form inputs — cleared immediately on submit, never persisted in browser storage
  const [keyDrafts, setKeyDrafts] = useState<Record<ProviderId, string>>({
    openai: '',
    anthropic: '',
    gemini: '',
  });
  const [busyProvider, setBusyProvider] = useState<Record<string, string>>({});
  const [confirmDisconnect, setConfirmDisconnect] = useState<ProviderId | null>(null);

  const loadProviders = useCallback(async () => {
    if (!isAuthenticated) {
      setConnections([]);
      setLoadError('');
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const res = await authFetch('/api/providers');
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Failed to load providers (HTTP ${res.status}).`);
      }
      const data = (await res.json()) as {
        byokEnabled?: boolean;
        encryptionConfigured: boolean;
        connections: ConnectedProviderView[];
      };
      setByokEnabled(Boolean(data.byokEnabled));
      setEncryptionConfigured(Boolean(data.encryptionConfigured));
      setConnections(data.connections ?? []);
      onProvidersChanged?.(data.connections ?? []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load connected providers.');
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated, onProvidersChanged]);

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  const setProviderBusy = (provider: ProviderId, action: string) => {
    setBusyProvider((prev) => ({ ...prev, [provider]: action }));
  };

  const clearProviderBusy = (provider: ProviderId) => {
    setBusyProvider((prev) => {
      const next = { ...prev };
      delete next[provider];
      return next;
    });
  };

  const handleConnect = async (provider: ProviderId) => {
    const rawKey = keyDrafts[provider].trim();
    if (rawKey.length < 10) {
      onNotify('Invalid API key', 'Enter a valid provider API key before connecting.', 'warning');
      return;
    }
    // Clear key input immediately after capturing for transit so UI doesn't retain it
    setKeyDrafts((prev) => ({ ...prev, [provider]: '' }));
    setProviderBusy(provider, 'connecting');
    try {
      const res = await authFetch(`/api/providers/${provider}/connect`, {
        method: 'POST',
        body: JSON.stringify({ apiKey: rawKey, testNow: true }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        testOk?: boolean;
        connection?: ConnectedProviderView;
      };
      if (!res.ok) {
        onNotify('Could not connect provider', data.error || 'Connection failed.', 'danger');
        return;
      }
      await loadProviders();
      if (data.testOk) {
        onNotify(
          `${provider.charAt(0).toUpperCase() + provider.slice(1)} connected`,
          `Verified ${data.connection?.availableModels.length ?? 0} usable model(s). Key encrypted at rest.`,
          'success'
        );
      } else {
        onNotify(
          'Key saved with test warning',
          data.connection?.lastError || 'Check the key status below and re-test.',
          'warning'
        );
      }
    } finally {
      clearProviderBusy(provider);
    }
  };

  const handleTest = async (provider: ProviderId) => {
    setProviderBusy(provider, 'testing');
    try {
      const res = await authFetch(`/api/providers/${provider}/test`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        errorMessage?: string;
        models?: VerifiedModelOption[];
      };
      if (!res.ok) {
        onNotify('Connection test failed', data.error || 'Could not test saved credential.', 'danger');
        return;
      }
      await loadProviders();
      if (data.ok) {
        onNotify(
          'Connection verified',
          `Found ${data.models?.length ?? 0} accessible text-generation model(s).`,
          'success'
        );
      } else {
        onNotify('Connection failed', data.errorMessage || 'Provider rejected the saved key.', 'warning');
      }
    } finally {
      clearProviderBusy(provider);
    }
  };

  const handleUpdate = async (
    provider: ProviderId,
    patch: { isDefault?: boolean; defaultModel?: string }
  ) => {
    setProviderBusy(provider, 'updating');
    try {
      const res = await authFetch(`/api/providers/${provider}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        onNotify('Update failed', data.error || 'Could not update provider preference.', 'danger');
        return;
      }
      await loadProviders();
      onNotify(
        patch.isDefault ? 'Default provider updated' : 'Default model updated',
        'Saved to your personal provider settings.',
        'success'
      );
    } finally {
      clearProviderBusy(provider);
    }
  };

  const handleDisconnect = async (provider: ProviderId) => {
    setProviderBusy(provider, 'disconnecting');
    try {
      const res = await authFetch(`/api/providers/${provider}`, { method: 'DELETE' });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        onNotify('Disconnect failed', data.error || 'Could not remove credential.', 'danger');
        return;
      }
      setConfirmDisconnect(null);
      await loadProviders();
      onNotify(
        'Provider disconnected',
        `Deleted your encrypted ${provider} credential from PostgreSQL.`,
        'info'
      );
    } finally {
      clearProviderBusy(provider);
    }
  };

  return (
    <section
      id="connected-providers"
      aria-labelledby="pg-connected-providers-title"
      className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-[#17233A]">
        <div className="flex items-start gap-2.5">
          <KeyRound className="h-4 w-4 text-blue-400 shrink-0 mt-1" aria-hidden="true" />
          <div>
            <h2 id="pg-connected-providers-title" className="text-[15px] font-semibold text-white">
              Connected AI Providers (BYOK)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              Bring your own API key for OpenAI, Anthropic Claude, or Google Gemini to power the
              Prompt Engineering Studio. Connecting a provider is optional.
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-400 whitespace-nowrap shrink-0">
          <Shield className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Personal · Encrypted at rest</span>
        </span>
      </div>

      {/* Consumer subscription & billing disclosure */}
      <div className="flex items-start gap-2.5 rounded-lg border border-[#1C2942] bg-[#080E1C] px-4 py-3 text-xs text-slate-300 leading-relaxed">
        <Info className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <p>
            <strong className="font-medium text-white">API billing is separate from consumer subscriptions.</strong>{' '}
            ChatGPT Plus/Pro, Claude Pro/Max, and consumer Gemini plans do <strong className="font-medium text-white">not</strong> grant API access. PolicyGuard never asks for consumer account logins or OAuth access to those plans.
          </p>
          <p className="text-slate-400">
            Keys belong exclusively to your individual account, are encrypted server-side with
            AES-256-GCM (never saved in browser storage or logged), and are masked after saving.
          </p>
        </div>
      </div>

      {!isAuthenticated ? (
        <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-6 text-center space-y-3">
          <p className="text-sm font-medium text-slate-100">
            Sign in to connect your personal AI provider keys
          </p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            API credentials are scoped to your authenticated account inside PostgreSQL and are never
            accessible in Demo Environment.
          </p>
          {onOpenAuth && (
            <button
              type="button"
              onClick={onOpenAuth}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors"
            >
              Sign in
            </button>
          )}
        </div>
      ) : (
        <>
          {!byokEnabled && (
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-950/20 px-4 py-3 text-xs text-amber-100 leading-relaxed">
              <Info className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <strong className="font-semibold text-white">BYOK is currently disabled.</strong>{' '}
                OpenAI, Anthropic, and Gemini BYOK connections (plus local Ollama) are turned off in
                this Groq-only free-tier configuration (<code>MANAGED_AI_PROVIDER=groq</code>).
                Existing records remain preserved and Manual Prompt Builder stays available offline.
              </span>
            </div>
          )}

          {byokEnabled && !encryptionConfigured && (
            <ErrorBanner
              title="Server encryption secret not configured"
              message="CREDENTIALS_ENCRYPTION_KEY (32-byte base64 or 64-char hex) must be configured in server environment secrets before BYOK API keys can be stored safely."
            />
          )}

          {loadError && (
            <ErrorBanner
              title="Could not load connected providers"
              message={loadError}
              onRetry={() => void loadProviders()}
            />
          )}

          {loading && connections.length === 0 ? (
            <div className="space-y-3">
              {[1, 2, 3].map((n) => (
                <SkeletonBlock key={n} className="h-28 w-full" />
              ))}
            </div>
          ) : (
            <div className="space-y-4">
              {PROVIDER_CARDS.map((card) => {
                const conn = connections.find((c) => c.provider === card.id);
                const busyAction = busyProvider[card.id] ?? '';
                const isBusy = Boolean(busyAction);

                return (
                  <div
                    key={card.id}
                    className={`rounded-lg border p-4 space-y-3 transition-colors ${
                      conn?.isDefault
                        ? 'border-blue-500/45 bg-[#0C162B]'
                        : 'border-[#1C2942] bg-[#080E1C]'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="h-9 w-9 rounded-lg border border-[#1C2942] bg-[#0B1222] flex items-center justify-center shrink-0">
                          <ProviderMark id={card.id} className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-semibold text-white">{card.name}</h3>
                            {conn?.isDefault && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-300">
                                <Star className="h-3 w-3" aria-hidden="true" />
                                Default
                              </span>
                            )}
                            {conn ? (
                              conn.status === 'verified' ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                  Verified
                                </span>
                              ) : conn.status === 'error' ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-400">
                                  <AlertCircle className="h-3 w-3" aria-hidden="true" />
                                  Connection error
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400">
                                  <Clock className="h-3 w-3" aria-hidden="true" />
                                  Untested
                                </span>
                              )
                            ) : (
                              <span className="text-[11px] text-slate-500">Not connected</span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400 mt-0.5">{card.subtitle}</p>
                        </div>
                      </div>

                      <a
                        href={card.portalUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex items-center gap-1 text-[11.5px] font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0"
                      >
                        <span>{card.portalLabel}</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </div>

                    {conn && (
                      <div className="pt-3 border-t border-[#17233A] space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-mono text-slate-300">
                            Key: {conn.keyMasked}
                          </span>
                          <span className="text-slate-500">
                            Scope: Personal
                            {conn.lastTestedAt
                              ? ` · Tested ${new Date(conn.lastTestedAt).toLocaleString('en-IN', {
                                  day: '2-digit',
                                  month: 'short',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}`
                              : ''}
                          </span>
                        </div>

                        {conn.lastError && (
                          <p className="text-xs text-red-300 bg-red-950/25 border border-red-500/30 rounded-md px-3 py-2">
                            {conn.lastError}
                          </p>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                          <div>
                            <label
                              htmlFor={`pg-default-model-${card.id}`}
                              className="block text-[11.5px] font-medium text-slate-400 mb-1"
                            >
                              Default model ({conn.availableModels.length} verified)
                            </label>
                            {conn.availableModels.length > 0 ? (
                              <select
                                id={`pg-default-model-${card.id}`}
                                value={conn.defaultModel}
                                disabled={isBusy}
                                onChange={(e) =>
                                  void handleUpdate(card.id, { defaultModel: e.target.value })
                                }
                                className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs font-mono text-slate-100 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                              >
                                {conn.availableModels.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.displayName} ({m.id})
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <p className="text-xs text-slate-500 py-2">
                                Run Test connection to fetch verified models.
                              </p>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleTest(card.id)}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#243452] bg-[#0B1222] hover:bg-[#10192D] text-xs font-medium text-slate-200 disabled:opacity-50 whitespace-nowrap"
                            >
                              {busyAction === 'testing' ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>Test connection</span>
                            </button>

                            {!conn.isDefault && conn.status === 'verified' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleUpdate(card.id, { isDefault: true })}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-xs font-medium text-blue-300 disabled:opacity-50 whitespace-nowrap"
                              >
                                <Star className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Set default</span>
                              </button>
                            )}

                            {confirmDisconnect === card.id ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDisconnect(card.id)}
                                  className="px-2.5 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-medium text-white disabled:opacity-50 whitespace-nowrap"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmDisconnect(null)}
                                  className="px-2.5 py-2 rounded-lg border border-[#243452] text-xs text-slate-300 hover:bg-[#10192D]"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDisconnect(card.id)}
                                aria-label={`Disconnect ${card.name}`}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-500/35 text-xs font-medium text-red-300 hover:bg-red-950/30 disabled:opacity-50 whitespace-nowrap"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Disconnect</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Connect or replace key form */}
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleConnect(card.id);
                      }}
                      className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-[#17233A]"
                    >
                      <label htmlFor={`pg-key-input-${card.id}`} className="sr-only">
                        {conn ? `Replace ${card.name} API key` : `Enter ${card.name} API key`}
                      </label>
                      <input
                        id={`pg-key-input-${card.id}`}
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        disabled={!byokEnabled || !encryptionConfigured || isBusy}
                        value={keyDrafts[card.id]}
                        onChange={(e) =>
                          setKeyDrafts((prev) => ({ ...prev, [card.id]: e.target.value }))
                        }
                        placeholder={
                          !byokEnabled
                            ? 'Disabled in Groq-only free-tier mode'
                            : conn
                              ? `Paste a new key to replace (${card.keyPlaceholder})`
                              : card.keyPlaceholder
                        }
                        className="flex-1 rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                      />
                      <button
                        type="submit"
                        disabled={!byokEnabled || !encryptionConfigured || isBusy || keyDrafts[card.id].trim().length < 10}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0"
                      >
                        {busyAction === 'connecting' && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        )}
                        <span>{!byokEnabled ? 'Disabled' : conn ? 'Replace & test' : 'Connect & test'}</span>
                      </button>
                    </form>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
