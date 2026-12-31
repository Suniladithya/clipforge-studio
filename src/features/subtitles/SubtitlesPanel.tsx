import { memo, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import {
  Button,
  EmptyState,
  IconButton,
  Notice,
  Panel,
  PanelHeader,
  ScrollArea,
  Select,
  type SelectOption,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { isTauri, readSubtitlesDialog, writeSubtitlesDialog } from "@/lib/tauri/commands";
import { useProjectStore } from "@/store/projectStore";
import { useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import {
  addCueCommand,
  addSubtitleTrackCommand,
  deleteClipsCommand,
  importCuesCommand,
  setSubtitleStyleCommand,
  updateCueCommand,
  updateTrackCommand,
} from "@/timeline/commands";
import { clipEnd, type TextClip } from "@/timeline/model";
import { formatSrt, parseSrt } from "@/timeline/srt";
import { cuesOf, exportCues, SUBTITLE_Y, subtitleTracks } from "@/timeline/subtitles";
import { formatTicksTimecode, parseTimecode } from "@/timeline/time";
import { errorMessage } from "@/types/system";

const execute = (...args: Parameters<ReturnType<typeof useProjectStore.getState>["execute"]>) =>
  useProjectStore.getState().execute(...args);

/**
 * Subtitle editor: the cues of a subtitle track as an editable list (times
 * and text), track-wide styling, and SRT import/export. Cues are text clips
 * on the track, so they also show and edit on the timeline.
 */
export const SubtitlesPanel = memo(function SubtitlesPanel({ tabs }: { tabs: ReactNode }) {
  const project = useProjectStore((s) => s.project);
  const tracks = useMemo(() => subtitleTracks(project), [project]);
  const [trackId, setTrackId] = useState<string | null>(null);
  const track = tracks.find((t) => t.id === trackId) ?? tracks[0] ?? null;
  const [message, setMessage] = useState<{ tone: "error" | "warning"; text: string } | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const addTrack = () => {
    const c = addSubtitleTrackCommand();
    if (execute(c)) setTrackId(c.created[0] ?? null);
  };

  const importSrt = async () => {
    setMessage(null);
    setInfo(null);
    try {
      const file = await readSubtitlesDialog();
      if (!file) return;
      const parsed = parseSrt(file.text);
      if (parsed.cues.length === 0) {
        setMessage({ tone: "warning", text: `${file.fileName} has no subtitles that could be read.` });
        return;
      }
      let target = track?.id ?? null;
      if (!target) {
        const c = addSubtitleTrackCommand();
        execute(c);
        target = c.created[0] ?? null;
        setTrackId(target);
      }
      if (!target) return;
      const existing = cuesOf(useProjectStore.getState().project, target).length;
      if (existing > 0) {
        const replace = await ask(
          `Replace the ${existing} subtitle${existing === 1 ? "" : "s"} on this track with the ${parsed.cues.length} from ${file.fileName}?`,
          { title: "Import subtitles", kind: "warning", okLabel: "Replace", cancelLabel: "Cancel" },
        );
        if (!replace) return;
      }
      const c = importCuesCommand(target, parsed.cues, "replace");
      execute(c);
      setInfo(
        `Imported ${c.added} subtitle${c.added === 1 ? "" : "s"} from ${file.fileName}` +
          (parsed.skipped > 0
            ? ` (${parsed.skipped} unreadable block${parsed.skipped === 1 ? "" : "s"} skipped)`
            : "") +
          ".",
      );
    } catch (e) {
      setMessage({ tone: "error", text: errorMessage(e) });
    }
  };

  const exportSrt = async () => {
    if (!track) return;
    setMessage(null);
    setInfo(null);
    try {
      const project = useProjectStore.getState().project;
      const name = await writeSubtitlesDialog(
        formatSrt(exportCues(project, track.id)),
        `${project.name} - ${track.name}`,
      );
      if (name) setInfo(`Saved ${name}.`);
    } catch (e) {
      setMessage({ tone: "error", text: errorMessage(e) });
    }
  };

  const desktop = isTauri();
  return (
    <Panel label="Subtitles" className="relative h-full">
      <PanelHeader
        title="Subtitles"
        icon="text"
        tabs={tabs}
        actions={
          <>
            <IconButton icon="import" label="Import SRT…" disabled={!desktop} onClick={() => void importSrt()} />
            <IconButton
              icon="export"
              label="Export SRT…"
              disabled={!desktop || !track}
              onClick={() => void exportSrt()}
            />
          </>
        }
      />
      {message && (
        <div className="shrink-0 border-b border-border p-2">
          <Notice tone={message.tone} title="Subtitles" details={[message.text]} onDismiss={() => setMessage(null)} />
        </div>
      )}
      {info && (
        <p role="status" className="shrink-0 border-b border-border px-3 py-1.5 text-2xs text-accent">
          {info}
        </p>
      )}
      {track ? (
        <TrackEditor
          trackId={track.id}
          trackName={track.name}
          locked={track.locked}
          hidden={track.hidden}
          tracks={tracks.map((t) => ({ value: t.id, label: t.name }))}
          onTrack={setTrackId}
          onAddTrack={addTrack}
        />
      ) : (
        <ScrollArea className="flex">
          <EmptyState
            className="m-auto"
            icon="text"
            title="No subtitle track"
            description="Add a subtitle track and type cues, or import an .srt file."
            action={
              <div className="flex gap-2">
                <Button size="sm" icon="plus" onClick={addTrack}>
                  Add subtitle track
                </Button>
                <Button size="sm" icon="import" disabled={!desktop} onClick={() => void importSrt()}>
                  Import SRT…
                </Button>
              </div>
            }
          />
        </ScrollArea>
      )}
    </Panel>
  );
});

function TrackEditor({
  trackId,
  trackName,
  locked,
  hidden,
  tracks,
  onTrack,
  onAddTrack,
}: {
  trackId: string;
  trackName: string;
  locked: boolean;
  hidden: boolean;
  tracks: SelectOption<string>[];
  onTrack: (id: string) => void;
  onAddTrack: () => void;
}) {
  const project = useProjectStore((s) => s.project);
  const cues = useMemo(() => cuesOf(project, trackId), [project, trackId]);
  const playhead = useTimelineStore((s) => s.playhead);
  const fps = project.settings.frameRate;
  const active = cues.find((c) => c.start <= playhead && playhead < clipEnd(c))?.id ?? null;
  const [focus, setFocus] = useState<string | null>(null);

  const add = () => {
    const c = addCueCommand(trackId, playhead);
    if (execute(c) && c.created[0]) {
      useSelectionStore.getState().selectClips(c.created);
      setFocus(c.created[0]);
    }
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-2 py-1.5">
        {tracks.length > 1 ? (
          <div className="min-w-0 flex-1">
            <Select value={trackId} options={tracks} onValueChange={onTrack} />
          </div>
        ) : (
          <span className="min-w-0 flex-1 truncate text-xs text-fg-muted">{trackName}</span>
        )}
        <IconButton icon="plus" size="sm" label="Add another subtitle track" onClick={onAddTrack} />
        <IconButton
          icon={hidden ? "eyeOff" : "eye"}
          size="sm"
          pressed={hidden}
          label={hidden ? "Show subtitles" : "Hide subtitles"}
          onClick={() => execute(updateTrackCommand(trackId, { hidden: !hidden }, "Toggle subtitles"))}
        />
        <Button
          size="sm"
          icon="plus"
          disabled={locked || active !== null}
          onClick={add}
          title="Add a subtitle at the playhead"
        >
          Add
        </Button>
      </div>
      <StyleBar trackId={trackId} first={cues[0] ?? null} disabled={locked || cues.length === 0} />
      <ScrollArea className="flex flex-col">
        {cues.length === 0 ? (
          <p className="p-4 text-center text-xs text-fg-subtle">No subtitles yet. Move the playhead and press Add.</p>
        ) : (
          <ol className="flex flex-col">
            {cues.map((c, i) => (
              <CueRow
                key={c.id}
                index={i + 1}
                cue={c}
                fps={fps}
                active={c.id === active}
                locked={locked}
                autoFocus={focus === c.id}
                onFocused={() => setFocus(null)}
              />
            ))}
          </ol>
        )}
      </ScrollArea>
      <p className="shrink-0 border-t border-border px-3 py-1.5 text-2xs text-fg-subtle">
        {cues.length} subtitle{cues.length === 1 ? "" : "s"} · times as HH:MM:SS:FF or seconds · Shift+Enter for a new
        line
      </p>
    </>
  );
}

function TimeField({
  value,
  fps,
  disabled,
  label,
  onCommit,
}: {
  value: number;
  fps: 24 | 25 | 30 | 50 | 60;
  disabled: boolean;
  label: string;
  onCommit: (t: number) => void;
}) {
  const shown = formatTicksTimecode(value, fps);
  const [draft, setDraft] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setDraft(shown);
    setBad(false);
  }, [shown]);
  const commit = () => {
    const t = parseTimecode(draft, fps);
    if (t === null) {
      setBad(true);
      return;
    }
    setBad(false);
    if (t !== value) onCommit(t);
    else setDraft(shown);
  };
  return (
    <input
      aria-label={label}
      aria-invalid={bad}
      value={draft}
      disabled={disabled}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setDraft(shown);
          setBad(false);
        }
      }}
      className={cn(
        "h-6 w-[6.6rem] rounded border bg-surface px-1.5 font-mono text-[11px] text-fg focus:border-accent focus:outline-none",
        bad ? "border-rose-500" : "border-border",
      )}
    />
  );
}

