/**
 * The buttons, status badges and keys every feedback page uses, the review page's and the team's alike, so each has
 * one definition; and the spinner and line icons of the review page's chrome. Everything is quiet by default and only
 * the primary action carries the accent, because the review page sits around someone else's prototype.
 */

type Kind = "primary" | "secondary" | "quiet" | "recording" | "danger";

const BASE =
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-asst-accent disabled:cursor-not-allowed";

const KINDS: Record<Kind, string> = {
  primary: "bg-asst-accent font-semibold text-asst-ink hover:bg-asst-accent-hover active:bg-asst-accent disabled:bg-asst-field disabled:text-asst-faint",
  secondary:
    "border border-asst-strong bg-asst-raised text-asst-text hover:bg-asst-hover active:bg-asst-active disabled:opacity-50 aria-expanded:bg-asst-active aria-pressed:bg-asst-active",
  recording: "border border-asst-error/60 bg-asst-error/10 text-asst-text hover:bg-asst-error/20 disabled:opacity-50",
  danger: "border border-asst-error text-asst-error hover:bg-asst-hover active:bg-asst-active disabled:opacity-50",
  quiet:
    "text-asst-muted hover:bg-asst-hover hover:text-asst-text active:bg-asst-active disabled:opacity-50 aria-expanded:bg-asst-active aria-expanded:text-asst-text"
};

/** `sm` and `md` sit in the review page's bars; `lg` is the team's pages' size and the review page's Start. */
const SIZES = {
  sm: "h-7 rounded-lg px-2.5 text-xs",
  md: "h-8 rounded-lg px-3 text-[13px]",
  lg: "rounded-[10px] px-3.5 py-2 text-[13px]"
} as const;

/** One width for the scenarios and comments rails, so the prototype is framed evenly. */
export const RAIL = "w-[320px] shrink-0";

/** The demo script's rail, wider than the others for say-text read aloud and pictures at a size that can be made out. */
export const DEMO_RAIL = "w-[420px] max-w-[45vw] shrink-0";

export function button(kind: Kind, size: keyof typeof SIZES = "md"): string {
  return `${BASE} ${SIZES[size]} ${KINDS[kind]}`;
}

const SPINNERS = { xs: "size-2.5 border-[1.5px]", sm: "size-3 border-2", md: "size-3.5 border-2" } as const;

/** `className` carries the colour; the size is `size`'s. */
export function Spinner({ size = "md", className = "" }: Readonly<{ size?: keyof typeof SPINNERS; className?: string }>) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 animate-spin rounded-full border-current border-t-transparent motion-reduce:animate-none ${SPINNERS[size]} ${className}`}
    />
  );
}

export function Key({ children }: Readonly<{ children: React.ReactNode }>) {
  return <kbd className="rounded border border-asst-strong bg-asst-field px-1 font-sans text-[11px] text-asst-text">{children}</kbd>;
}

const STATUS_STYLE: Record<string, string> = {
  neutral: "border-asst-line text-asst-muted",
  open: "border-asst-accent-line text-asst-accent",
  resolved: "border-asst-line text-asst-muted",
  detached: "border-asst-warn text-asst-warn",
  recording: "border-asst-warn text-asst-warn",
  ready: "border-asst-line text-asst-muted",
  differs: "border-asst-warn text-asst-warn",
  failed: "border-asst-error text-asst-error",
  passed: "border-asst-ok text-asst-ok"
};

/** A small rounded label coloured by a status: a thread's, a recording's, a run's, or `neutral` for a plain tag. */
export function Badge({ status, children }: Readonly<{ status: string; children?: React.ReactNode }>) {
  return (
    <span className={`inline-flex max-w-full items-center gap-1 truncate rounded-full border px-2 py-px text-[11px] font-medium ${STATUS_STYLE[status] ?? ""}`}>
      {children ?? status}
    </span>
  );
}

const PATHS = {
  chevron: "M6 4l4 4-4 4",
  chevronDown: "M4 6l4 4 4-4",
  check: "M3.5 8.5l3 3 6-7",
  comment: "M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z",
  railLeft: "M2.5 3h11v10h-11zM6 3v10",
  railRight: "M2.5 3h11v10h-11zM10 3v10",
  external: "M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4",
  warning: "M8 2l6.5 11.5h-13zM8 6.5v3M8 11.5v.01",
  pointer: "M3 2.5l9.5 4-4 1.5-1.5 4z",
  flag: "M3.5 14V2.5M3.5 3h8l-1.5 2.5L11.5 8h-8",
  present: "M2 3h12v8H2zM8 11v3M5.5 14h5M6.5 5.5v3l3-1.5z",
  image: "M2.5 3h11v10h-11zM2.5 11l3.5-3.5 3 3 2-2 2.5 2.5M10 6v.01"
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
