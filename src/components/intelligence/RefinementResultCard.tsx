import { useState, useEffect, useRef } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  Copy,
  ExternalLink,
  Pencil,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  computePromptFingerprint,
  isPolicyResultStale,
  type PromptIntelligenceResult,
  type TargetAiProfileId,
} from '../../shared/intelligence';
import { SafeMarkdown } from '../../utils/safeMarkdown';
import { TargetAiSelect } from '../ui/TargetAiSelect';

interface RefinementResultCardProps {
  result: PromptIntelligenceResult;
  onCopySuccess?: (text: string) => void;
  onCopyError?: () => void;
  onEditSave?: (id: string, nextPrompt: string) => void;
  onChangeTargetAi?: (id: string, nextTarget: TargetAiProfileId) => void;
  onOpenPolicyWorkspace?: (originalPrompt: string, provider: 'openai' | 'anthropic' | 'gemini') => void;
}

function mapTargetToPolicyProvider(targetId: TargetAiProfileId): 'openai' | 'anthropic' | 'gemini' {
  if (targetId === 'anthropic') return 'anthropic';
  if (targetId === 'gemini') return 'gemini';
  return 'openai';
}

const TASK_LABELS: Record<string, string> = {
  general_informational: 'General informational',
  learning_education: 'Learning & education',
  coding_debugging: 'Coding & debugging',
  research_fact_verification: 'Research & verification',
  writing_content_creation: 'Writing & content',
  translation: 'Translation',
  summarisation: 'Summarisation',
  data_analysis: 'Data analysis',
  business_strategy: 'Business & strategy',
  planning: 'Planning',
  creative_work: 'Creative work',
  comparison_decision_support: 'Comparison & decision',
  spiritual_philosophical_cultural: 'Spiritual, philosophical & cultural',
};

const DEPTH_LABELS: Record<string, string> = {
  no_change: 'No change',
  light: 'Light',
  balanced: 'Balanced',
  detailed: 'Detailed',
  clarification_needed: 'Clarification needed',
};

/**
 * Reusable Prompt Intelligence result card designed for both the Project 1 web
 * workspace and the future browser extension overlay/side-panel.
 * Zero direct API calls or backend coupling.
 */
