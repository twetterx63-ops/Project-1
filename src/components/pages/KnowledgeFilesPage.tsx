import { BookOpen, FolderKanban, Info, MessageSquare } from 'lucide-react';
import { PageId } from '../../types';

interface KnowledgeFilesPageProps {
  onNavigate: (page: PageId) => void;
}

export function KnowledgeFilesPage({ onNavigate }: KnowledgeFilesPageProps) {
  return (
    <div className="w-full max-w-[960px] mx-auto space-y-6 py-2">
      <div className="space-y-1.5">
        <h1 className="text-[28px] font-semibold tracking-tight text-[#E8ECF3]">Knowledge Files</h1>
        <p className="text-[15px] text-[#A9B1C0] leading-relaxed max-w-2xl">
          Upload personal and project reference files so Project 1 can find relevant excerpts when
          you need them.
        </p>
      </div>

      <div className="rounded-xl border border-[#353B46] bg-[#20242D] p-6 space-y-5">
        <div className="flex items-start gap-3.5">
          <div className="h-10 w-10 rounded-lg border border-[#353B46] bg-[#171A21] flex items-center justify-center shrink-0">
            <BookOpen className="h-5 w-5 text-[#5687ED]" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-[18px] font-semibold text-[#E8ECF3]">
              Document storage is not available yet
            </h2>
            <p className="text-[14px] text-[#A9B1C0] leading-relaxed">
              Project 1 does not store files inside your browser as a temporary substitute. Private
              account-backed uploads, search, and project document management will appear here once
              file storage is enabled.
            </p>
          </div>
        </div>

        <div className="rounded-lg bg-[#171A21] p-4 flex items-start gap-2.5 text-[13.5px] text-[#A9B1C0] leading-relaxed">
          <Info className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5" aria-hidden="true" />
          <p>
            <strong className="text-[#E8ECF3] font-medium">
              Retrieval, not model fine-tuning:
            </strong>{' '}
            Project 1 is designed to search and attach relevant excerpts rather than fine-tune AI
            models on your documents. How external AI providers handle submitted content depends on
            each provider&apos;s applicable terms and your account settings.
          </p>
        </div>

        <div className="pt-3 border-t border-[#2E3440] flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('overview')}
            className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-[#3B6CD4] hover:bg-[#4778DF] text-[13px] font-medium text-white transition-colors"
          >
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            <span>Back to chat</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('projects')}
            className="inline-flex items-center gap-2 h-9 px-4 rounded-lg border border-[#353B46] bg-[#171A21] hover:bg-[#282D38] text-[13px] font-medium text-[#E8ECF3] transition-colors"
          >
            <FolderKanban className="h-4 w-4 text-[#A9B1C0]" aria-hidden="true" />
            <span>Open Projects</span>
          </button>
        </div>
      </div>
    </div>
  );
}
