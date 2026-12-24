import { useState, useEffect, useMemo } from 'react';
import { Search, ExternalLink, BookOpen, CheckCircle2, AlertTriangle, Info } from 'lucide-react';
import { ProviderMark } from '../ui/ProviderMark';
import { FeatureStatusLabel } from '../ui/FeatureStatus';
import { providerDisplayName } from '../../utils/format';

interface PolicyLibraryRecord {
  id: number;
  slug: string;
  provider: 'openai' | 'anthropic' | 'gemini';
  title: string;
  category: string;
  officialSourceUrl: string;
  factualSummary: string;
  lastVerifiedDate: string;
  versionOrDate: string;
  verificationStatus: 'portal_verified' | 'requires_manual_review';
  applicableRegion: string;
}

export function PolicyLibraryPage() {
  const [policies, setPolicies] = useState<PolicyLibraryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState<'all' | 'openai' | 'anthropic' | 'gemini'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch('/api/policy-library')
      .then(async (res) => {
        if (!res.ok) throw new Error('Unable to load Policy Library from database.');
        const data = (await res.json()) as { policies: PolicyLibraryRecord[] };
        if (active) {
          setPolicies(data.policies ?? []);
          setError('');
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load Policy Library.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const categories = useMemo(
    () => Array.from(new Set(policies.map((p) => p.category))).sort(),
    [policies]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return policies.filter((item) => {
      const okProv = providerFilter === 'all' || item.provider === providerFilter;
      const okCat = categoryFilter === 'all' || item.category === categoryFilter;
      const okQ =
        !q ||
        item.title.toLowerCase().includes(q) ||
        item.factualSummary.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q);
      return okProv && okCat && okQ;
    });
  }, [policies, query, providerFilter, categoryFilter]);

  return (
    <div className="space-y-6">
      <div>
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <FeatureStatusLabel status="coming-soon" />
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="font-medium text-slate-400">
            Reference portals only · Full Policy Library planned for Stage 3
          </span>
        </div>
        <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-white mt-1.5">
          Policy Library
        </h1>
        <p className="text-sm text-slate-400 mt-1 max-w-3xl">
          Browse official OpenAI, Anthropic Claude, and Google Gemini policy portals with concise
          factual summaries. Full policy change tracking and intelligence features are not yet live.
        </p>
      </div>

      <div className="flex items-start gap-2.5 rounded-xl border border-[#1C2942] bg-[#0B1222] px-4 py-3 text-xs text-slate-300 leading-relaxed">
        <Info className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
        <p>
          Policy Library is marked <strong className="text-slate-100 font-medium">Coming Soon</strong>{' '}
          pending Stage 3 implementation. Currently, these cards link to verified official provider
          portals without automatic live policy syncing, version diffs, or fabricated quotations.
        </p>
      </div>

      {/* Filters */}
      <section className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-4 flex flex-col lg:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search policy title, category, or summary..."
            aria-label="Search policy library"
            className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] pl-9 pr-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value as typeof providerFilter)}
            aria-label="Filter by provider"
            className="rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="all">All providers</option>
            <option value="openai">OpenAI</option>
            <option value="anthropic">Anthropic Claude</option>
            <option value="gemini">Google Gemini</option>
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            className="rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="all">All categories</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-950/20 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-44 rounded-xl border border-[#1C2942] bg-[#0B1222] animate-pulse" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-10 text-center text-sm text-slate-400">
          No policy records match your current search and filter criteria.
        </div>
      ) : (
        <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((item) => (
            <article
              key={item.id}
              className="rounded-xl border border-[#1C2942] bg-[#0B1222] p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ProviderMark id={item.provider} className="h-4 w-4" />
                    <span className="text-xs font-medium text-slate-300">
                      {providerDisplayName(item.provider)}
                    </span>
                    <span className="text-slate-600">·</span>
                    <span className="text-xs text-slate-400">{item.category}</span>
                  </div>
                  {item.verificationStatus === 'portal_verified' ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" />
                      Official portal
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400">
                      <AlertTriangle className="h-3 w-3" />
                      Manual review
                    </span>
                  )}
                </div>

                <h2 className="text-[15px] font-semibold text-white">{item.title}</h2>
                <p className="text-[13px] text-slate-300 leading-relaxed">{item.factualSummary}</p>
              </div>

              <div className="pt-3 border-t border-[#17233A] flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="space-y-0.5 text-slate-500">
                  <p>Region: {item.applicableRegion} · Version: {item.versionOrDate}</p>
                  <p>Sync status: {item.lastVerifiedDate}</p>
                </div>

                <a
                  href={item.officialSourceUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#243452] bg-[#080E1C] hover:bg-[#10192D] text-xs font-medium text-blue-400 hover:text-blue-300 transition-colors whitespace-nowrap"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>Open source</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