function CueRow({
  index,
  cue,
  fps,
  active,
  locked,
  autoFocus,
  onFocused,
}: {
  index: number;
  cue: TextClip;
  fps: 24 | 25 | 30 | 50 | 60;
  active: boolean;
  locked: boolean;
  autoFocus: boolean;
  onFocused: () => void;
}) {
  const selected = useSelectionStore((s) => s.selection?.kind === "clips" && s.selection.ids.includes(cue.id));
  const [text, setText] = useState(cue.text.content);
  const area = useRef<HTMLTextAreaElement>(null);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => setText(cue.text.content), [cue.text.content]);
  useEffect(() => {
    if (autoFocus) {
      area.current?.focus();
      area.current?.select();
      onFocused();
    }
  }, [autoFocus, onFocused]);
  useEffect(() => {
    if (active) row.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const commitText = () => {
    if (text !== cue.text.content) execute(updateCueCommand(cue.id, { text }));
  };
  const goTo = () => {
    useTimelineStore.getState().setPlayhead(cue.start);
    useSelectionStore.getState().selectClips([cue.id]);
  };

  return (
    <li
      ref={row}
      className={cn(
        "group flex gap-2 border-b border-border/60 px-2 py-1.5",
        active && "bg-accent/10",
        selected && "shadow-[inset_2px_0_0_var(--color-accent)]",
      )}
    >
      <button
        type="button"
        onClick={goTo}
        title="Go to this subtitle"
        className="w-5 shrink-0 pt-0.5 text-right font-mono text-[10px] text-fg-subtle hover:text-accent"
      >
        {index}
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-1">
          <TimeField
            label={`Subtitle ${index} start`}
            value={cue.start}
            fps={fps}
            disabled={locked}
            onCommit={(t) => execute(updateCueCommand(cue.id, { start: t }, "Move subtitle"))}
          />
          <span className="text-2xs text-fg-subtle">→</span>
          <TimeField
            label={`Subtitle ${index} end`}
            value={clipEnd(cue)}
            fps={fps}
            disabled={locked}
            onCommit={(t) => execute(updateCueCommand(cue.id, { end: t }, "Trim subtitle"))}
          />
          <span className="ml-auto opacity-0 group-hover:opacity-100 focus-within:opacity-100">
            <IconButton
              icon="trash"
              size="xs"
              label={`Delete subtitle ${index}`}
              disabled={locked}
              onClick={() => execute(deleteClipsCommand([cue.id]))}
            />
          </span>
        </div>
        <textarea
          ref={area}
          aria-label={`Subtitle ${index} text`}
          value={text}
          disabled={locked}
          rows={Math.min(4, Math.max(1, text.split("\n").length))}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => useSelectionStore.getState().selectClips([cue.id])}
          onBlur={commitText}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.blur();
            }
            if (e.key === "Escape") {
              setText(cue.text.content);
              e.currentTarget.blur();
            }
          }}
          className="resize-none rounded border border-transparent bg-transparent px-1 py-0.5 text-xs leading-snug text-fg hover:border-border focus:border-accent focus:bg-surface focus:outline-none"
        />
      </div>
    </li>
  );
}

