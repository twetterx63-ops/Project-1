import { Bookmark, History, Wand2 } from 'lucide-react';
import { PageId } from '../../types';

interface ImportantPromptsPageProps {
  onNavigate: (page: PageId) => void;
}

export function ImportantPromptsPage({ onNavigate }: ImportantPromptsPageProps) {
  return (
    <div className="w-full max-w-[960px] mx-auto space-y-6 py-2">
      <div className="space-y-1.5">
        <h1 className="text-[28px] font-semibold tracking-tight text-[#E8ECF3]">
          Important Prompts
        </h1>
        <p className="text-[15px] text-[#A9B1C0] max-w-2xl leading-relaxed">
          Keep your favourite prompts protected from automatic cleanup and ready to reuse anytime.
        </p>
      </div>

      <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 sm:p-8 space-y-5">
        <div className="flex items-start gap-3.5">
          <div className="h-10 w-10 rounded-lg border border-[#353B46] bg-[#171A21] flex items-center justify-center shrink-0">
            <Bookmark className="h-5 w-5 text-[#5687ED]" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-[18px] font-semibold text-[#E8ECF3]">Not available yet</h2>
            <p className="text-[14px] text-[#A9B1C0] leading-relaxed max-w-xl">
              Saving pinned prompts requires account storage support that has not been turned on
              yet. No temporary browser-only bookmarks are shown here.
            </p>
          </div>
        </div>

        <div className="pt-4 border-t border-[#2E3440] flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('prompt-history')}
            className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[13px] font-medium text-white transition-colors whitespace-nowrap"
          >
            <History className="h-4 w-4" aria-hidden="true" />
            <span>Browse Prompt History</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('prompt-intelligence')}
            className="inline-flex items-center gap-2 h-9 px-4 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#282D38] text-[13px] font-medium text-[#E8ECF3] transition-colors whitespace-nowrap"
          >
            <Wand2 className="h-4 w-4 text-[#5687ED]" aria-hidden="true" />
            <span>Open Prompt Intelligence</span>
          </button>
        </div>
      </div>
    </div>
  );
}
