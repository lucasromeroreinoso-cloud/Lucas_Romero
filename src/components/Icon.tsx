type IconName =
  | "gear"
  | "mic"
  | "stop"
  | "pause"
  | "play"
  | "replay"
  | "swap"
  | "close"
  | "faces"
  | "list"
  | "check"
  | "alert"
  | "speaker"
  | "edit";

const PATHS: Record<IconName, string> = {
  gear: "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm8.1-2.3.1-1.2-.1-1.2 2-1.6-2-3.4-2.4.9a8 8 0 0 0-2-1.2L15.3 3h-4l-.4 2.5a8 8 0 0 0-2 1.2l-2.4-.9-2 3.4 2 1.6-.1 1.2.1 1.2-2 1.6 2 3.4 2.4-.9a8 8 0 0 0 2 1.2l.4 2.5h4l.4-2.5a8 8 0 0 0 2-1.2l2.4.9 2-3.4-2-1.6Z",
  mic: "M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 1 0-7 0v6A3.5 3.5 0 0 0 12 15Zm6.5-3.5a6.5 6.5 0 0 1-13 0M12 18v3.5m-3.5 0h7",
  stop: "M7 7h10v10H7z",
  pause: "M8 6v12M16 6v12",
  play: "M8 5.5v13l10.5-6.5L8 5.5Z",
  replay: "M4 12a8 8 0 1 0 2.4-5.7M4 4v4.5h4.5",
  swap: "M7 7h12l-3.5-3.5M17 17H5l3.5 3.5",
  close: "M6 6l12 12M18 6 6 18",
  faces: "M7 2.5h10a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 20V4A1.5 1.5 0 0 1 7 2.5ZM5.5 12h13M10 7h4M10 17h4",
  list: "M5 7h14M5 12h14M5 17h9",
  check: "M5 12.5l4.5 4.5L19 7.5",
  alert: "M12 8v5m0 3.5h.01M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z",
  speaker: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4Zm11.5-1a5 5 0 0 1 0 7m2.5-9.5a8.5 8.5 0 0 1 0 12",
  edit: "M4 20h4L19 9l-4-4L4 16v4Zm9.5-13.5 4 4",
};

export function Icon({ name, size = 22, className = "", fill = false }: { name: IconName; size?: number; className?: string; fill?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={className}
      fill={fill ? "currentColor" : "none"}
      stroke={fill ? "none" : "currentColor"}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id="tbg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3B82F6" />
          <stop offset="1" stopColor="#14B8A6" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill="url(#tbg)" />
      <rect x="10" y="14" width="29.5" height="21.5" rx="6" fill="#fff" />
      <path d="M16.5 34.5 15.4 43.5 24.3 35.2Z" fill="#fff" />
      <rect x="25.5" y="28" width="28.5" height="20.5" rx="6" fill="#fff" fillOpacity=".62" />
      <path d="M47.4 47.5 49.3 55 41 48Z" fill="#fff" fillOpacity=".62" />
      <path d="M16 21h18M16 27.5h13" stroke="#3B82F6" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}
