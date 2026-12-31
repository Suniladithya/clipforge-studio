import { useEffect, useState } from "react";
import { Button, Dialog, Field, Icon, IconButton, Notice } from "@/components/ui";
import { cn } from "@/lib/cn";
import { formatBytes } from "@/lib/format";
import {
  deleteTemplate,
  listTemplates,
  type ProjectTemplate,
  type RecentProject,
  recentProjects,
  removeRecentProject,
} from "@/lib/tauri/commands";
import { useMediaStore } from "@/store/mediaStore";
import { projectFileName, useProjectStore } from "@/store/projectStore";
import { useExportStore } from "@/store/exportStore";
import { toPayload } from "@/timeline/serialize";
import { errorMessage } from "@/types/system";
import { newProject, openProject, openRecent, saveAsTemplate } from "./projectActions";
import { useProjectUi } from "./projectUi";
import { BUILT_IN_TEMPLATES, builtInProject } from "./templates";

/** Every project dialog. Mount once. */
export function ProjectDialogs() {
  return (
    <>
      <UnsavedChangesDialog />
      <RecoveryDialog />
      <NewProjectDialog />
      <RecentProjectsDialog />
      <MissingMediaDialog />
      <SaveTemplateDialog />
      <ProjectMessages />
    </>
  );
}

