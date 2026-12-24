import { useState, useRef, useEffect } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import {
  getTargetAiOption,
  TARGET_AI_OPTIONS,
  type TargetAiProfileId,
} from '../../utils/targetAi';

interface TargetAiSelectProps {
  value: TargetAiProfileId;
  onChange: (next: TargetAiProfileId) => void;
  disabled?: boolean;
}

export function TargetAiSelect({ value, onChange, disabled = false }: TargetAiSelectProps) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(() =>
    Math.max(
      0,
      TARGET_AI_OPTIONS.findIndex((opt) => opt.id === value)
    )
  );
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selected = getTargetAiOption(value);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  const handleToggle = () => {
    if (disabled) return;
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        const idx = TARGET_AI_OPTIONS.findIndex((opt) => opt.id === value);
        setHighlightedIndex(idx >= 0 ? idx : 0);
      }
      return next;
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const idx = TARGET_AI_OPTIONS.findIndex((opt) => opt.id === value);
        setHighlightedIndex(idx >= 0 ? idx : 0);
        setOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((i) => (i + 1) % TARGET_AI_OPTIONS.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((i) => (i - 1 + TARGET_AI_OPTIONS.length) % TARGET_AI_OPTIONS.length);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHighlightedIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setHighlightedIndex(TARGET_AI_OPTIONS.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const option = TARGET_AI_OPTIONS[highlightedIndex];
      if (option) {
        onChange(option.id);
      }
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div ref={wrapperRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={handleToggle}
        onKeyDown={handleKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Target AI prompt profile: ${selected.label}. Prompt formatting only, not a connected AI account.`}
        title={`${selected.label} — Target prompt profile only (no API key required)`}
        className="inline-flex items-center gap-1.5 h-9 px-2.5 sm:px-3 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#252A35] hover:border-[#474F5E] text-[12.5px] font-medium text-[#E8ECF3] transition-colors whitespace-nowrap disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5687ED]"
      >
        <span className="text-[#A9B1C0] font-normal hidden sm:inline">For</span>
        <span className="max-w-[110px] sm:max-w-none truncate">{selected.label}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 text-[#A9B1C0] shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Choose target AI prompt profile"
          onKeyDown={handleKeyDown}
          className="absolute right-0 bottom-full mb-2 w-72 rounded-xl border border-[#353B46] bg-[#20242D] shadow-2xl shadow-black/60 p-1.5 z-50"
        >
          <div className="px-2.5 pt-1.5 pb-2 border-b border-[#2E3440] mb-1">
            <p className="text-[12px] font-semibold text-[#E8ECF3]">Target AI profile</p>
            <p className="text-[11.5px] text-[#A9B1C0] mt-0.5 leading-snug">
              Formats your prompt only. Not a connected AI account and requires no API key.
            </p>
          </div>

          <div className="space-y-0.5">
            {TARGET_AI_OPTIONS.map((opt, idx) => {
              const isSelected = opt.id === value;
              const isHighlighted = idx === highlightedIndex;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onClick={() => {
                    onChange(opt.id);
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                  className={`w-full flex items-start justify-between gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors ${
                    isSelected
                      ? 'bg-[#2E3442] text-[#E8ECF3]'
                      : isHighlighted
                        ? 'bg-[#282D38] text-[#E8ECF3]'
                        : 'text-[#C5CCD8] hover:bg-[#282D38] hover:text-[#E8ECF3]'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-[#E8ECF3]">{opt.label}</p>
                    <p className="text-[11.5px] text-[#A9B1C0] mt-0.5 leading-snug">
                      {opt.platformHint}
                    </p>
                  </div>
                  {isSelected && (
                    <Check className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
