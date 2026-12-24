import { useState, useMemo } from 'react';
import {
  Check,
  Copy,
  Download,
  ShieldCheck,
  Columns2,
  AlignLeft,
  RotateCcw,
  FileText,
  CheckSquare,
  Square,
} from 'lucide-react';
import { ProviderId } from '../../types';

interface ManualPromptBuilderProps {
  initialDraft: string;
  targetProvider: ProviderId | 'generic';
  onSendToPolicyIntelligence: (prompt: string, provider: ProviderId) => void;
  onNotify: (
    title: string,
    description?: string,
    tone?: 'info' | 'success' | 'warning' | 'danger'
  ) => void;
}

const ROLE_TEMPLATES = [
  { id: 'none', label: 'None (keep plain)', value: '' },
  {
    id: 'software-eng',
    label: 'Senior Software Engineer',
    value: 'Act as a pragmatic senior software engineer focused on maintainable, secure, and testable code.',
  },
  {
    id: 'product-analyst',
    label: 'Product & UX Analyst',
    value: 'Act as a clear-thinking product analyst helping evaluate user workflows, trade-offs, and practical priorities.',
  },
  {
    id: 'technical-writer',
    label: 'Technical Writer',
    value: 'Act as a concise technical writer who explains complex ideas clearly without jargon or fluff.',
  },
  {
    id: 'research-assistant',
    label: 'Research Synthesizer',
    value: 'Act as an objective research assistant who distinguishes verified facts, assumptions, and open questions.',
  },
  {
    id: 'custom',
    label: 'Custom role…',
    value: 'custom',
  },
] as const;

const GOAL_TEMPLATES = [
  { id: 'summarize', label: 'Summarize & extract key points', value: 'Summarize the core ideas, highlight key decisions, and call out any open questions.' },
  { id: 'review-code', label: 'Review code / design', value: 'Review the provided work for correctness, edge cases, security hygiene, and readability improvements.' },
  { id: 'draft-plan', label: 'Create an action plan', value: 'Produce a phased, practical implementation plan with clear prerequisites and risks.' },
  { id: 'rewrite-clear', label: 'Rewrite for clarity', value: 'Rewrite the draft so it is direct, well-structured, and easy for the intended reader to act on.' },
  { id: 'compare-options', label: 'Compare options', value: 'Compare the realistic options side by side across effort, trade-offs, risks, and suitability.' },
] as const;

const OUTPUT_FORMATS = [
  {
    id: 'structured-md',
    label: 'Structured Markdown',
    value: 'Respond using clear Markdown headings, short paragraphs, and scannable bullet points.',
  },
  {
    id: 'concise-bullets',
    label: 'Concise Bullet Summary',
    value: 'Respond with 5–7 concise bullet points. Put the key takeaway first.',
  },
  {
    id: 'step-plan',
    label: 'Step-by-Step Checklist',
    value: 'Respond as a numbered step-by-step checklist with brief acceptance criteria for each step.',
  },
  {
    id: 'json-schema',
    label: 'Strict JSON Output',
    value: 'Return valid JSON only with clear keys: summary, recommendations (array), assumptions (array), and risks (array).',
  },
  {
    id: 'code-review',
    label: 'Code Review Rubric',
    value: 'Group feedback under: Critical issues, Improvements, Questions, and Suggested changes (with short snippets).',
  },
] as const;

const CHECKLIST_ITEMS = [
  { id: 'objective', label: 'Clear single objective stated' },
  { id: 'audience', label: 'Intended audience / reading level specified' },
  { id: 'context', label: 'Relevant background context or inputs included' },
  { id: 'constraints', label: 'Scope boundaries & exclusions defined' },
  { id: 'format', label: 'Expected output format & length requested' },
  { id: 'hygiene', label: 'Real API keys, passwords, and personal data removed' },
] as const;