function when(iso: string | null): string {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function UnsavedChangesDialog() {
  const unsaved = useProjectUi((s) => s.unsaved);
  const name = useProjectStore((s) => s.project.name);
  const untitled = useProjectStore((s) => s.filePath === null);
  return (
    <Dialog
      open={unsaved !== null}
      title="Unsaved changes"
      onClose={() => unsaved?.resolve("cancel")}
      className="w-[440px]"
      footer={
        <>
          <Button variant="ghost" onClick={() => unsaved?.resolve("discard")}>
            Don’t save
          </Button>
          <Button onClick={() => unsaved?.resolve("cancel")}>Cancel</Button>
          <Button variant="primary" onClick={() => unsaved?.resolve("save")}>
            {untitled ? "Save as…" : "Save"}
          </Button>
        </>
      }
    >
      <p className="text-[13px] leading-relaxed text-fg-muted">
        Save the changes to <span className="font-medium text-fg">{name}</span> before {unsaved?.action ?? "continuing"}
        ?
      </p>
    </Dialog>
  );
}

/** After an interrupted session: keep the unsaved edits, or go back to the last save. */
function RecoveryDialog() {
  const recovery = useProjectStore((s) => s.recovery);
  const name = useProjectStore((s) => s.project.name);
  const hasFile = useProjectStore((s) => s.filePath !== null);
  const resolve = useProjectStore((s) => s.resolveRecovery);
  const clips = useProjectStore((s) => Object.keys(s.project.clips).length);
  return (
    <Dialog
      open={recovery !== null}
      title="Recover unsaved changes?"
      onClose={() => void resolve(true)}
      className="w-[480px]"
      footer={
        <>
          <Button variant="ghost" onClick={() => void resolve(false)}>
            {hasFile ? "Open last saved version" : "Discard changes"}
          </Button>
          <Button variant="primary" icon="refresh" onClick={() => void resolve(true)}>
            Recover
          </Button>
        </>
      }
    >
      <div className="flex gap-3">
        <Icon name="alert" size={20} className="mt-0.5 shrink-0 text-amber-400" />
        <div className="space-y-2 text-[13px] leading-relaxed text-fg-muted">
          <p>
            ClipForge Studio was closed unexpectedly while <span className="font-medium text-fg">{name}</span> had
            unsaved changes. Your edits were kept.
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
            <dt className="text-fg-subtle">Last autosave</dt>
            <dd>{when(recovery?.autosavedAt ?? null)}</dd>
            <dt className="text-fg-subtle">Last saved to file</dt>
            <dd>{hasFile ? when(recovery?.fileSavedAt ?? null) : "never (untitled project)"}</dd>
            <dt className="text-fg-subtle">Clips</dt>
            <dd>{clips}</dd>
          </dl>
          <p className="text-xs text-fg-subtle">
            {hasFile
              ? "Recover restores these edits and saves them to the project file (the previous version is kept as a .bak file)."
              : "Recover restores these edits; save the project to keep them in a file."}
          </p>
        </div>
      </div>
    </Dialog>
  );
}

function NewProjectDialog() {
  const open = useProjectUi((s) => s.dialog === "new");
  const close = () => useProjectUi.getState().show(null);
  const [user, setUser] = useState<ProjectTemplate[]>([]);
  const [choice, setChoice] = useState<string>(BUILT_IN_TEMPLATES[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setError(null);
    listTemplates()
      .then(setUser)
      .catch((e: unknown) => setError(errorMessage(e)));
  }, [open]);

  const create = async () => {
    const builtIn = BUILT_IN_TEMPLATES.find((t) => t.id === choice);
    const mine = user.find((t) => `user-${t.id}` === choice);
    const doc = builtIn
      ? toPayload(builtInProject(builtIn), useExportStore.getState().options)
      : (mine?.document ?? null);
    close();
    await newProject(doc);
  };
  const remove = async (t: ProjectTemplate) => {
    try {
      await deleteTemplate(t.id);
      setUser((list) => list.filter((x) => x.id !== t.id));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const card = (id: string, title: string, sub: string, extra?: React.ReactNode) => (
    <div
      key={id}
      role="radio"
      aria-checked={choice === id}
      tabIndex={0}
      onClick={() => setChoice(id)}
      onDoubleClick={() => void create()}
      onKeyDown={(e) => {
        if (e.key === "Enter") void create();
        if (e.key === " ") setChoice(id);
      }}
      className={cn(
        "group relative flex cursor-pointer flex-col gap-0.5 rounded-md border px-3 py-2 text-left outline-none",
        choice === id
          ? "border-accent bg-accent/10"
          : "border-border hover:border-border-strong focus-visible:border-accent",
      )}
    >
      <span className="text-[13px] font-medium text-fg">{title}</span>
      <span className="text-2xs text-fg-subtle">{sub}</span>
      {extra}
    </div>
  );

  return (
    <Dialog
      open={open}
      title="New project"
      onClose={close}
      className="w-[620px]"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" icon="plus" onClick={() => void create()}>
            Create
          </Button>
        </>
      }
    >
      {error && <Notice tone="error" title="Templates" details={[error]} />}
      <p className="mb-2 text-2xs font-medium tracking-wide text-fg-subtle uppercase">Start from</p>
      <div role="radiogroup" aria-label="Template" className="grid grid-cols-3 gap-2">
        {BUILT_IN_TEMPLATES.map((t) => card(t.id, t.name, t.description))}
      </div>
      {user.length > 0 && (
        <>
          <p className="mt-4 mb-2 text-2xs font-medium tracking-wide text-fg-subtle uppercase">Your templates</p>
          <div role="radiogroup" aria-label="Your templates" className="grid grid-cols-3 gap-2">
            {user.map((t) =>
              card(
                `user-${t.id}`,
                t.name,
                `Saved ${new Date(t.createdAt).toLocaleDateString()}`,
                <span className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                  <IconButton
                    icon="trash"
                    size="xs"
                    label={`Delete template ${t.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void remove(t);
                    }}
                  />
                </span>,
              ),
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}

function RecentProjectsDialog() {
  const open = useProjectUi((s) => s.dialog === "recent");
  const close = () => useProjectUi.getState().show(null);
  const currentId = useProjectStore((s) => s.projectId);
  const [list, setList] = useState<RecentProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setList(null);
    setError(null);
    recentProjects()
      .then(setList)
      .catch((e: unknown) => setError(errorMessage(e)));
  }, [open]);

  const forget = async (id: number) => {
    try {
      await removeRecentProject(id);
      setList((l) => l?.filter((p) => p.id !== id) ?? null);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Dialog
      open={open}
      title="Recent projects"
      onClose={close}
      footer={
        <>
          <Button
            icon="folder"
            onClick={() => {
              close();
              void openProject();
            }}
          >
            Open other…
          </Button>
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
        </>
      }
    >
      {error && <Notice tone="error" title="Recent projects" details={[error]} />}
      {list?.length === 0 && (
        <p className="text-[13px] text-fg-subtle">No saved projects yet. Save a project to see it here.</p>
      )}
      <ul className="flex flex-col gap-1">
        {list?.map((p) => (
          <li
            key={p.id}
            className="group flex items-center gap-2 rounded-md border border-transparent px-2 py-1.5 hover:border-border"
          >
            <button
              type="button"
              disabled={!p.exists}
              onClick={() => {
                close();
                void openRecent(p.id);
              }}
              className="flex min-w-0 flex-1 flex-col items-start text-left disabled:opacity-50"
              title={p.exists ? p.filePath : `${p.filePath} (not found)`}
            >
              <span className="flex items-center gap-2 text-[13px] text-fg">
                {p.name}
                {p.id === currentId && <span className="rounded bg-accent/20 px-1 text-2xs text-accent">open</span>}
                {!p.exists && (
                  <span className="rounded bg-rose-500/20 px-1 text-2xs text-rose-300">file not found</span>
                )}
              </span>
              <span className="w-full truncate font-mono text-2xs text-fg-subtle">{p.filePath}</span>
            </button>
            <span className="text-2xs whitespace-nowrap text-fg-subtle">{p.openedAt ? when(p.openedAt) : ""}</span>
            {p.id !== currentId && (
              <IconButton
                icon="x"
                size="xs"
                label={`Remove ${p.name} from the list`}
                onClick={() => void forget(p.id)}
              />
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/** Lists files that can't be found, with relinking (one by one, or by searching a folder). */
function MissingMediaDialog() {
  const open = useProjectUi((s) => s.dialog === "missing");
  const close = () => useProjectUi.getState().show(null);
  const assets = useMediaStore((s) => s.assets);
  const relink = useMediaStore((s) => s.relink);
  const relinkFolder = useMediaStore((s) => s.relinkFolder);
  const clips = useProjectStore((s) => s.project.clips);
  const [result, setResult] = useState<string | null>(null);
  useEffect(() => {
    if (open) setResult(null);
  }, [open]);
  const missing = assets.filter((a) => a.missing);
  const uses = (id: number) => Object.values(clips).filter((c) => c.kind !== "text" && c.assetId === id).length;

  return (
    <Dialog
      open={open}
      title={missing.length > 0 ? `Missing media (${missing.length})` : "Missing media"}
      onClose={close}
      className="w-[600px]"
      footer={
        <>
          <Button
            icon="search"
            disabled={missing.length === 0}
            onClick={async () => {
              const r = await relinkFolder();
              if (r)
                setResult(
                  `Relinked ${r.relinked} file${r.relinked === 1 ? "" : "s"}; ${r.notFound} not found in that folder.`,
                );
            }}
          >
            Search folder…
          </Button>
          <Button variant="primary" onClick={close}>
            {missing.length > 0 ? "Continue offline" : "Done"}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-[13px] leading-relaxed text-fg-muted">
        {missing.length > 0
          ? "These files were moved, renamed or are on a drive that isn’t connected. Clips using them show as offline until you locate them. The files themselves are never changed."
          : "All media files are available."}
      </p>
      {result && <p className="mb-2 text-xs text-accent">{result}</p>}
      <ul className="flex flex-col gap-1">
        {missing.map((a) => (
          <li key={a.id} className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5">
            <Icon
              name={a.kind === "audio" ? "music" : a.kind === "image" ? "image" : "film"}
              size={14}
              className="shrink-0 text-fg-subtle"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] text-fg">{a.fileName}</p>
              <p className="truncate font-mono text-2xs text-fg-subtle" title={a.filePath}>
                {a.filePath}
              </p>
            </div>
            <span className="text-2xs whitespace-nowrap text-fg-subtle">
              {uses(a.id)} clip{uses(a.id) === 1 ? "" : "s"} · {formatBytes(a.fileSize)}
            </span>
            <Button size="sm" icon="folder" onClick={() => void relink(a.id)}>
              Locate…
            </Button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function SaveTemplateDialog() {
  const open = useProjectUi((s) => s.dialog === "saveTemplate");
  const close = () => useProjectUi.getState().show(null);
  const projectName = useProjectStore((s) => s.project.name);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setName(projectName);
      setError(null);
    }
  }, [open, projectName]);
  const save = async () => {
    const err = await saveAsTemplate(name);
    if (err) setError(err);
    else close();
  };
  return (
    <Dialog
      open={open}
      title="Save as template"
      onClose={close}
      className="w-[440px]"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!name.trim()} onClick={() => void save()}>
            Save template
          </Button>
        </>
      }
    >
      <Field
        label="Template name"
        hint="Keeps the settings, tracks, text, subtitles and markers; media clips are left out."
      >
        {(id) => (
          <input
            id={id}
            value={name}
            maxLength={100}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && name.trim()) void save();
            }}
            className="h-8 rounded-md border border-border bg-surface px-2 text-[13px] text-fg focus:border-accent focus:outline-none"
          />
        )}
      </Field>
      {error && (
        <div className="mt-3">
          <Notice tone="error" title="Could not save the template" details={[error]} />
        </div>
      )}
    </Dialog>
  );
}

/** File errors and one-off notices (e.g. a damaged file opened from its backup). */
function ProjectMessages() {
  const fileError = useProjectStore((s) => s.fileError);
  const notice = useProjectStore((s) => s.notice);
  const fileName = useProjectStore((s) => projectFileName(s.filePath));
  if (!fileError && !notice) return null;
  return (
    <div className="fixed top-14 left-1/2 z-[900] flex w-[32rem] max-w-[90vw] -translate-x-1/2 flex-col gap-2 bg-panel shadow-xl shadow-black/50">
      {fileError && (
        <Notice
          tone="error"
          title="Project file"
          details={[fileError]}
          onDismiss={() => useProjectStore.getState().dismissFileError()}
        />
      )}
      {notice && (
        <Notice
          tone="warning"
          title={fileName ?? "Project"}
          details={[notice]}
          onDismiss={() => useProjectStore.getState().dismissNotice()}
        />
      )}
    </div>
  );
}
