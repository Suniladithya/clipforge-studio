import type { SVGProps } from "react";

/** Inline stroke icons (24x24 grid). Drawn for this project; no icon library dependency. */
const PATHS = {
  play: "M7 4l13 8-13 8z",
  pause: "M7 4h3v16H7z M14 4h3v16h-3z",
  solo: "M3 5h18v14H3z M8 9h8v6H8z",
  skipBack: "M19 20 9 12l10-8z M5 19V5",
  skipForward: "M5 4l10 8-10 8z M19 5v14",
  stepBack: "M15 18l-6-6 6-6",
  stepForward: "M9 18l6-6-6-6",
  undo: "M9 14 4 9l5-5 M4 9h11a5 5 0 0 1 0 10h-3",
  redo: "M15 14l5-5-5-5 M20 9H9a5 5 0 0 0 0 10h3",
  export: "M12 15V3 M7 8l5-5 5 5 M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  import: "M12 3v12 M7 10l5 5 5-5 M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  layout: "M4 4h16v16H4z M4 15h16 M9 4v11",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  eyeOff:
    "M3 3l18 18 M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1 M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6 M9.9 9.9a3 3 0 0 0 4.2 4.2",
  lock: "M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4",
  unlock: "M5 11h14v10H5z M8 11V7a4 4 0 0 1 7.8-1.2",
  volume: "M11 5 6 9H2v6h4l5 4z M15.5 8.5a5 5 0 0 1 0 7 M19 5a10 10 0 0 1 0 14",
  volumeOff: "M11 5 6 9H2v6h4l5 4z M22 9l-6 6 M16 9l6 6",
  plus: "M12 5v14 M5 12h14",
  trash: "M3 6h18 M8 6V4h8v2 M6 6l1 14h10l1-14",
  scissors:
    "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M20 4 8.1 15.9 M14.5 14.5 20 20 M8.1 8.1 12 12",
  zoomIn: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.3-4.3 M11 8v6 M8 11h6",
  zoomOut: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.3-4.3 M8 11h6",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.3-4.3",
  film: "M3 4h18v16H3z M7 4v16 M17 4v16 M3 9h4 M3 15h4 M17 9h4 M17 15h4",
  music: "M9 18V5l12-2v13 M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M18 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  sliders: "M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6",
  maximize:
    "M8 3H5a2 2 0 0 0-2 2v3 M21 8V5a2 2 0 0 0-2-2h-3 M3 16v3a2 2 0 0 0 2 2h3 M16 21h3a2 2 0 0 0 2-2v-3",
  monitor: "M3 4h18v12H3z M8 20h8 M12 16v4",
  image: "M4 4h16v16H4z M9 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z M20 15l-5-5L4 20",
  x: "M18 6 6 18 M6 6l12 12",
  alert: "M12 3 2 20h20z M12 10v4 M12 17h.01",
  refresh: "M20 11A8 8 0 0 0 6.3 6.3L4 8.5 M4 4v4.5h4.5 M4 13a8 8 0 0 0 13.7 4.7L20 15.5 M20 20v-4.5h-4.5",
  fileMissing: "M14 3H6v18h12V7z M14 3v4h4 M10 12l4 4 M14 12l-4 4",
  magnet: "M6 3v8a6 6 0 0 0 12 0V3 M6 3h4v8a2 2 0 0 0 4 0V3h4 M6 7h4 M14 7h4",
  copy: "M9 9h11v11H9z M5 15H4V4h11v1",
  text: "M5 6V4h14v2 M12 4v16 M9 20h6",
  fit: "M3 12h18 M7 8l-4 4 4 4 M17 8l4 4-4 4",
  chevronRight: "M9 18l6-6-6-6",
  keyboard: "M3 6h18v12H3z M7 10h.01 M11 10h.01 M15 10h.01 M7 14h10",
  diamond: "M12 3l9 9-9 9-9-9z",
  diamondFilled: "M12 3l9 9-9 9-9-9z M12 7l5 5-5 5-5-5z M12 10l2 2-2 2-2-2z",
  chevronUp: "M18 15l-6-6-6 6",
  chevronDown: "M6 9l6 6 6-6",
  flipH: "M12 3v18 M8 7 3 12l5 5z M16 7l5 5-5 5z",
  flipV: "M3 12h18 M7 8l5-5 5 5z M7 16l5 5 5-5z",
  sparkles: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 17l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z",
  power: "M12 3v9 M6.3 6.3a8 8 0 1 0 11.4 0",
  reset: "M4 12a8 8 0 1 0 2.3-5.7L4 8.5 M4 4v4.5h4.5",
  folder: "M3 6h6l2 2h10v11H3z",
  check: "M5 12l5 5 9-10",
  camera: "M4 7h4l2-3h4l2 3h4v13H4z M12 10a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z",
} as const;

export type IconName = keyof typeof PATHS;

interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  name: IconName;
  size?: number;
}

export function Icon({ name, size = 16, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
