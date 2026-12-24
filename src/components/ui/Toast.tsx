import { X, CheckCircle2, AlertTriangle, Info, ShieldAlert } from 'lucide-react';
import { ToastMessage } from '../../types';

interface ToastStackProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 flex flex-col gap-2.5 w-full max-w-sm pointer-events-none px-4 sm:px-0"
    >
      {toasts.map((toast) => {
        const icon =
          toast.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : toast.tone === 'warning' ? (
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
          ) : toast.tone === 'danger' ? (
            <ShieldAlert className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
          ) : (
            <Info className="h-4 w-4 text-[#5687ED] shrink-0 mt-0.5" />
          );

        return (
          <div
            key={toast.id}
            role="status"
            className="pointer-events-auto flex items-start gap-3 rounded-xl border border-[#353B46] bg-[#20242D] px-4 py-3 text-[#E8ECF3] shadow-lg shadow-black/45"
          >
            {icon}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-[#E8ECF3] leading-snug">{toast.title}</p>
              {toast.description && (
                <p className="text-xs text-[#A9B1C0] mt-0.5 leading-relaxed">{toast.description}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="text-[#8690A2] hover:text-[#E8ECF3] transition-colors p-0.5 shrink-0"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
