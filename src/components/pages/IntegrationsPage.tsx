import { CheckCircle2, CircleDashed, Lock } from 'lucide-react';
import { IntegrationItem } from '../../types';
import { ProviderMark } from '../ui/ProviderMark';
import { FeatureStatusLabel } from '../ui/FeatureStatus';

interface IntegrationsPageProps {
  integrations: IntegrationItem[];
  onToggleIntegration: (id: string) => void;
}

export function IntegrationsPage({ integrations, onToggleIntegration }: IntegrationsPageProps) {
  const connectedCount = integrations.filter((i) => i.connected).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <FeatureStatusLabel status="coming-soon" />
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="font-medium text-slate-400">
              Simulated toggles only · {connectedCount} of {integrations.length} active in demo
            </span>
          </div>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1.5">
            Integrations
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-3xl">
            Preview planned integrations with AI model providers, source repositories, and
            authorised coding agents.
          </p>
        </div>
      </div>

      {/* Zero-credential disclosure */}
      <div className="flex items-start gap-3 rounded-xl border border-[#353B46] bg-[#20242D] px-4 py-3.5 text-xs text-slate-300 leading-relaxed">
        <Lock className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
        <p>
          <strong className="text-white font-medium">Real integrations are not yet configured.</strong>{' '}
          For safety, this prototype never asks you to paste a real API key, token, or credential.
          Clicking Connect or Disconnect below only toggles simulated preview status in your browser.
        </p>
      </div>

      {/* Cards Grid */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
        {integrations.map((item) => {
          const markId = item.id as 'openai' | 'anthropic' | 'gemini' | 'github' | 'codex' | 'claude-code';
          return (
            <div
              key={item.id}
              className="rounded-xl border border-[#353B46] bg-[#20242D] p-5 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="h-10 w-10 rounded-lg bg-[#171A21] border border-[#353B46] flex items-center justify-center shrink-0">
                      <ProviderMark id={markId} className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-[15px] font-semibold text-white truncate">{item.name}</h2>
                      <p className="text-xs text-slate-500">{item.category}</p>
                    </div>
                  </div>
                </div>

                <p className="text-[13px] text-slate-300 leading-relaxed mt-4">
                  {item.description}
                </p>

                <ul className="mt-4 pt-4 border-t border-[#2E3440] space-y-1.5 text-xs text-slate-400">
                  {item.capabilities.map((cap) => (
                    <li key={cap} className="flex items-center gap-2">
                      <span className="h-1 w-1 rounded-full bg-slate-500 shrink-0" aria-hidden="true" />
                      <span>{cap}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-5 pt-4 border-t border-[#2E3440] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  {item.connected ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      Simulated connected
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400">
                      <CircleDashed className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      Not connected
                    </span>
                  )}
                  <p className="text-[11px] text-slate-500 mt-0.5 truncate">{item.setupMode}</p>
                </div>

                <button
                  type="button"
                  onClick={() => onToggleIntegration(item.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    item.connected
                      ? 'border border-[#3F4654] bg-[#171A21] text-slate-300 hover:bg-[#252A35] hover:text-white'
                      : 'bg-blue-600 text-white hover:bg-blue-500'
                  }`}
                >
                  {item.connected ? 'Disconnect' : 'Connect'}
                </button>
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
