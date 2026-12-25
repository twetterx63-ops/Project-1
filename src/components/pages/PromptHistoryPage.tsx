import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  Copy,
  Download,
  History,
  Info,
  LogIn,
  RefreshCw,
  Search,
  Trash2,
  Wand2,
} from 'lucide-react';
import { PageId, ProviderId } from '../../types';
import { authFetch } from '../../lib/firebase';
import { downloadCSV, formatINR, providerDisplayName } from '../../utils/format';
import { AuthViewStatus } from '../ui/FeatureStatus';
import { EmptyState, ErrorBanner, SkeletonBlock } from '../ui/StateViews';

type AnyRefinementProvider = ProviderId | 'groq' | 'ollama';
type AnyTargetProvider = ProviderId | 'generic';

interface PromptHistoryItem {
  id: number;
  refinementMode?: 'managed' | 'byok' | 'ollama' | 'manual';
  billingSource?: 'free_tier_groq' | 'local_ollama' | 'user_byok' | 'none';
  refinementProvider: AnyRefinementProvider;
  refinementModel: string;
  targetProvider: AnyTargetProvider;
  targetModel: string;
  actionType: string;
  style: string;
  originalPrompt: string;
  improvedPrompt: string;
  promptStored: boolean;
  promptPreview: string;
  explanation: string;
  keyChanges: string[];
  targetedAspects: string[];
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostInr: number | null;
  aiConsentUsed: boolean;
  createdAt: string;
}

