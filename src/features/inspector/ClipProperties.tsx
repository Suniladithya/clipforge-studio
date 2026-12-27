import { useEffect, useState } from "react";
import { Button, Field, Readout } from "@/components/ui";
import { renameClipCommand, updateTextCommand } from "@/timeline/commands";
import { clipEnd, sourceOut, type Clip, type TextClip } from "@/timeline/model";
import { getTrack } from "@/timeline/operations";
import { formatTicksTimecode } from "@/timeline/time";
import { deleteSelected, duplicateSelected } from "@/features/timeline/actions";
import { useMediaStore } from "@/store/mediaStore";
import { useProjectStore } from "@/store/projectStore";
import { InspectorSection } from "./InspectorSection";

const KIND_LABEL: Record<Clip["kind"], string> = {
  video: "Video clip",
  audio: "Audio clip",
  image: "Image clip",
  text: "Text clip",
};

const inputClass =
  "h-7 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg focus:border-accent focus:outline-none disabled:opacity-50";

/** Text field that commits on Enter/blur, and resets when the value changes elsewhere (undo). */
function CommitInput({ value, onCommit, disabled, id }: { value: string; onCommit: (v: string) => void; disabled: boolean; id: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      id={id}
      className={inputClass}
      value={draft}
      disabled={disabled}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => (draft.trim() ? onCommit(draft) : setDraft(value))}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setDraft(value);
      }}
    />
  );
}

function TextControls({ clip, locked }: { clip: TextClip; locked: boolean }) {
  const execute = useProjectStore((s) => s.execute);
  const set = (patch: Partial<TextClip["text"]>) => execute(updateTextCommand(clip.id, patch));
  return (
    <InspectorSection title="Text">
      <Field label="Content">
        {(id) => (
          <textarea
            id={id}
            rows={3}
            disabled={locked}
            value={clip.text.content}
            onChange={(e) => set({ content: e.target.value })}
            className="w-full resize-y rounded-md border border-border bg-surface px-2 py-1.5 text-xs text-fg focus:border-accent focus:outline-none disabled:opacity-50"
          />
        )}
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Size">
          {(id) => (
            <input
              id={id}
              type="number"
              min={8}
              max={400}
              disabled={locked}
              value={clip.text.fontSize}
              onChange={(e) => e.target.value && set({ fontSize: Number(e.target.value) })}
              className={inputClass}
            />
          )}
        </Field>
        <Field label="Colour">
          {(id) => (
            <input
              id={id}
              type="color"
              disabled={locked}
              value={clip.text.color}
              onChange={(e) => set({ color: e.target.value })}
              className="h-7 w-full cursor-pointer rounded-md border border-border bg-surface px-1"
            />
          )}
        </Field>
      </div>
      <label className="flex items-center gap-2 text-xs text-fg-muted">
        <input type="checkbox" disabled={locked} checked={clip.text.bold} onChange={(e) => set({ bold: e.target.checked })} />
        Bold
      </label>
      <p className="text-2xs text-fg-subtle">Text is drawn on the preview and in exports in a later phase.</p>
    </InspectorSection>
  );
}

export function ClipProperties({ clip }: { clip: Clip }) {
  const project = useProjectStore((s) => s.project);
  const execute = useProjectStore((s) => s.execute);
  const asset = useMediaStore((s) => ("assetId" in clip ? s.assets.find((a) => a.id === clip.assetId) : undefined));
  const fps = project.settings.frameRate;
  const tc = (t: number) => formatTicksTimecode(t, fps);
  const track = getTrack(project, clip.trackId);
  const locked = track?.locked ?? false;

  return (
    <>
      <InspectorSection title={KIND_LABEL[clip.kind]}>
        {clip.kind !== "text" && (
          <Field label="Name">
            {(id) => (
              <CommitInput id={id} value={clip.name} disabled={locked} onCommit={(v) => execute(renameClipCommand(clip.id, v))} />
            )}
          </Field>
        )}
        <Readout label="Track" value={`${track?.name ?? "?"}${locked ? " (locked)" : ""}`} />
        <Readout label="Start" value={tc(clip.start)} />
        <Readout label="End" value={tc(clipEnd(clip))} />
        <Readout label="Duration" value={tc(clip.duration)} />
      </InspectorSection>

      {clip.kind !== "text" && (
        <InspectorSection title="Source">
          <Readout label="File" value={asset?.fileName ?? "Offline"} />
          {clip.sourceDuration === null ? (
            <Readout label="Range" value="Still image" />
          ) : (
            <>
              <Readout label="In" value={tc(clip.sourceIn)} />
              <Readout label="Out" value={tc(sourceOut(clip))} />
              <Readout label="Source length" value={tc(clip.sourceDuration)} />
            </>
          )}
        </InspectorSection>
      )}

      {clip.kind === "text" && <TextControls clip={clip} locked={locked} />}

      <div className="flex gap-2 px-3 py-3">
        <Button size="sm" icon="copy" disabled={locked} onClick={duplicateSelected}>
          Duplicate
        </Button>
        <Button size="sm" icon="trash" className="ml-auto" disabled={locked} onClick={deleteSelected}>
          Delete
        </Button>
      </div>
    </>
  );
}

export function MultiClipProperties({ count }: { count: number }) {
  return (
    <>
      <InspectorSection title={`${count} clips selected`}>
        <p className="text-xs text-fg-muted">
          Drag any selected clip to move them together. Clips on locked tracks are not changed.
        </p>
      </InspectorSection>
      <div className="flex gap-2 px-3 py-3">
        <Button size="sm" icon="copy" onClick={duplicateSelected}>
          Duplicate all
        </Button>
        <Button size="sm" icon="trash" className="ml-auto" onClick={deleteSelected}>
          Delete all
        </Button>
      </div>
    </>
  );
}
