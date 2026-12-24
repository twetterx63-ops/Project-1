import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Info,
  Layers,
  Lock,
  RefreshCw,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import { authFetch } from '../../lib/firebase';
import { SkeletonBlock } from '../ui/StateViews';

interface ConfigSummary {
  managedAiProvider: string;
  groqKeyConfigured: boolean;
  primaryModel: string;
  singleModelMode: boolean;
  primaryModelEligible: boolean;
  primaryModelIssue: string;
  allowlistMode: 'explicit_env' | 'backend_derived';
  fallbackModelsEnabled: boolean;
  automaticModelSwitching: boolean;
  byokEnabled: boolean;
  encryptionKeyConfigured: boolean;
  ollamaEnabled: boolean;
  defaults: {
    devMonthlyLimit: number;
    globalDailyRequestCap: number;
    globalRpm: number;
    globalTpm: number;
    perUserRpm: number;
    maxInputTokens: number;
    maxOutputTokens: number;
  };
}

interface ManagedStatusResponse {
  status: string;
  configured: boolean;
  configuredModel: string;
  configSummary?: ConfigSummary;
}

interface AiProviderConfigSectionProps {
  isAuthenticated: boolean;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

export function AiProviderConfigSection({
  isAuthenticated,
  onNotify,
}: AiProviderConfigSectionProps) {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ManagedStatusResponse | null>(null);
  const [showFutureOptions, setShowFutureOptions] = useState(false);

  const loadConfig = useCallback(async () => {
    if (!isAuthenticated) {
      setData(null);
      return;
    }
    setLoading(true);
    try {
      const res = await authFetch('/api/managed-ai/status');
      if (!res.ok) return;
      const json = (await res.json()) as ManagedStatusResponse;
      setData(json);
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const summary = data?.configSummary;

  return (
    <section
      aria-labelledby="ai-provider-config-heading"
      className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-[#17233A]">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-lg border border-blue-500/30 bg-blue-500/10 flex items-center justify-center shrink-0">
            <Cpu className="h-4 w-4 text-blue-400" aria-hidden="true" />
          </div>
          <div>
            <h2 id="ai-provider-config-heading" className="text-[15px] font-semibold text-white">
              AI Provider Configuration
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              Simplified single-model MVP configuration using Groq free tier with safe built-in
              defaults and zero automatic switching or fallback.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isAuthenticated && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadConfig()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#1C2942] bg-[#080E1C] hover:bg-[#10192D] text-xs font-medium text-slate-200 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          )}
        </div>
      </div>

      {!isAuthenticated ? (
        <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-4 text-xs text-slate-300 leading-relaxed flex items-start gap-2.5">
          <Info className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            Sign in to view live server-side provider status. Manual Prompt Builder works completely
            offline without any external AI configuration.
          </span>
        </div>
      ) : loading && !data ? (
        <SkeletonBlock className="h-28 w-full" />
      ) : (
        <div className="space-y-4">
          {/* Primary single-model status */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-3.5 space-y-1">
              <p className="text-[11px] text-slate-400">Managed provider</p>
              <p className="text-sm font-semibold text-white font-mono">
                {summary?.managedAiProvider ?? 'groq'}
              </p>
              <p className="text-[11px] text-slate-500">Single provider (no fallback)</p>
            </div>

            <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-3.5 space-y-1">
              <p className="text-[11px] text-slate-400">GROQ_API_KEY</p>
              <p className="text-sm font-semibold flex items-center gap-1.5">
                {summary?.groqKeyConfigured ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                    <span className="text-emerald-300">Detected</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                    <span className="text-amber-300">Not detected</span>
                  </>
                )}
              </p>
              <p className="text-[11px] text-slate-500">Server-only secret (hidden)</p>
            </div>

            <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-3.5 space-y-1">
              <p className="text-[11px] text-slate-400">Primary GROQ_MODEL</p>
              <p className="text-xs font-semibold text-white font-mono break-all">
                {summary?.primaryModel || 'Not set'}
              </p>
              <p className="text-[11px] text-slate-500">
                {summary?.singleModelMode
                  ? summary.primaryModelEligible
                    ? 'Locked primary model'
                    : 'Ineligible model ID'
                  : 'No backup model required'}
              </p>
            </div>

            <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-3.5 space-y-1">
              <p className="text-[11px] text-slate-400">Eligibility &amp; fallback</p>
              <p className="text-xs font-semibold text-slate-100">
                {summary?.allowlistMode === 'explicit_env' ? 'Explicit env allowlist' : 'Backend-derived'}
              </p>
              <p className="text-[11px] text-slate-500">Auto-switch: Off · Fallback: Off</p>
            </div>
          </div>

          {summary?.primaryModel && !summary.primaryModelEligible && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-950/20 px-3.5 py-2.5 text-xs text-red-200">
              <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{summary.primaryModelIssue}</span>
            </div>
          )}

          {/* Optional built-in conservative defaults */}
          {summary && (
            <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-4 space-y-2.5">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                <h3 className="text-xs font-semibold text-white">
                  Conservative Built-In Defaults (All Optional Env Vars)
                </h3>
              </div>
              <p className="text-[11.5px] text-slate-400 leading-relaxed">
                Omitting quota, rate-limit, allowlist, or BYOK encryption variables never blocks
                app startup. On HTTP 429 or limit exhaustion, requests stop cleanly with zero model
                or provider switching.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 pt-1 text-xs">
                <div className="rounded-md border border-[#17233A] bg-[#060B16] px-3 py-2">
                  <span className="block text-[10.5px] text-slate-500">Monthly / user</span>
                  <span className="font-mono font-medium text-slate-100">{summary.defaults.devMonthlyLimit}</span>
                </div>
                <div className="rounded-md border border-[#17233A] bg-[#060B16] px-3 py-2">
                  <span className="block text-[10.5px] text-slate-500">Global / day</span>
                  <span className="font-mono font-medium text-slate-100">{summary.defaults.globalDailyRequestCap}</span>
                </div>
                <div className="rounded-md border border-[#17233A] bg-[#060B16] px-3 py-2">
                  <span className="block text-[10.5px] text-slate-500">Global RPM</span>
                  <span className="font-mono font-medium text-slate-100">{summary.defaults.globalRpm}</span>
                </div>
                <div className="rounded-md border border-[#17233A] bg-[#060B16] px-3 py-2">
                  <span className="block text-[10.5px] text-slate-500">Global TPM</span>
                  <span className="font-mono font-medium text-slate-100">{summary.defaults.globalTpm}</span>
                </div>
                <div className="rounded-md border border-[#17233A] bg-[#060B16] px-3 py-2">
                  <span className="block text-[10.5px] text-slate-500">User RPM</span>
                  <span className="font-mono font-medium text-slate-100">{summary.defaults.perUserRpm}</span>
                </div>
                <div className="rounded-md border border-[#17233A] bg-[#060B16] px-3 py-2">
                  <span className="block text-[10.5px] text-slate-500">In / Out tok</span>
                  <span className="font-mono font-medium text-slate-100">
                    {summary.defaults.maxInputTokens}/{summary.defaults.maxOutputTokens}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Future Expansion: Additional Models & Providers */}
          <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-start gap-2.5">
                <Layers className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <h3 className="text-xs font-semibold text-white">
                    Configure Additional Models &amp; Providers (Future)
                  </h3>
                  <p className="text-[11.5px] text-slate-400 mt-0.5">
                    Keep your MVP minimal now. Enable secondary models, BYOK providers, or local
                    testing whenever you are ready.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const next = !showFutureOptions;
                  setShowFutureOptions(next);
                  if (next) {
                    onNotify(
                      'Future provider options',
                      'No extra keys or backup models are required for your Groq MVP.',
                      'info'
                    );
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#243452] bg-[#0B1222] hover:bg-[#10192D] text-xs font-medium text-slate-200 whitespace-nowrap self-start sm:self-auto"
              >
                <Lock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                <span>{showFutureOptions ? 'Hide options' : 'View expansion options'}</span>
              </button>
            </div>

            {showFutureOptions && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-[#17233A] text-xs">
                <div className="rounded-lg border border-[#17233A] bg-[#060B16] p-3.5 space-y-1.5">
                  <p className="font-semibold text-white">Additional Groq Models</p>
                  <p className="text-slate-400 leading-relaxed">
                    Currently single-model mode with no auto-switching. Later, set optional{' '}
                    <code className="text-slate-200">GROQ_ALLOWED_MODELS</code> to manage an explicit
                    multi-model list.
                  </p>
                  <p className="text-[11px] text-slate-500">Status: Optional (derived automatically)</p>
                </div>

                <div className="rounded-lg border border-[#17233A] bg-[#060B16] p-3.5 space-y-1.5">
                  <p className="font-semibold text-white">BYOK Providers</p>
                  <p className="text-slate-400 leading-relaxed">
                    OpenAI, Anthropic, and Gemini BYOK stay off by default. To enable later, set{' '}
                    <code className="text-slate-200">ENABLE_BYOK=true</code> and{' '}
                    <code className="text-slate-200">CREDENTIALS_ENCRYPTION_KEY</code> in server secrets.
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Status: {summary?.byokEnabled ? 'Enabled' : 'Disabled (default)'}
                  </p>
                </div>

                <div className="rounded-lg border border-[#17233A] bg-[#060B16] p-3.5 space-y-1.5">
                  <p className="font-semibold text-white">Local Ollama (Dev Only)</p>
                  <p className="text-slate-400 leading-relaxed">
                    Blocked in production. For local development later, set{' '}
                    <code className="text-slate-200">ENABLE_LOCAL_OLLAMA=true</code> on a loopback
                    endpoint.
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Status: {summary?.ollamaEnabled ? 'Enabled (dev)' : 'Disabled (default)'}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
