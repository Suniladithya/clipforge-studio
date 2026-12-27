import { Notice } from "@/components/ui";
import { useProjectStore } from "@/store/projectStore";

/** Shows (once) why the saved timeline could not be restored. */
export function ProjectLoadNotice() {
  const error = useProjectStore((s) => s.loadError);
  if (!error) return null;
  return (
    <div className="fixed top-14 left-1/2 z-[900] w-[32rem] max-w-[90vw] -translate-x-1/2 bg-panel shadow-xl shadow-black/50">
      <Notice
        tone="warning"
        title="Project not restored"
        details={[error]}
        onDismiss={() => useProjectStore.setState({ loadError: null })}
      />
    </div>
  );
}
