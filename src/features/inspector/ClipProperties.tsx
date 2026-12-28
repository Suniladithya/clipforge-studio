import { useEffect, useState } from "react";
import { Button, Field, Readout, SegmentedControl } from "@/components/ui";
import { renameClipCommand } from "@/timeline/commands";
import { clipEnd, type Clip } from "@/timeline/model";
import { sourceOut } from "@/timeline/speed";
import { getTrack } from "@/timeline/operations";
import { formatTicksTimecode } from "@/timeline/time";
import { deleteSelected, duplicateSelected } from "@/features/timeline/actions";
import { useMediaStore } from "@/store/mediaStore";
import { useProjectStore } from "@/store/projectStore";
import { InspectorSection } from "./InspectorSection";
import { AdjustSection, AudioSection, CropSection, SpeedSection, TransformSection } from "./controls/ClipSections";
import { EffectsSection, TransitionsSection } from "./controls/EffectsSection";
import { KeyframeEditor } from "./controls/KeyframeEditor";
import { TextSection } from "./controls/TextSection";

type Tab = "Clip" | "Text" | "Video" | "Effects" | "Audio" | "Speed" | "Keys";

const TABS: Record<Clip["kind"], readonly Tab[]> = {
  video: ["Clip", "Video", "Effects", "Audio", "Speed", "Keys"],
  image: ["Clip", "Video", "Effects", "Keys"],
  audio: ["Clip", "Audio", "Speed", "Keys"],
  text: ["Text", "Video", "Effects", "Keys"],
};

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

export function ClipProperties({ clip }: { clip: Clip }) {
  const project = useProjectStore((s) => s.project);
  const execute = useProjectStore((s) => s.execute);
  const asset = useMediaStore((s) => ("assetId" in clip ? s.assets.find((a) => a.id === clip.assetId) : undefined));
  const [wanted, setTab] = useState<Tab>("Clip");
  const fps = project.settings.frameRate;
  const tc = (t: number) => formatTicksTimecode(t, fps);
  const track = getTrack(project, clip.trackId);
  const locked = track?.locked ?? false;
  const tabs = TABS[clip.kind];
  // Keep the chosen tab when switching between clips that have it.
  const tab: Tab = tabs.includes(wanted) ? wanted : (tabs[0] as Tab);

  return (
    <>
      <div className="sticky top-0 z-10 border-b border-border bg-panel px-2 py-2">
        <SegmentedControl<Tab> label="Clip properties" size="sm" value={tab} options={tabs} onValueChange={setTab} />
      </div>

      {tab === "Clip" && (
        <>
          <InspectorSection title={KIND_LABEL[clip.kind]}>
            <Field label="Name">
              {(id) => <CommitInput id={id} value={clip.name} disabled={locked} onCommit={(v) => execute(renameClipCommand(clip.id, v))} />}
            </Field>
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
                  <Readout label="Out" value={tc(Math.round(sourceOut(clip)))} />
                  <Readout label="Source length" value={tc(clip.sourceDuration)} />
                </>
              )}
            </InspectorSection>
          )}
          <div className="flex gap-2 px-3 py-3">
            <Button size="sm" icon="copy" disabled={locked} onClick={duplicateSelected}>
              Duplicate
            </Button>
            <Button size="sm" icon="trash" className="ml-auto" disabled={locked} onClick={deleteSelected}>
              Delete
            </Button>
          </div>
        </>
      )}

      {tab === "Text" && clip.kind === "text" && <TextSection clip={clip} locked={locked} />}

      {tab === "Video" && (
        <>
          <TransformSection clip={clip} locked={locked} />
          {clip.kind !== "text" && <CropSection clip={clip} locked={locked} />}
          <AdjustSection clip={clip} locked={locked} />
        </>
      )}

      {tab === "Effects" && (
        <>
          <TransitionsSection clip={clip} locked={locked} />
          <EffectsSection clip={clip} locked={locked} />
        </>
      )}

      {tab === "Audio" && (clip.kind === "video" || clip.kind === "audio") && <AudioSection clip={clip} locked={locked} />}
      {tab === "Speed" && (clip.kind === "video" || clip.kind === "audio") && <SpeedSection clip={clip} locked={locked} />}
      {tab === "Keys" && <KeyframeEditor clip={clip} locked={locked} />}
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
