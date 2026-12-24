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
        <rect
          x="3"
          y="3"
          width="30"
          height="30"
          rx="8"
          fill="#20242D"
          stroke="#5687ED"
          strokeWidth="1.6"
        />
        <path
          d="M18 9.5L26.5 14L18 18.5L9.5 14L18 9.5Z"
          stroke="#E8ECF3"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M9.5 18.25L18 22.75L26.5 18.25"
          stroke="#5687ED"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M9.5 22.5L18 27L26.5 22.5"
          stroke="#5687ED"
          strokeOpacity="0.55"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {showWordmark && (
        <span className="text-[16px] font-semibold tracking-tight text-[#E8ECF3] whitespace-nowrap">
          Project 1
        </span>
      )}
    </div>
  );
}
