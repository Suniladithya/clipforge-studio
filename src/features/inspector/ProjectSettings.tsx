import { Field, Readout, SegmentedControl, Select, type SelectOption } from "@/components/ui";
import { setAspectRatioCommand, setFrameRateCommand } from "@/timeline/commands";
import { ASPECT_RATIOS, FRAME_RATES, type FrameRate } from "@/timeline/model";
import { projectDuration } from "@/timeline/operations";
import { formatTicksTimecode } from "@/timeline/time";
import { projectFileName, useProjectPrefs, useProjectStore } from "@/store/projectStore";

import { resolutionFor } from "@/types/project";
import { InspectorSection } from "./InspectorSection";

const FRAME_RATE_OPTIONS: readonly SelectOption<FrameRate>[] = FRAME_RATES.map((fps) => ({
  value: fps,
  label: `${fps} fps`,
}));

export function ProjectSettings() {
  const project = useProjectStore((s) => s.project);
  const execute = useProjectStore((s) => s.execute);
  const { aspectRatio, frameRate } = project.settings;
  const { width, height } = resolutionFor(aspectRatio);

  return (
    <>
      <InspectorSection title="Project">
        <Field label="Aspect ratio">
          {(id) => (
            <SegmentedControl
              id={id}
              label="Aspect ratio"
              value={aspectRatio}
              options={ASPECT_RATIOS}
              onValueChange={(r) => execute(setAspectRatioCommand(r))}
            />
          )}
        </Field>
        <Field label="Frame rate" hint="Changing it re-aligns clips to the new frame grid.">
          {(id) => (
            <Select
              id={id}
              value={frameRate}
              options={FRAME_RATE_OPTIONS}
              onValueChange={(fps) => execute(setFrameRateCommand(fps))}
            />
          )}
        </Field>
      </InspectorSection>

      <ProjectFileSection />

      <InspectorSection title="Output">
        <Readout label="Name" value={project.name} />
        <Readout label="Resolution" value={`${width} × ${height}`} />
        <Readout label="Frame rate" value={`${frameRate} fps`} />
        <Readout label="Duration" value={formatTicksTimecode(projectDuration(project), frameRate)} />
        <Readout label="Tracks / clips" value={`${project.tracks.length} / ${Object.keys(project.clips).length}`} />
      </InspectorSection>

      <p className="px-3 py-3 text-xs leading-relaxed text-fg-subtle">
        Select a clip or track in the timeline to see and edit its properties.
      </p>
    </>
  );
}

const AUTOSAVE_MINUTES = ["1", "2", "5", "10"] as const;

/** Where the project is saved, and how it autosaves. */
function ProjectFileSection() {
  const filePath = useProjectStore((s) => s.filePath);
  const dirty = useProjectStore((s) => s.dirty);
  const lastFileSave = useProjectStore((s) => s.lastFileSave);
  const markers = useProjectStore((s) => s.project.markers.length);
  const autosave = useProjectPrefs((s) => s.autosave);
  const minutes = useProjectPrefs((s) => s.autosaveMinutes);
  const setPrefs = useProjectPrefs((s) => s.set);
  return (
    <InspectorSection title="Project file">
      <Readout label="File" value={projectFileName(filePath) ?? "Not saved yet"} />
      {filePath && (
        <p className="truncate font-mono text-2xs text-fg-subtle" title={filePath}>
          {filePath}
        </p>
      )}
      <Readout label="Status" value={dirty ? "Unsaved changes" : filePath ? "Saved" : "Empty"} />
      {lastFileSave && <Readout label="Last saved" value={new Date(lastFileSave).toLocaleTimeString()} />}
      <Readout label="Markers" value={String(markers)} />
      <Field label="Autosave to file" hint="Edits are also kept for crash recovery as you work, whether this is on or not.">
        {(id) => (
          <label htmlFor={id} className="flex items-center gap-2 text-xs text-fg-muted">
            <input
              id={id}
              type="checkbox"
              checked={autosave}
              onChange={(e) => setPrefs({ autosave: e.target.checked })}
              className="accent-[var(--color-accent)]"
            />
            Save the project file automatically
          </label>
        )}
      </Field>
      {autosave && (
        <Field label="Every (minutes)">
          {(id) => (
            <SegmentedControl
              id={id}
              label="Autosave interval in minutes"
              size="sm"
              value={String(minutes) as (typeof AUTOSAVE_MINUTES)[number]}
              options={AUTOSAVE_MINUTES}
              onValueChange={(m) => setPrefs({ autosaveMinutes: Number(m) as 1 | 2 | 5 | 10 })}
            />
          )}
        </Field>
      )}
    </InspectorSection>
  );
}
