/**
 * What the review page's parts share: one set of buttons in two sizes, the spinner, and the few line icons the chrome
 * uses. The page sits around someone else's prototype, so everything here is quiet by default and only the primary
 * action carries the accent.
 */

type Kind = "primary" | "secondary" | "quiet" | "recording";

const BASE =
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-asst-accent disabled:cursor-not-allowed";

const KINDS: Record<Kind, string> = {
  primary: "bg-asst-accent font-semibold text-asst-ink hover:bg-asst-accent-hover active:bg-asst-accent disabled:bg-asst-field disabled:text-asst-faint",
  secondary:
    "border border-asst-strong bg-asst-raised text-asst-text hover:bg-asst-hover active:bg-asst-active disabled:opacity-50 aria-expanded:bg-asst-active aria-pressed:bg-asst-active",
  recording: "border border-asst-error/60 bg-asst-error/10 text-asst-text hover:bg-asst-error/20 disabled:opacity-50",
  quiet:
    "text-asst-muted hover:bg-asst-hover hover:text-asst-text active:bg-asst-active disabled:opacity-50 aria-expanded:bg-asst-active aria-expanded:text-asst-text"
};

const SIZES = { md: "h-8 px-3 text-[13px]", sm: "h-7 px-2.5 text-xs" } as const;

export function button(kind: Kind, size: keyof typeof SIZES = "md"): string {
  return `${BASE} ${SIZES[size]} ${KINDS[kind]}`;
}

export function Spinner({ className = "size-3.5" }: Readonly<{ className?: string }>) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none ${className}`}
    />
  );
}

const PATHS = {
  chevron: "M6 4l4 4-4 4",
  check: "M3.5 8.5l3 3 6-7",
  comment: "M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z",
  railLeft: "M2.5 3h11v10h-11zM6 3v10",
  railRight: "M2.5 3h11v10h-11zM10 3v10",
  external: "M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4",
  help: "M6 6.2a2 2 0 113 1.7c-.6.4-1 .8-1 1.6M8 11.5v.01M8 14.5a6.5 6.5 0 110-13 6.5 6.5 0 010 13z",
  chevronUp: "M4 10l4-4 4 4",
  warning: "M8 2l6.5 11.5h-13zM8 6.5v3M8 11.5v.01",
  pointer: "M3 2.5l9.5 4-4 1.5-1.5 4z",
  flag: "M3.5 14V2.5M3.5 3h8l-1.5 2.5L11.5 8h-8"
} as const;

export function Icon({ name, className = "size-4" }: Readonly<{ name: keyof typeof PATHS; className?: string }>) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** A small rounded label: a thread's status, a reviewer's access, a Jira key. */
export function Chip({ tone = "neutral", children }: Readonly<{ tone?: "neutral" | "accent" | "warn"; children: React.ReactNode }>) {
  const tones = {
    neutral: "border-asst-line text-asst-muted",
    accent: "border-asst-accent-line text-asst-accent",
    warn: "border-asst-warn text-asst-warn"
  };
  return (
    <span className={`inline-flex max-w-full items-center gap-1 truncate rounded-full border px-2 py-px text-[11px] font-medium leading-4 ${tones[tone]}`}>
      {children}
    </span>
  );
}