interface PromptHistoryPageProps {
  authStatus: AuthViewStatus;
  isAuthenticated: boolean;
  onOpenAuth: () => void;
  onNavigate: (page: PageId) => void;
  onOpenInPromptIntelligence: (prompt: string) => void;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

type DateGroupLabel = 'Today' | 'Yesterday' | 'Previous 7 Days' | 'Older';

function getDateGroup(iso: string): DateGroupLabel {
  const date = new Date(iso);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfItem = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.floor((startOfToday - startOfItem) / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays <= 7) return 'Previous 7 Days';
  return 'Older';
}

function getReadableTitle(item: PromptHistoryItem): string {
  const source = (item.originalPrompt || item.promptPreview || '').trim().replace(/\s+/g, ' ');
  if (source) {
    return source.length > 64 ? `${source.slice(0, 61)}...` : source;
  }
  const actionMap: Record<string, string> = {
    improve: 'Prompt improvement',
    structured: 'Structured prompt',
    concise: 'Concise rewrite',
    detailed: 'Detailed expansion',
    reasoning: 'Reasoning prompt',
    coding: 'Coding prompt',
    research: 'Research prompt',
  };
  return actionMap[item.actionType] || 'Saved refinement';
}

function providerLabel(p: AnyRefinementProvider | AnyTargetProvider): string {
  if (p === 'groq') return 'Groq';
  if (p === 'ollama') return 'Local Ollama';
  if (p === 'generic') return 'General AI';
  return providerDisplayName(p);
}

function modeLabel(mode?: string): string {
  switch (mode) {
    case 'managed':
      return 'Project 1 AI';
    case 'byok':
      return 'Your API key';
    case 'ollama':
      return 'Local Ollama';
    case 'manual':
      return 'Manual';
    default:
      return 'Refinement';
  }
}

export function PromptHistoryPage({
  authStatus,
  isAuthenticated,
  onOpenAuth,
  onNavigate,
  onOpenInPromptIntelligence,
  onNotify,
}: PromptHistoryPageProps) {
  const [items, setItems] = useState<PromptHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [storageFilter, setStorageFilter] = useState<'all' | 'full' | 'metadata'>('all');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [showTechDetails, setShowTechDetails] = useState(false);

  const isLive = isAuthenticated && authStatus === 'authenticated';

  const loadHistory = useCallback(async () => {
    if (!isLive) {
      setItems([]);
      setError('');
      setSelectedId(null);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await authFetch('/api/prompt-studio/history');
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Failed to load prompt history (HTTP ${res.status}).`);
      }
      const data = (await res.json()) as { history?: PromptHistoryItem[] };
      const list = Array.isArray(data.history) ? data.history : [];
      setItems(list);
      setSelectedId((prev) => {
        if (prev && list.some((i) => i.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load prompt history.');
    } finally {
      setLoading(false);
    }
  }, [isLive]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (modeFilter !== 'all' && (item.refinementMode || 'managed') !== modeFilter) {
        return false;
      }
      if (storageFilter === 'full' && !item.promptStored) return false;
      if (storageFilter === 'metadata' && item.promptStored) return false;
      if (!q) return true;
      return (
        item.promptPreview.toLowerCase().includes(q) ||
        item.originalPrompt.toLowerCase().includes(q) ||
        item.improvedPrompt.toLowerCase().includes(q) ||
        item.actionType.toLowerCase().includes(q) ||
        item.style.toLowerCase().includes(q)
      );
    });
  }, [items, query, modeFilter, storageFilter]);

  const grouped = useMemo(() => {
    const order: DateGroupLabel[] = ['Today', 'Yesterday', 'Previous 7 Days', 'Older'];
    const map = new Map<DateGroupLabel, PromptHistoryItem[]>();
    for (const label of order) map.set(label, []);
    for (const item of filtered) {
      const group = getDateGroup(item.createdAt);
      map.get(group)!.push(item);
    }
    return order
      .map((label) => ({ label, entries: map.get(label)! }))
      .filter((g) => g.entries.length > 0);
  }, [filtered]);

  const selected = filtered.find((i) => i.id === selectedId) ?? filtered[0] ?? null;

  const handleCopy = async (id: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
      onNotify('Copied to clipboard', 'Prompt copied and ready to use.', 'info');
    } catch {
      onNotify('Copy failed', 'Select the text manually to copy.', 'warning');
    }
  };

  const handleDelete = async (id: number) => {
    setDeletingId(id);
    try {
      const res = await authFetch(`/api/prompt-studio/history/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        onNotify('Delete failed', 'Could not delete prompt history record.', 'danger');
        return;
      }
      setItems((prev) => {
        const next = prev.filter((item) => item.id !== id);
        if (selectedId === id) {
          setSelectedId(next[0]?.id ?? null);
        }
        return next;
      });
      onNotify('Deleted', 'Prompt entry permanently removed.', 'info');
    } finally {
      setDeletingId(null);
    }
  };

  const handleExportHistoryCsv = () => {
    if (filtered.length === 0) return;
    downloadCSV(
      'project1-prompt-history.csv',
      [
        'Date',
        'Storage',
        'Action',
        'Style',
        'Target Provider',
        'Original Prompt',
        'Improved Prompt',
        'Explanation',
      ],
      filtered.map((item) => [
        item.createdAt,
        item.promptStored ? 'Full content' : 'Metadata only',
        item.actionType,
        item.style,
        providerLabel(item.targetProvider),
        item.promptStored ? item.originalPrompt : item.promptPreview,
        item.promptStored ? item.improvedPrompt : '',
        item.explanation,
      ])
    );
    onNotify('History exported', `Exported ${filtered.length} prompt entry(s).`, 'success');
  };

  return (
    <div className="w-full max-w-[1400px] mx-auto space-y-6 py-2">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold tracking-tight text-[#E8ECF3]">
            Prompt History
          </h1>
          <p className="text-[15px] text-[#A9B1C0] mt-1 max-w-2xl">
            Your personal library of prompt refinements, separate from conversation history.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isLive && filtered.length > 0 && (
            <button
              type="button"
              onClick={handleExportHistoryCsv}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-[#353B46] bg-[#20242D] hover:bg-[#282D38] text-[13px] font-medium text-[#E8ECF3] whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export CSV</span>
            </button>
          )}
          {isLive && (
            <button
              type="button"
              onClick={() => void loadHistory()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-[#353B46] bg-[#20242D] hover:bg-[#282D38] text-[13px] font-medium text-[#E8ECF3] disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('overview')}
            className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[13px] font-medium text-white whitespace-nowrap"
          >
            <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New refinement</span>
          </button>
        </div>
      </div>

      {!isLive ? (
        <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-8">
          <EmptyState
            icon={<History className="h-5 w-5 text-[#5687ED]" aria-hidden="true" />}
            title="Sign in to view your prompt library"
            description="No sample history is shown here. Sign in to browse refinements saved privately under your account."
            action={
              <button
                type="button"
                onClick={onOpenAuth}
                className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[13px] font-medium text-white"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sign in</span>
              </button>
            }
          />
        </div>
      ) : (
        <>
          {error && (
            <ErrorBanner
              title="Could not load prompt history"
              message={error}
              onRetry={() => void loadHistory()}
            />
          )}

          {/* Privacy transparency note aligned with verified backend behaviour */}
          <div className="flex items-start gap-2.5 text-[13px] text-[#A9B1C0] leading-relaxed">
            <Info className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5" aria-hidden="true" />
            <p>
              Metadata-only entries still keep a short secret-redacted preview snippet in the
              current backend (even after the retention window clears full text). Deleting an entry
              removes it completely.
            </p>
          </div>

          {/* Search & filters */}
          <div className="flex flex-col md:flex-row md:items-center gap-3">
            <div className="relative flex-1 max-w-md">
              <Search
                className="h-4 w-4 text-[#8690A2] absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search saved prompts..."
                aria-label="Search prompt history"
                className="w-full h-9 rounded-lg border border-[#353B46] bg-[#20242D] pl-9 pr-3 text-[13.5px] text-[#E8ECF3] placeholder:text-[#8690A2] focus:border-[#5687ED] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[#171A21]">
                {[
                  { id: 'all', label: 'All' },
                  { id: 'managed', label: 'Project 1 AI' },
                  { id: 'byok', label: 'API key' },
                  { id: 'ollama', label: 'Ollama' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setModeFilter(opt.id)}
                    className={`px-2.5 py-1 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                      modeFilter === opt.id
                        ? 'bg-[#282D38] text-[#E8ECF3]'
                        : 'text-[#A9B1C0] hover:text-[#E8ECF3]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <select
                value={storageFilter}
                onChange={(e) => setStorageFilter(e.target.value as typeof storageFilter)}
                aria-label="Filter by stored content"
                className="h-9 rounded-lg border border-[#353B46] bg-[#20242D] px-3 text-[12.5px] text-[#E8ECF3] focus:border-[#5687ED] focus:outline-none"
              >
                <option value="all">All records</option>
                <option value="full">Full content</option>
                <option value="metadata">Metadata only</option>
              </select>
            </div>
          </div>

          {loading && items.length === 0 ? (
            <div className="space-y-3">
              <SkeletonBlock className="h-20 w-full" />
              <SkeletonBlock className="h-20 w-full" />
              <SkeletonBlock className="h-20 w-full" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-8">
              <EmptyState
                icon={<History className="h-5 w-5 text-[#5687ED]" aria-hidden="true" />}
                title={items.length === 0 ? 'No prompt refinements saved yet' : 'No matching entries'}
                description={
                  items.length === 0
                    ? 'Improve a prompt to start building your personal prompt library.'
                    : 'Try clearing your search query or adjusting the filters.'
                }
                action={
                  items.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => onNavigate('overview')}
                      className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[13px] font-medium text-white"
                    >
                      <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Improve a prompt</span>
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
              {/* Date-grouped list */}
              <div className="xl:col-span-2 rounded-xl border border-[#353B46] bg-[#20242D] max-h-[680px] overflow-y-auto divide-y divide-[#2E3440]">
                {grouped.map((group) => (
                  <div key={group.label}>
                    <p className="sticky top-0 bg-[#171A21] px-4 py-2 text-[12px] font-medium text-[#8690A2] border-b border-[#282D37]">
                      {group.label}
                    </p>
                    <div className="divide-y divide-[#282D37]">
                      {group.entries.map((item) => {
                        const active = selected?.id === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setSelectedId(item.id);
                              setShowTechDetails(false);
                            }}
                            className={`w-full text-left px-4 py-3.5 space-y-1 transition-colors ${
                              active ? 'bg-[#2E3442]' : 'hover:bg-[#282D38]'
                            }`}
                          >
                            <p className="text-[14px] font-medium text-[#E8ECF3] line-clamp-1">
                              {getReadableTitle(item)}
                            </p>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-[#8690A2]">
                              <span>{item.promptStored ? 'Full content' : 'Metadata only'}</span>
                              <span aria-hidden="true">·</span>
                              <span className="capitalize">{item.style}</span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">
                                {new Date(item.createdAt).toLocaleDateString('en-IN', {
                                  day: '2-digit',
                                  month: 'short',
                                })}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {/* Detail panel */}
              {selected && (
                <div className="xl:col-span-3 rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#2E3440]">
                    <div className="space-y-1 min-w-0">
                      <h2 className="text-[18px] font-semibold text-[#E8ECF3] leading-snug">
                        {getReadableTitle(selected)}
                      </h2>
                      <p className="text-[13px] text-[#8690A2]">
                        {new Date(selected.createdAt).toLocaleString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        {' · '}
                        {selected.promptStored ? 'Full content stored' : 'Metadata only'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {selected.promptStored && selected.originalPrompt && (
                        <button
                          type="button"
                          onClick={() => onOpenInPromptIntelligence(selected.originalPrompt)}
                          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#282D38] text-[12.5px] font-medium text-[#E8ECF3] whitespace-nowrap"
                        >
                          <Wand2 className="h-3.5 w-3.5 text-[#5687ED]" aria-hidden="true" />
                          <span>Refine again</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled
                        title="Pinning Important Prompts is not yet supported by the backend."
                        aria-label="Mark as Important (coming soon)"
                        className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-[#353B46] text-[12.5px] text-[#8690A2] cursor-not-allowed opacity-70 whitespace-nowrap"
                      >
                        <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="hidden sm:inline">Important</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(selected.id)}
                        disabled={deletingId === selected.id}
                        aria-label={`Delete prompt history entry ${selected.id}`}
                        className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-[#353B46] text-[#A9B1C0] hover:text-red-300 hover:border-red-500/40 hover:bg-red-950/20 disabled:opacity-50 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {!selected.promptStored ? (
                    <div className="rounded-lg bg-[#171A21] p-4 space-y-1.5 text-[13.5px] text-[#A9B1C0] leading-relaxed">
                      <p className="font-medium text-[#E8ECF3]">Metadata-only record</p>
                      <p>
                        Full original and improved prompt text are not stored for this entry based
                        on your retention settings.
                      </p>
                      {selected.promptPreview && (
                        <p className="pt-2 border-t border-[#282D37] text-[13px] text-[#8690A2]">
                          Stored redacted preview: &ldquo;{selected.promptPreview}&rdquo;
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="space-y-1.5">
                        <p className="text-[12px] font-medium text-[#8690A2]">Original prompt</p>
                        <div className="rounded-lg bg-[#171A21] p-4 text-[14px] text-[#A9B1C0] whitespace-pre-wrap leading-relaxed">
                          {selected.originalPrompt || 'Not stored'}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[12px] font-medium text-[#5687ED]">Improved prompt</p>
                          {selected.improvedPrompt && (
                            <button
                              type="button"
                              onClick={() => void handleCopy(selected.id, selected.improvedPrompt)}
                              className="inline-flex items-center gap-1 text-[12.5px] text-[#A9B1C0] hover:text-[#E8ECF3] transition-colors"
                            >
                              {copiedId === selected.id ? (
                                <>
                                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                                  <span className="text-emerald-400">Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                        <div className="rounded-lg border border-[#5687ED]/40 bg-[#171A21] p-4 text-[14px] text-[#E8ECF3] whitespace-pre-wrap leading-relaxed">
                          {selected.improvedPrompt || 'Not stored'}
                        </div>
                      </div>
                    </div>
                  )}

                  {selected.explanation && (
                    <div className="space-y-1.5">
                      <p className="text-[12px] font-medium text-[#8690A2]">Why it improved</p>
                      <p className="text-[14px] text-[#A9B1C0] leading-relaxed">
                        {selected.explanation}
                      </p>
                    </div>
                  )}

                  {selected.keyChanges.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[12px] font-medium text-[#8690A2]">Key changes</p>
                      <ul className="space-y-1 text-[13.5px] text-[#A9B1C0] list-disc pl-5">
                        {selected.keyChanges.map((change, idx) => (
                          <li key={idx}>{change}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Technical metadata tucked inside expandable disclosure */}
                  <div className="pt-2 border-t border-[#2E3440]">
                    <button
                      type="button"
                      onClick={() => setShowTechDetails((v) => !v)}
                      aria-expanded={showTechDetails}
                      className="flex items-center gap-1.5 text-[12.5px] font-medium text-[#8690A2] hover:text-[#E8ECF3]"
                    >
                      <span>Technical details</span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform ${showTechDetails ? 'rotate-180' : ''}`}
                        aria-hidden="true"
                      />
                    </button>

                    {showTechDetails && (
                      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[12.5px] text-[#A9B1C0] rounded-lg bg-[#171A21] p-3.5">
                        <div>
                          <span className="text-[#8690A2]">Mode: </span>
                          <span className="text-[#E8ECF3]">{modeLabel(selected.refinementMode)}</span>
                        </div>
                        <div>
                          <span className="text-[#8690A2]">Provider: </span>
                          <span className="text-[#E8ECF3]">
                            {providerLabel(selected.refinementProvider)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#8690A2]">Model: </span>
                          <span className="font-mono text-[#E8ECF3]">
                            {selected.refinementModel || '—'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#8690A2]">Target profile: </span>
                          <span className="text-[#E8ECF3]">
                            {providerLabel(selected.targetProvider)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#8690A2]">Style: </span>
                          <span className="capitalize text-[#E8ECF3]">{selected.style}</span>
                        </div>
                        <div>
                          <span className="text-[#8690A2]">Tokens (in/out): </span>
                          <span className="tabular-nums text-[#E8ECF3]">
                            {selected.inputTokens !== null && selected.outputTokens !== null
                              ? `${selected.inputTokens} / ${selected.outputTokens}`
                              : 'Not reported'}
                          </span>
                        </div>
                        {selected.estimatedCostInr !== null && (
                          <div>
                            <span className="text-[#8690A2]">Estimated cost: </span>
                            <span className="tabular-nums text-[#E8ECF3]">
                              {formatINR(selected.estimatedCostInr)}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
