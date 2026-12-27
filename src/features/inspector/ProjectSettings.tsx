import { Field, Readout, SegmentedControl, Select, type SelectOption } from "@/components/ui";
import { setAspectRatioCommand, setFrameRateCommand } from "@/timeline/commands";
import { ASPECT_RATIOS, FRAME_RATES, type FrameRate } from "@/timeline/model";
import { projectDuration } from "@/timeline/operations";
import { formatTicksTimecode } from "@/timeline/time";
import { useProjectStore } from "@/store/projectStore";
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
