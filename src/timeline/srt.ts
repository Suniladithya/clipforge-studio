/**
 * SubRip (.srt) subtitles: parse and write. Pure functions, no I/O.
 *
 *     1
 *     00:00:01,000 --> 00:00:03,500
 *     First line
 *     Second line
 *
 * Parsing is lenient the way players are: "." or "," before milliseconds,
 * 1–3 digit milliseconds, missing or wrong cue numbers, extra blank lines,
 * CRLF, and position hints after the times. Formatting tags (<i>, {\an8})
 * are dropped, since cues are rendered with the track's style.
 */

export interface Cue {
  /** Seconds. */
  start: number;
  end: number;
  text: string;
}

export interface SrtParseResult {
  cues: Cue[];
  /** Blocks that could not be read (no valid time line). */
  skipped: number;
}

const TIME = /(\d{1,3}):(\d{1,2}):(\d{1,2})(?:[,.](\d{1,3}))?/;
const TIME_LINE = new RegExp(`^\\s*${TIME.source}\\s*-->\\s*${TIME.source}`);

function seconds(h: string, m: string, s: string, ms: string | undefined): number {
  const frac = ms === undefined ? 0 : Number(ms.padEnd(3, "0")) / 1000;
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + frac;
}

function clean(line: string): string {
  return line
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .trimEnd();
}

export const MAX_CUES = 20_000;

export function parseSrt(text: string): SrtParseResult {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const cues: Cue[] = [];
  let skipped = 0;
  let i = 0;
  while (i < lines.length && cues.length < MAX_CUES) {
    while (i < lines.length && (lines[i] ?? "").trim() === "") i++;
    if (i >= lines.length) break;
    // Optional cue number, then the time line.
    let m = TIME_LINE.exec(lines[i] ?? "");
    if (!m && /^\s*\d+\s*$/.test(lines[i] ?? "")) m = TIME_LINE.exec(lines[++i] ?? "");
    if (!m) {
      skipped++;
      while (i < lines.length && (lines[i] ?? "").trim() !== "") i++;
      continue;
    }
    i++;
    const body: string[] = [];
    while (i < lines.length && (lines[i] ?? "").trim() !== "") {
      // A cue without a blank line before the next one: stop at its time line.
      if (TIME_LINE.test(lines[i] ?? "") || (/^\s*\d+\s*$/.test(lines[i] ?? "") && TIME_LINE.test(lines[i + 1] ?? "")))
        break;
      body.push(clean(lines[i] ?? ""));
      i++;
    }
    const start = seconds(m[1] as string, m[2] as string, m[3] as string, m[4]);
    const end = seconds(m[5] as string, m[6] as string, m[7] as string, m[8]);
    const content = body.join("\n").trim();
    if (end <= start || content === "") {
      skipped++;
      continue;
    }
    cues.push({ start, end, text: content });
  }
  cues.sort((a, b) => a.start - b.start);
  return { cues, skipped };
}

function stamp(t: number): string {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

/** SRT text for cues (sorted by start), CRLF line endings as most players expect. */
export function formatSrt(cues: readonly Cue[]): string {
  return [...cues]
    .sort((a, b) => a.start - b.start)
    .map((c, i) => `${i + 1}\r\n${stamp(c.start)} --> ${stamp(c.end)}\r\n${c.text.replace(/\r?\n/g, "\r\n")}\r\n`)
    .join("\r\n");
}
