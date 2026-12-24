interface LogoProps {
  className?: string;
  showWordmark?: boolean;
}

export function Logo({ className = 'h-7 w-7', showWordmark = true }: LogoProps) {
  return (
    <div className="flex items-center gap-2.5 shrink-0">
      <svg
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={`${className} shrink-0`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="pg-shield-grad" x1="4" y1="3" x2="32" y2="33" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#3B82F6" />
            <stop offset="100%" stopColor="#8B5CF6" />
          </linearGradient>
        </defs>
        <path
          d="M18 2.75L5.5 7.6V17.4C5.5 24.9 10.8 30.8 18 33.25C25.2 30.8 30.5 24.9 30.5 17.4V7.6L18 2.75Z"
          fill="#0F172A"
          stroke="url(#pg-shield-grad)"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        {/* Abstract AI circuit node network inside shield */}
        <path
          d="M18 9.5V15.5M18 15.5L12.5 19.5M18 15.5L23.5 19.5M18 15.5V24.5"
          stroke="url(#pg-shield-grad)"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
        <circle cx="18" cy="9.5" r="1.9" fill="#60A5FA" />
        <circle cx="18" cy="15.5" r="2.2" fill="#E2E8F0" />
        <circle cx="12.5" cy="19.5" r="1.9" fill="#60A5FA" />
        <circle cx="23.5" cy="19.5" r="1.9" fill="#A78BFA" />
        <circle cx="18" cy="24.5" r="1.9" fill="#8B5CF6" />
      </svg>
      {showWordmark && (
        <span className="text-[16px] font-semibold tracking-tight text-white whitespace-nowrap">
          PolicyGuard
        </span>
      )}
    </div>
  );
}