const SIZES: SelectOption<number>[] = [32, 38, 46, 54, 64, 76].map((v) => ({ value: v, label: `${v} px` }));
const POSITIONS: SelectOption<number>[] = [
  { value: -0.38, label: "Top" },
  { value: 0, label: "Middle" },
  { value: SUBTITLE_Y, label: "Bottom" },
];

/** Style for the whole track (applied to every cue; new cues copy it). */
function StyleBar({ trackId, first, disabled }: { trackId: string; first: TextClip | null; disabled: boolean }) {
  const style = first?.text;
  const y = first?.params.y?.value ?? SUBTITLE_Y;
  const apply = (patch: Parameters<typeof setSubtitleStyleCommand>[1], newY?: number) =>
    execute(setSubtitleStyleCommand(trackId, patch, newY));
  const nearest = POSITIONS.reduce((a, b) => (Math.abs(b.value - y) < Math.abs(a.value - y) ? b : a));
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-2 py-1.5">
      <div className="w-[5.2rem]">
        <Select<number>
          value={SIZES.find((s) => s.value === style?.fontSize)?.value ?? 46}
          options={SIZES}
          disabled={disabled}
          onValueChange={(fontSize) => apply({ fontSize })}
        />
      </div>
      <div className="w-[5.6rem]">
        <Select<number>
          value={nearest.value}
          options={POSITIONS}
          disabled={disabled}
          onValueChange={(v) => apply({}, v)}
        />
      </div>
      <input
        type="color"
        aria-label="Subtitle colour"
        disabled={disabled}
        value={(style?.color ?? "#ffffff").slice(0, 7)}
        onChange={(e) => apply({ color: e.target.value })}
        className="h-6 w-7 cursor-pointer rounded border border-border bg-surface disabled:opacity-40"
      />
      <button
        type="button"
        aria-pressed={style?.background !== null && style !== undefined}
        disabled={disabled}
        onClick={() => apply({ background: style?.background ? null : "#000000a6" })}
        className={cn(
          "h-6 rounded border px-1.5 text-2xs disabled:opacity-40",
          style?.background ? "border-accent bg-accent/15 text-fg" : "border-border text-fg-muted",
        )}
        title="Box behind the text"
      >
        Box
      </button>
      <button
        type="button"
        aria-pressed={!!style?.bold}
        disabled={disabled}
        onClick={() => apply({ bold: !style?.bold })}
        className={cn(
          "h-6 w-6 rounded border text-2xs font-bold disabled:opacity-40",
          style?.bold ? "border-accent bg-accent/15" : "border-border text-fg-muted",
        )}
        title="Bold"
      >
        B
      </button>
      <button
        type="button"
        aria-pressed={(style?.outlineWidth ?? 0) > 0}
        disabled={disabled}
        onClick={() => apply({ outlineWidth: (style?.outlineWidth ?? 0) > 0 ? 0 : 3, outlineColor: "#000000" })}
        className={cn(
          "h-6 rounded border px-1.5 text-2xs disabled:opacity-40",
          (style?.outlineWidth ?? 0) > 0 ? "border-accent bg-accent/15 text-fg" : "border-border text-fg-muted",
        )}
        title="Black outline"
      >
        Outline
      </button>
    </div>
  );
}