export function ManualPromptBuilder({
  initialDraft,
  targetProvider,
  onSendToPolicyIntelligence,
  onNotify,
}: ManualPromptBuilderProps) {
  const [rolePreset, setRolePreset] = useState<string>('software-eng');
  const [customRole, setCustomRole] = useState('');
  const [goal, setGoal] = useState(initialDraft || GOAL_TEMPLATES[0].value);
  const [context, setContext] = useState('');
  const [constraints, setConstraints] = useState(
    'Do not invent unverified facts or URLs. State assumptions clearly. Avoid unnecessary filler.'
  );
  const [audience, setAudience] = useState('Individual developer');
  const [outputFormatId, setOutputFormatId] = useState<string>('structured-md');
  const [checkedIds, setCheckedIds] = useState<string[]>(['objective', 'format']);
  const [compareMode, setCompareMode] = useState(false);
  const [copied, setCopied] = useState(false);

  const selectedRoleText = useMemo(() => {
    if (rolePreset === 'custom') return customRole.trim();
    const match = ROLE_TEMPLATES.find((r) => r.id === rolePreset);
    return match && match.value !== 'custom' ? match.value : '';
  }, [rolePreset, customRole]);

  const selectedFormatText = useMemo(
    () => OUTPUT_FORMATS.find((f) => f.id === outputFormatId)?.value ?? '',
    [outputFormatId]
  );

  const assembledPrompt = useMemo(() => {
    const sections: string[] = [];
    if (selectedRoleText) sections.push(`## Role\n${selectedRoleText}`);
    if (goal.trim()) sections.push(`## Goal\n${goal.trim()}`);
    if (context.trim()) sections.push(`## Context\n${context.trim()}`);
    if (audience.trim()) sections.push(`## Audience\n${audience.trim()}`);
    if (constraints.trim()) sections.push(`## Constraints\n${constraints.trim()}`);
    if (selectedFormatText) sections.push(`## Output Format\n${selectedFormatText}`);
    return sections.join('\n\n');
  }, [selectedRoleText, goal, context, audience, constraints, selectedFormatText]);

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(assembledPrompt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
      onNotify('Copied manual prompt', 'No external AI call was made.', 'info');
    } catch {
      onNotify('Copy failed', 'Select the text manually and copy.', 'warning');
    }
  };

  const handleExport = (ext: 'txt' | 'md') => {
    const blob = new Blob([assembledPrompt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `policyguard-manual-prompt.${ext}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    onNotify(`Exported .${ext}`, 'Saved locally with zero API usage.', 'success');
  };

  const handleReset = () => {
    setRolePreset('none');
    setCustomRole('');
    setGoal(initialDraft || '');
    setContext('');
    setConstraints('');
    setAudience('');
    setOutputFormatId('structured-md');
    setCheckedIds([]);
  };

  const checkProvider: ProviderId =
    targetProvider === 'generic' ? 'openai' : targetProvider;

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-[#1C2942] bg-[#080E1C] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-slate-200">
          <FileText className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
          <span className="font-semibold">Manual / template-based builder</span>
          <span className="text-slate-500">·</span>
          <span className="text-slate-400">
            No AI generated this prompt. Works fully offline with zero API calls or quota usage.
          </span>
        </div>
        <button
          type="button"
          onClick={handleReset}
          className="inline-flex items-center gap-1 text-slate-400 hover:text-white transition-colors"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Reset fields</span>
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Builders */}
        <div className="xl:col-span-7 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="manual-role" className="block text-xs font-medium text-slate-300 mb-1.5">
                Role template
              </label>
              <select
                id="manual-role"
                value={rolePreset}
                onChange={(e) => setRolePreset(e.target.value)}
                className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                {ROLE_TEMPLATES.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="manual-format" className="block text-xs font-medium text-slate-300 mb-1.5">
                Output-format template
              </label>
              <select
                id="manual-format"
                value={outputFormatId}
                onChange={(e) => setOutputFormatId(e.target.value)}
                className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                {OUTPUT_FORMATS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {rolePreset === 'custom' && (
            <div>
              <label htmlFor="manual-custom-role" className="block text-xs font-medium text-slate-300 mb-1.5">
                Custom role
              </label>
              <input
                id="manual-custom-role"
                type="text"
                value={customRole}
                onChange={(e) => setCustomRole(e.target.value)}
                placeholder="e.g., Act as a backend architect reviewing API reliability."
                className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
              />
            </div>
          )}

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label htmlFor="manual-goal" className="text-xs font-medium text-slate-300">
                Goal / task
              </label>
              <div className="flex flex-wrap gap-1.5">
                {GOAL_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setGoal(tpl.value)}
                    className="text-[11px] text-blue-400 hover:text-blue-300 transition-colors"
                  >
                    + {tpl.label}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              id="manual-goal"
              rows={3}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="State clearly what you want the model to produce..."
              className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2.5 text-xs text-white leading-relaxed focus:border-blue-500 focus:outline-none resize-y"
            />
          </div>

          <div>
            <label htmlFor="manual-context" className="block text-xs font-medium text-slate-300 mb-1.5">
              Context / background (optional)
            </label>
            <textarea
              id="manual-context"
              rows={2}
              value={context}
              onChange={(e) => setContext(e.target.value)}
              placeholder="Relevant background, stack, input material, or examples (avoid secrets/PII)..."
              className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-white leading-relaxed focus:border-blue-500 focus:outline-none resize-y"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="manual-constraints" className="block text-xs font-medium text-slate-300 mb-1.5">
                Constraints &amp; exclusions
              </label>
              <textarea
                id="manual-constraints"
                rows={3}
                value={constraints}
                onChange={(e) => setConstraints(e.target.value)}
                placeholder="Boundaries, word limits, things to avoid..."
                className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-white leading-relaxed focus:border-blue-500 focus:outline-none resize-y"
              />
            </div>

            <div>
              <label htmlFor="manual-audience" className="block text-xs font-medium text-slate-300 mb-1.5">
                Audience &amp; tone
              </label>
              <input
                id="manual-audience"
                type="text"
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
                placeholder="e.g., Non-technical founder, concise tone"
                className="w-full rounded-lg border border-[#1C2942] bg-[#060B16] px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none mb-2"
              />
              <div className="rounded-lg border border-[#17233A] bg-[#080E1C] p-2.5 space-y-1.5">
                <p className="text-[11px] font-medium text-slate-300">
                  Prompt quality checklist ({checkedIds.length}/{CHECKLIST_ITEMS.length})
                </p>
                {CHECKLIST_ITEMS.map((item) => {
                  const checked = checkedIds.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => toggleCheck(item.id)}
                      className="w-full flex items-start gap-2 text-left text-[11px] text-slate-400 hover:text-slate-200 transition-colors"
                    >
                      {checked ? (
                        <CheckSquare className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                      ) : (
                        <Square className="h-3.5 w-3.5 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
                      )}
                      <span className={checked ? 'text-slate-200' : ''}>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Live Output / Comparison */}
        <div className="xl:col-span-5 flex flex-col space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white">
              Assembled Prompt <span className="font-normal text-slate-500">(Template output)</span>
            </span>
            <button
              type="button"
              onClick={() => setCompareMode((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#1C2942] bg-[#080E1C] text-[11px] text-slate-300 hover:text-white"
            >
              {compareMode ? (
                <>
                  <AlignLeft className="h-3 w-3" aria-hidden="true" />
                  <span>Full preview</span>
                </>
              ) : (
                <>
                  <Columns2 className="h-3 w-3" aria-hidden="true" />
                  <span>Compare w/ draft</span>
                </>
              )}
            </button>
          </div>

          {compareMode ? (
            <div className="grid grid-cols-1 gap-3 flex-1">
              <div className="rounded-lg border border-[#1C2942] bg-[#060B16] p-3">
                <p className="text-[11px] font-medium text-slate-500 mb-1.5">Original draft</p>
                <pre className="text-xs text-slate-300 whitespace-pre-wrap font-sans leading-relaxed max-h-40 overflow-y-auto">
                  {initialDraft.trim() || '(Empty initial draft)'}
                </pre>
              </div>
              <div className="rounded-lg border border-emerald-500/30 bg-[#060B16] p-3">
                <p className="text-[11px] font-medium text-emerald-400 mb-1.5">Manual structured output</p>
                <pre className="text-xs text-slate-100 whitespace-pre-wrap font-sans leading-relaxed max-h-64 overflow-y-auto">
                  {assembledPrompt || 'Fill in fields to assemble a structured prompt.'}
                </pre>
              </div>
            </div>
          ) : (
            <pre className="flex-1 min-h-[260px] rounded-xl border border-[#1C2942] bg-[#060B16] p-4 text-xs text-slate-100 whitespace-pre-wrap font-sans leading-relaxed overflow-y-auto">
              {assembledPrompt || 'Fill in fields to assemble a structured prompt.'}
            </pre>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={!assembledPrompt}
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#243452] bg-[#080E1C] hover:bg-[#10192D] disabled:opacity-40 text-xs font-medium text-slate-200"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
            <button
              type="button"
              disabled={!assembledPrompt}
              onClick={() => handleExport('md')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#243452] bg-[#080E1C] hover:bg-[#10192D] disabled:opacity-40 text-xs font-medium text-slate-200"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export .md</span>
            </button>
            <button
              type="button"
              disabled={!assembledPrompt}
              onClick={() => handleExport('txt')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#243452] bg-[#080E1C] hover:bg-[#10192D] disabled:opacity-40 text-xs font-medium text-slate-200"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>.txt</span>
            </button>
            <button
              type="button"
              disabled={!assembledPrompt}
              onClick={() => onSendToPolicyIntelligence(assembledPrompt, checkProvider)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/30 disabled:opacity-40 text-xs font-medium text-emerald-200"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Deterministic policy check</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