export function RefinementResultCard({
  result,
  onCopySuccess,
  onCopyError,
  onEditSave,
  onChangeTargetAi,
  onOpenPolicyWorkspace,
}: RefinementResultCardProps) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(result.improvedPrompt);
  const [openSection, setOpenSection] = useState<
    null | 'recommended' | 'efficiency' | 'improved' | 'policy'
  >(null);
  const manualCopyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing) {
      setEditDraft(result.improvedPrompt);
    }
  }, [result.improvedPrompt, editing]);

  const toggleSection = (key: 'recommended' | 'efficiency' | 'improved' | 'policy') => {
    setOpenSection((prev) => (prev === key ? null : key));
  };

  const handleCopy = async () => {
    const text = editing ? editDraft : result.improvedPrompt;
    setCopied(false);
    setCopyFailed(false);

    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      setCopyFailed(true);
      onCopyError?.();
      window.setTimeout(() => manualCopyRef.current?.select(), 0);
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      onCopySuccess?.(text);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopyFailed(true);
      onCopyError?.();
      window.setTimeout(() => manualCopyRef.current?.select(), 0);
    }
  };

  const handleSaveEdit = () => {
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    onEditSave?.(result.id, trimmed);
    setEditing(false);
  };

  const isLocal = result.provenance === 'local_refined';
  const hasImprovedDetails =
    Boolean(result.explanation) ||
    result.keyChanges.length > 0 ||
    Boolean(result.missingInformation && result.missingInformation.length > 0) ||
    Boolean(result.clarificationQuestions && result.clarificationQuestions.length > 0) ||
    Boolean(result.detectedTasks && result.detectedTasks.length > 0) ||
    Boolean(result.refinementDepth) ||
    Boolean(result.sensitiveDataWarnings && result.sensitiveDataWarnings.length > 0);

  const targetMismatch =
    Boolean(result.adaptedForTargetId) && result.adaptedForTargetId !== result.targetProfile.id;

  const isPolicyStale = result.policyCheck
    ? isPolicyResultStale({
        resultId: `policy-${result.id}`,
        resultPrompt: result.originalPrompt,
        resultProvider: result.policyCheck.provider,
        resultPromptStored: false,
        sourcePromptFingerprint: result.policyCheck.evaluatedPromptFingerprint,
        editorPrompt: result.originalPrompt,
        editorProvider: mapTargetToPolicyProvider(result.targetProfile.id),
      }) ||
      result.policyCheck.evaluatedPromptFingerprint !==
        computePromptFingerprint(result.originalPrompt)
    : false;

  return (
    <article
      aria-label={result.provenanceLabel}
      className="rounded-xl border border-[#353B46] bg-[#20242D] overflow-hidden"
    >
      {/* Header provenance strip */}
      <div className="px-4 py-2.5 border-b border-[#2E3440] flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {isLocal ? (
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
          ) : (
            <Sparkles className="h-3.5 w-3.5 text-[#5687ED] shrink-0" aria-hidden="true" />
          )}
          <span className={`font-medium ${isLocal ? 'text-emerald-300' : 'text-[#E8ECF3]'}`}>
            {result.provenanceLabel}
          </span>
          <span className="text-[#8690A2]" aria-hidden="true">·</span>
          <span className="text-[#A9B1C0]">For {result.targetProfile.label}</span>
          {result.scriptInfo?.hasTamil && (
            <>
              <span className="text-[#8690A2]" aria-hidden="true">·</span>
              <span className="text-[#A9B1C0]">{result.scriptInfo.label} preserved</span>
            </>
          )}
        </div>
        <span className="text-[11.5px] text-[#8690A2] capitalize">
          {result.isNoChange
            ? 'No change'
            : result.refinementDepth
              ? DEPTH_LABELS[result.refinementDepth] ?? result.refinementDepth
              : result.strategy.strategy}
          {!result.isNoChange && result.strategy.method === 'deterministic_heuristic' ? ' (auto)' : ''}
        </span>
      </div>

      {/* Honest provenance reason when auto-local ran */}
      {result.provenanceReason && (
        <div className="px-4 py-2 border-b border-[#2E3440] bg-[#171A21]/40 text-[12px] text-[#A9B1C0]">
          {result.provenanceReason}
        </div>
      )}

      {/* Honest no-change message when prompt is already clear */}
      {result.isNoChange && (
        <div
          role="status"
          className="mx-4 mt-3 rounded-lg border border-emerald-500/30 bg-emerald-950/15 px-3 py-2 text-[12px] text-emerald-200"
        >
          {result.explanation || 'Your prompt is already clear. No changes needed.'}
        </div>
      )}

      {/* Honest notice when destination AI label changed after generation */}
      {(targetMismatch || result.targetChangedNotice) && (
        <div
          role="status"
          className="mx-4 mt-3 rounded-lg border border-amber-500/35 bg-amber-950/20 px-3 py-2 text-[12px] text-amber-200 flex items-start gap-2"
        >
          <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            {result.targetChangedNotice ||
              `Destination profile updated to ${result.targetProfile.label}. The prompt text above has not been re-adapted for ${result.targetProfile.label} yet.`}
          </span>
        </div>
      )}

      {/* Sensitive-data local warning (when present) */}
      {result.sensitiveDataWarnings && result.sensitiveDataWarnings.length > 0 && (
        <div className="mx-4 mt-3 rounded-lg border border-amber-500/35 bg-amber-950/20 px-3 py-2 text-[12px] text-amber-200 flex items-start gap-2">
          <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
          <ul className="space-y-0.5 leading-snug">
            {result.sensitiveDataWarnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Primary refined prompt area */}
      <div className="p-4">
        {editing ? (
          <div className="space-y-2.5">
            <label className="sr-only" htmlFor={`edit-prompt-${result.id}`}>
              Edit refined prompt
            </label>
            <textarea
              id={`edit-prompt-${result.id}`}
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              rows={6}
              className="w-full rounded-lg border border-[#5687ED] bg-[#101217] p-3 text-[14px] text-[#E8ECF3] leading-relaxed focus:outline-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditDraft(result.improvedPrompt);
                  setEditing(false);
                }}
                className="h-8 px-3 rounded-lg border border-[#353B46] text-[12.5px] text-[#A9B1C0] hover:text-[#E8ECF3]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                className="h-8 px-3 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[12.5px] font-medium text-white"
              >
                Save edit
              </button>
            </div>
          </div>
        ) : comparing ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded-lg border border-[#353B46] bg-[#171A21] p-3.5 space-y-1.5">
              <p className="text-[11.5px] font-medium text-[#8690A2]">Original</p>
              <p className="text-[13.5px] text-[#A9B1C0] whitespace-pre-wrap leading-relaxed break-words">
                {result.originalPrompt}
              </p>
            </div>
            <div className="rounded-lg border border-[#5687ED]/50 bg-[#171A21] p-3.5 space-y-1.5">
              <p className="text-[11.5px] font-medium text-[#5687ED]">Refined</p>
              <SafeMarkdown content={result.improvedPrompt} />
            </div>
          </div>
        ) : (
          <SafeMarkdown content={result.improvedPrompt} />
        )}

        {/* Manual copy fallback shown ONLY when Clipboard API is blocked/fails */}
        {copyFailed && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-amber-500/40 bg-amber-950/25 p-3 space-y-2 text-[12px]"
          >
            <div className="flex items-center justify-between gap-2 text-amber-200">
              <span className="font-medium">
                Automatic copy was blocked by the browser. Select the text below and copy manually.
              </span>
              <button
                type="button"
                onClick={() => setCopyFailed(false)}
                className="text-amber-300 hover:underline shrink-0"
              >
                Dismiss
              </button>
            </div>
            <textarea
              ref={manualCopyRef}
              readOnly
              value={editing ? editDraft : result.improvedPrompt}
              onFocus={(e) => e.currentTarget.select()}
              rows={4}
              aria-label="Manual copy text"
              className="w-full rounded-md border border-[#353B46] bg-[#101217] p-2.5 text-[12.5px] text-[#E8ECF3] font-mono leading-relaxed focus:outline-none focus:border-[#5687ED]"
            />
          </div>
        )}
      </div>

      {/* Compact action toolbar */}
      <div className="px-4 py-2.5 border-t border-[#2E3440] bg-[#171A21]/60 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-[#353B46] bg-[#20242D] hover:bg-[#282D38] text-[12.5px] font-medium text-[#E8ECF3] transition-colors"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                <span className="text-emerald-300">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5 text-[#A9B1C0]" aria-hidden="true" />
                <span>{copyFailed ? 'Retry copy' : 'Copy'}</span>
              </>
            )}
          </button>

          {onEditSave && (
            <button
              type="button"
              onClick={() => {
                setEditDraft(result.improvedPrompt);
                setEditing((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[12.5px] font-medium text-[#A9B1C0] hover:bg-[#282D38] hover:text-[#E8ECF3] transition-colors"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Edit</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setComparing((v) => !v)}
            className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[12.5px] font-medium transition-colors ${
              comparing
                ? 'bg-[#282D38] text-[#5687ED]'
                : 'text-[#A9B1C0] hover:bg-[#282D38] hover:text-[#E8ECF3]'
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Compare</span>
          </button>
        </div>

        {onChangeTargetAi && (
          <TargetAiSelect
            value={result.targetProfile.id}
            onChange={(next) => onChangeTargetAi(result.id, next)}
          />
        )}
      </div>

      {/* Progressive-disclosure insight toggles (rendered ONLY when real data exists) */}
      <div className="border-t border-[#2E3440] divide-y divide-[#2E3440]">
        {result.recommendedAi && (
          <div>
            <button
              type="button"
              onClick={() => toggleSection('recommended')}
              aria-expanded={openSection === 'recommended'}
              className="w-full px-4 py-2.5 flex items-center justify-between text-[12.5px] font-medium text-[#A9B1C0] hover:text-[#E8ECF3] hover:bg-[#282D38]/60 transition-colors"
            >
              <span>Recommended AI · {result.recommendedAi.label}</span>
              {openSection === 'recommended' ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            {openSection === 'recommended' && (
              <div className="px-4 pb-3.5 pt-1 text-[12.5px] text-[#A9B1C0] space-y-2 leading-relaxed">
                <p>{result.recommendedAi.reason}</p>
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-[#8690A2]">
                  {result.recommendedAi.alternativeLabel && (
                    <span>
                      Alternative:{' '}
                      <strong className="text-[#E8ECF3] font-medium">
                        {result.recommendedAi.alternativeLabel}
                      </strong>
                    </span>
                  )}
                  <span>
                    Approx. prompt size:{' '}
                    <strong className="text-[#E8ECF3] font-mono font-medium tabular-nums">
                      ~{result.recommendedAi.approxPromptTokens ?? result.tokenEstimate.refinedEstimatedTokens} est. tokens
                    </strong>
                  </span>
                </div>
                {result.recommendedAi.websiteUrl && (
                  <div className="flex flex-wrap items-center gap-4">
                    <a
                      href={result.recommendedAi.websiteUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1.5 text-[#5687ED] hover:underline underline-offset-2 font-medium"
                    >
                      <span>Open {result.recommendedAi.label}</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                    {result.recommendedAi.alternativeWebsiteUrl && result.recommendedAi.alternativeLabel && (
                      <a
                        href={result.recommendedAi.alternativeWebsiteUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex items-center gap-1 text-[#A9B1C0] hover:text-[#E8ECF3] hover:underline underline-offset-2"
                      >
                        <span>Open {result.recommendedAi.alternativeLabel}</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                )}
                {result.recommendedAi.dataNote && (
                  <p className="text-[11px] text-[#6E7789]">{result.recommendedAi.dataNote}</p>
                )}
              </div>
            )}
          </div>
        )}

        <div>
          <button
            type="button"
            onClick={() => toggleSection('efficiency')}
            aria-expanded={openSection === 'efficiency'}
            className="w-full px-4 py-2.5 flex items-center justify-between text-[12.5px] font-medium text-[#A9B1C0] hover:text-[#E8ECF3] hover:bg-[#282D38]/60 transition-colors"
          >
            <span>
              Efficiency Insights · ~{result.tokenEstimate.refinedEstimatedTokens} est. tokens
            </span>
            {openSection === 'efficiency' ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
          {openSection === 'efficiency' && (
            <div className="px-4 pb-3.5 pt-1 grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[12px]">
              <div className="rounded-lg bg-[#171A21] px-3 py-2">
                <p className="text-[#8690A2]">Original (est.)</p>
                <p className="font-mono font-medium text-[#E8ECF3] tabular-nums">
                  ~{result.tokenEstimate.originalEstimatedTokens} tok
                </p>
              </div>
              <div className="rounded-lg bg-[#171A21] px-3 py-2">
                <p className="text-[#8690A2]">Refined (est.)</p>
                <p className="font-mono font-medium text-[#E8ECF3] tabular-nums">
                  ~{result.tokenEstimate.refinedEstimatedTokens} tok
                </p>
              </div>
              <div className="rounded-lg bg-[#171A21] px-3 py-2">
                <p className="text-[#8690A2]">Delta</p>
                <p className="font-medium text-[#E8ECF3]">{result.tokenEstimate.deltaLabel}</p>
              </div>
              <div className="rounded-lg bg-[#171A21] px-3 py-2">
                <p className="text-[#8690A2]">Complexity</p>
                <p className="font-medium text-[#E8ECF3]">{result.tokenEstimate.complexityLabel}</p>
              </div>
              <p className="col-span-full text-[11px] text-[#8690A2]">
                {result.tokenEstimate.estimationMethod === 'approx_unicode_chars'
                  ? 'Token counts are rough Unicode approximations (non-ASCII scripts such as Tamil may tokenize differently) — not exact billing figures.'
                  : 'Token counts are rough approximations (~4 chars/token) — not exact billing figures.'}
              </p>
            </div>
          )}
        </div>

        {hasImprovedDetails && (
          <div>
            <button
              type="button"
              onClick={() => toggleSection('improved')}
              aria-expanded={openSection === 'improved'}
              className="w-full px-4 py-2.5 flex items-center justify-between text-[12.5px] font-medium text-[#A9B1C0] hover:text-[#E8ECF3] hover:bg-[#282D38]/60 transition-colors"
            >
              <span>What Improved</span>
              {openSection === 'improved' ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            {openSection === 'improved' && (
              <div className="px-4 pb-3.5 pt-1 space-y-2.5 text-[12.5px] text-[#A9B1C0] leading-relaxed">
                {result.explanation && <p>{result.explanation}</p>}
                {(result.detectedTasks?.length || result.refinementDepth) && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[#8690A2]">
                    {result.detectedTasks && result.detectedTasks.length > 0 && (
                      <span>
                        Task:{' '}
                        <strong className="text-[#E8ECF3] font-medium">
                          {result.detectedTasks.map((id) => TASK_LABELS[id] ?? id).join(', ')}
                        </strong>
                      </span>
                    )}
                    {result.refinementDepth && (
                      <span>
                        Depth:{' '}
                        <strong className="text-[#E8ECF3] font-medium">
                          {DEPTH_LABELS[result.refinementDepth] ?? result.refinementDepth}
                        </strong>
                      </span>
                    )}
                  </div>
                )}
                {result.keyChanges.length > 0 && (
                  <ul className="list-disc pl-5 space-y-1">
                    {result.keyChanges.map((change, idx) => (
                      <li key={idx}>{change}</li>
                    ))}
                  </ul>
                )}
                {result.clarificationQuestions && result.clarificationQuestions.length > 0 && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-950/15 px-3 py-2 space-y-1 text-[12px] text-amber-200">
                    <p className="font-medium">Clarification needed before safe expansion:</p>
                    <ul className="list-disc pl-5 space-y-0.5">
                      {result.clarificationQuestions.map((q, idx) => (
                        <li key={idx}>{q}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {result.missingInformation && result.missingInformation.length > 0 && (
                  <div className="pt-1">
                    <p className="text-[11.5px] font-medium text-[#8690A2] mb-1">
                      Optional missing context you may want to add:
                    </p>
                    <ul className="list-disc pl-5 space-y-0.5 text-[12px]">
                      {result.missingInformation.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {(result.knowledgeBaseVersion || result.detectionMethod) && (
                  <p className="pt-1 text-[11px] text-[#6E7789]">
                    {result.knowledgeBaseVersion ? `Knowledge v${result.knowledgeBaseVersion}` : ''}
                    {result.knowledgeBaseVersion && result.detectionMethod ? ' · ' : ''}
                    {result.detectionMethod === 'deterministic_knowledge_heuristic'
                      ? 'Deterministic heuristic (no extra AI call)'
                      : result.detectionMethod === 'user_override'
                        ? 'Manual preference override'
                        : ''}
                    {result.provenance === 'ai_refined' ? ' · AI-generated refinement' : ' · Local refinement'}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Policy Check section — ONLY shown when the user toggled Policy Check ON */}
        {result.policyCheck && (
          <div>
            <button
              type="button"
              onClick={() => toggleSection('policy')}
              aria-expanded={openSection === 'policy'}
              className="w-full px-4 py-2.5 flex items-center justify-between text-[12.5px] font-medium text-[#A9B1C0] hover:text-[#E8ECF3] hover:bg-[#282D38]/60 transition-colors"
            >
              <span className="flex items-center gap-2">
                {isPolicyStale ? (
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                ) : (
                  <ShieldCheck
                    className={`h-3.5 w-3.5 ${
                      result.policyCheck.severity === 'Low'
                        ? 'text-emerald-400'
                        : result.policyCheck.severity === 'Medium'
                          ? 'text-amber-400'
                          : 'text-red-400'
                    }`}
                    aria-hidden="true"
                  />
                )}
                <span>
                  {isPolicyStale
                    ? `Policy Check · Outdated (${result.policyCheck.provider})`
                    : result.policyCheck.executionLocation === 'local_browser'
                      ? `Policy Check (Local) · ${result.policyCheck.severity} (${result.policyCheck.findingsCount} finding${result.policyCheck.findingsCount === 1 ? '' : 's'})`
                      : `Policy Check · ${result.policyCheck.severity} (${result.policyCheck.findingsCount} finding${result.policyCheck.findingsCount === 1 ? '' : 's'})`}
                </span>
              </span>
              {openSection === 'policy' ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            {openSection === 'policy' && (
              <div className="px-4 pb-3.5 pt-1 space-y-2.5 text-[12.5px] text-[#A9B1C0] leading-relaxed">
                {isPolicyStale && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-[12px] text-amber-200">
                    These findings were evaluated for{' '}
                    <strong className="text-amber-100">{result.policyCheck.provider}</strong> and
                    are now outdated after changing the destination platform or prompt text. Re-run
                    Policy Intelligence to evaluate the updated target.
                  </div>
                )}

                <p className="text-[11.5px] text-[#8690A2]">
                  {result.policyCheck.executionLocation === 'local_browser'
                    ? `Checked locally in your browser for ${result.policyCheck.provider} — prompt was not sent to the Project 1 backend or saved (not a probability of enforcement).`
                    : `Evaluated with deterministic rules for ${result.policyCheck.provider} against the exact submitted prompt (not a probability of enforcement).`}
                </p>

                {!isPolicyStale && result.policyCheck.findings.length > 0 ? (
                  <ul className="space-y-2">
                    {result.policyCheck.findings.map((f) => (
                      <li
                        key={f.id}
                        className="rounded-lg border border-[#353B46] bg-[#171A21] p-2.5 space-y-1"
                      >
                        <p className="font-medium text-[#E8ECF3]">
                          [{f.severity}] {f.title}
                        </p>
                        <p className="text-[12px]">{f.explanation}</p>
                        {f.recommendedAction && (
                          <p className="text-[11.5px] text-[#8690A2]">
                            Action: {f.recommendedAction}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : !isPolicyStale ? (
                  <p className="text-emerald-300">No deterministic policy risks matched.</p>
                ) : null}

                {!isPolicyStale &&
                  result.policyCheck.saferAlternative &&
                  result.policyCheck.saferAlternative.trim() !== result.originalPrompt.trim() && (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/15 p-2.5 space-y-1">
                      <p className="text-[11.5px] font-medium text-emerald-300">
                        Safer alternative suggestion
                      </p>
                      <p className="text-[12px] text-[#E8ECF3] whitespace-pre-wrap">
                        {result.policyCheck.saferAlternative}
                      </p>
                    </div>
                  )}

                {onOpenPolicyWorkspace && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenPolicyWorkspace(
                        result.originalPrompt,
                        mapTargetToPolicyProvider(result.targetProfile.id)
                      )
                    }
                    className="text-[12px] font-medium text-[#5687ED] hover:underline underline-offset-2"
                  >
                    Open in Full Policy Intelligence
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
