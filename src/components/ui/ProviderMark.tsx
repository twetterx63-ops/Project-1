import { Terminal, GitBranch, Sparkles, Cpu } from 'lucide-react';

interface ProviderMarkProps {
  id: 'openai' | 'anthropic' | 'gemini' | 'github' | 'codex' | 'claude-code';
  className?: string;
}

export function ProviderMark({ id, className = 'h-5 w-5' }: ProviderMarkProps) {
  if (id === 'openai') {
    return (
      <svg viewBox="0 0 24 24" className={`${className} shrink-0 text-blue-400`} fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <polygon points="12,2.5 20.2,7.25 20.2,16.75 12,21.5 3.8,16.75 3.8,7.25" strokeLinejoin="round" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    );
  }
  if (id === 'anthropic') {
    return (
      <svg viewBox="0 0 24 24" className={`${className} shrink-0 text-violet-400`} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 19L10.5 5H13.5L19 19" />
        <path d="M8.5 14H15.5" />
      </svg>
    );
  }
  if (id === 'gemini') {
    return <Sparkles className={`${className} shrink-0 text-emerald-400`} aria-hidden="true" />;
  }
  if (id === 'github') {
    return <GitBranch className={`${className} shrink-0 text-slate-200`} aria-hidden="true" />;
  }
  if (id === 'codex') {
    return <Terminal className={`${className} shrink-0 text-blue-300`} aria-hidden="true" />;
  }
  return <Cpu className={`${className} shrink-0 text-violet-300`} aria-hidden="true" />;
}
