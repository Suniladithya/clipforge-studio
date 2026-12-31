/** Context menu contents for clips, empty lane space and track headers. */
import type { MenuItem } from "@/components/ui";
import {
  addTrackCommand,
  removeTrackCommand,
  setReversedCommand,
  updateAudioCommand,
  updateTrackCommand,
} from "@/timeline/commands";
import { clipEnd, type MediaClip, type Track } from "@/timeline/model";
import { clipsOnTrack, editableIds } from "@/timeline/operations";
import { useProjectStore } from "@/store/projectStore";
import { selectedClipIds, useSelectionStore } from "@/store/selectionStore";
import { useTimelineStore } from "@/store/timelineStore";
import {
  addTextAtPlayhead,
  canSplitAtPlayhead,
  deleteSelected,
  duplicateSelected,
  selectAllClips,
  splitAtPlayhead,
} from "./actions";

const execute = useProjectStore.getState().execute;

export function clipMenu(clipId: string): MenuItem[] {
  const sel = useSelectionStore.getState();
  if (!selectedClipIds(sel.selection).includes(clipId)) sel.selectClips([clipId]);
  const project = useProjectStore.getState().project;
  const clip = project.clips[clipId];
  const ids = selectedClipIds(useSelectionStore.getState().selection);
  const editable = editableIds(project, ids).length > 0;
  const n = ids.length;
  const plural = n > 1 ? ` ${n} clips` : "";
  const timeline = useTimelineStore.getState();
  const media = editableIds(project, ids)
    .map((id) => project.clips[id])
    .filter((c): c is MediaClip => c !== undefined && (c.kind === "video" || c.kind === "audio"));
  const allReversed = media.length > 0 && media.every((c) => c.reversed);
  const allMuted = media.length > 0 && media.every((c) => c.audio.muted);
  const mediaIds = media.map((c) => c.id);
  return [
    { label: "Split at playhead", icon: "scissors", shortcut: "S", disabled: !canSplitAtPlayhead(), onSelect: splitAtPlayhead },
    ...(media.length > 0
      ? ([
          {
            label: allReversed ? "Play forwards" : "Reverse",
            icon: "refresh",
            onSelect: () => execute(setReversedCommand(mediaIds, !allReversed)),
          },
          {
            label: allMuted ? "Unmute clip audio" : "Mute clip audio",
            icon: allMuted ? "volume" : "volumeOff",
            onSelect: () => execute(updateAudioCommand(mediaIds, { muted: !allMuted }, allMuted ? "Unmute clip" : "Mute clip")),
          },
        ] satisfies MenuItem[])
      : []),
    { label: `Duplicate${plural}`, icon: "copy", shortcut: "Ctrl+D", disabled: !editable, onSelect: duplicateSelected },
    { label: `Delete${plural}`, icon: "trash", shortcut: "Del", disabled: !editable, danger: true, onSelect: deleteSelected },
    "separator",
    {
      label: "Move playhead to clip start",
      icon: "stepBack",
      disabled: !clip,
      onSelect: () => clip && timeline.setPlayhead(clip.start),
    },
    {
      label: "Move playhead to clip end",
      icon: "stepForward",
      disabled: !clip,
      onSelect: () => clip && timeline.setPlayhead(clipEnd(clip)),
    },
    "separator",
    { label: "Select all clips", shortcut: "Ctrl+A", onSelect: selectAllClips },
  ];
}

export function laneMenu(track: Track): MenuItem[] {
  return [
    { label: "Add text at playhead", icon: "text", shortcut: "T", onSelect: addTextAtPlayhead },
    {
      label: `Select all clips on ${track.name}`,
      onSelect: () => {
        const ids = clipsOnTrack(useProjectStore.getState().project, track.id).map((c) => c.id);
        useSelectionStore.getState().selectClips(ids);
      },
    },
    { label: "Select all clips", shortcut: "Ctrl+A", onSelect: selectAllClips },
    "separator",
    ...trackItems(track),
  ];
}

export function trackItems(track: Track): MenuItem[] {
  const isVideo = track.kind === "video";
  const flag = isVideo ? "hidden" : "muted";
  return [
    {
      label: isVideo ? (track.hidden ? "Show track" : "Hide track") : track.muted ? "Unmute track" : "Mute track",
      icon: isVideo ? (track.hidden ? "eye" : "eyeOff") : track.muted ? "volume" : "volumeOff",
      onSelect: () => execute(updateTrackCommand(track.id, { [flag]: !track[flag] }, isVideo ? "Toggle track visibility" : "Toggle mute")),
    },
    {
      label: track.locked ? "Unlock track" : "Lock track",
      icon: track.locked ? "unlock" : "lock",
      onSelect: () => execute(updateTrackCommand(track.id, { locked: !track.locked }, track.locked ? "Unlock track" : "Lock track")),
    },
    {
      label: "Reset track height",
      onSelect: () => execute(updateTrackCommand(track.id, { height: isVideo ? 64 : 48 }, "Resize track")),
    },
    "separator",
    { label: "Add video track", icon: "plus", onSelect: () => execute(addTrackCommand("video")) },
    { label: "Add audio track", icon: "plus", onSelect: () => execute(addTrackCommand("audio")) },
    {
      label: "Delete track",
      icon: "trash",
      danger: true,
      disabled: track.locked,
      onSelect: () => execute(removeTrackCommand(track.id)),
    },
  ];
}
