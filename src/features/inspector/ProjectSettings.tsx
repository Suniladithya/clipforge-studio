import { Field, Readout, SegmentedControl, Select, type SelectOption } from "@/components/ui";
import { useProjectStore } from "@/store/projectStore";
import { ASPECT_RATIOS, FRAME_RATES, resolutionFor, type FrameRate } from "@/types/project";
import { InspectorSection } from "./InspectorSection";

const FRAME_RATE_OPTIONS: readonly SelectOption<FrameRate>[] = FRAME_RATES.map((fps) => ({
  value: fps,
  label: `${fps} fps`,
}));

export function ProjectSettings() {
  const name = useProjectStore((s) => s.name);
  const aspectRatio = useProjectStore((s) => s.aspectRatio);
  const frameRate = useProjectStore((s) => s.frameRate);
  const setAspectRatio = useProjectStore((s) => s.setAspectRatio);
  const setFrameRate = useProjectStore((s) => s.setFrameRate);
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
              onValueChange={setAspectRatio}
            />
          )}
        </Field>
        <Field label="Frame rate">
          {(id) => (
            <Select id={id} value={frameRate} options={FRAME_RATE_OPTIONS} onValueChange={setFrameRate} />
          )}
        </Field>
      </InspectorSection>

      <InspectorSection title="Output">
        <Readout label="Name" value={name} />
        <Readout label="Resolution" value={`${width} × ${height}`} />
        <Readout label="Frame rate" value={`${frameRate} fps`} />
      </InspectorSection>

      <p className="px-3 py-3 text-xs leading-relaxed text-fg-subtle">
        Select a track in the timeline to see its properties. Clip properties will appear here once
        media can be placed on the timeline.
      </p>
    </>
  );
}
