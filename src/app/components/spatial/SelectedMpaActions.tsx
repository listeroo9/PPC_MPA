import { Archive, ArchiveRestore, FilePen, Pencil, Plus, SquarePen } from "lucide-react";

import { Button } from "../ui/button";
import type {
  BoundaryRevisionAction,
  ComponentWorkspaceActions,
  MpaWorkspaceActions,
  WorkspaceLifecycleKind,
} from "../../lib/workspaceActions";

/**
 * The Map Editor workspace's management actions for the selected MPA and component (Phase 2E-B; the only entry point since Boundary
 * Management was removed in Phase 2E-C). It only renders what `workspaceActions` decided; every button calls an existing MapEditor
 * handler (MPA metadata dialog, lifecycle approval request, component metadata dialog, boundary-draft dialog), so permissions,
 * validation, approvals and audit stay where they were.
 */
export function SelectedMpaActions({
  isAdmin,
  mpaActions,
  component,
  onRequestLifecycle,
  onEditMetadata,
  onAddComponent,
  onEditComponent,
  onBoundaryRevision,
}: {
  isAdmin: boolean;
  mpaActions: MpaWorkspaceActions;
  /** The selected component and what it offers; null while no component is selected. */
  component: { name: string; actions: ComponentWorkspaceActions } | null;
  onRequestLifecycle: (kind: WorkspaceLifecycleKind) => void;
  onEditMetadata: () => void;
  onAddComponent: () => void;
  onEditComponent: () => void;
  onBoundaryRevision: (action: BoundaryRevisionAction) => void;
}) {
  const lifecycleIcon = (kind: WorkspaceLifecycleKind) =>
    kind === "mpa-archive" || kind === "component-retire" ? <Archive aria-hidden="true" /> : <ArchiveRestore aria-hidden="true" />;
  const componentActions = component?.actions;
  const revision = componentActions?.revision;
  const hasComponentButtons = Boolean(revision || componentActions?.metadata || componentActions?.lifecycle);
  // An archived MPA gives the same reason for metadata and components; show each distinct reason once.
  const mpaReasons = [...new Set([mpaActions.metadataUnavailableReason, mpaActions.addComponentUnavailableReason].filter(Boolean))] as string[];

  return (
    <section className="space-y-4 border-t border-line p-4" aria-labelledby="workspace-actions-heading">
      <div>
        <h3 id="workspace-actions-heading" className="text-sm font-semibold text-fg">Manage components &amp; lifecycle</h3>
        <p className="mt-1 text-xs text-fg-secondary">
          {isAdmin
            ? "Component edits are direct and audited. A saved boundary draft stays unverified until you apply it; lifecycle changes are approval requests."
            : "Component, boundary and lifecycle changes are submitted for Admin review. Nothing official changes until an Admin approves it."}
        </p>
      </div>

      <div className="space-y-2" role="group" aria-labelledby="workspace-component-actions-heading">
        <h4 id="workspace-component-actions-heading" className="text-xs font-semibold uppercase tracking-wide text-fg-secondary">
          {component ? `Selected component: ${component.name}` : "Selected component"}
        </h4>
        {!component && (
          <p className="text-xs text-fg-secondary">Select a component on the map or in the list above to edit it, start a boundary revision or request a lifecycle change.</p>
        )}
        {revision?.notices.map((notice) => (
          <p key={notice} className="text-xs text-warning" role="status">{notice}</p>
        ))}
        {componentActions?.note && <p className="text-xs text-fg-secondary">{componentActions.note}</p>}
        {hasComponentButtons && (
          <div className="flex flex-wrap gap-2">
            {revision && (
              <Button type="button" size="sm" variant="secondary" className="pointer-coarse:min-h-11" disabled={revision.disabled} onClick={() => onBoundaryRevision(revision)}>
                <SquarePen aria-hidden="true" />
                {revision.label}
              </Button>
            )}
            {componentActions?.metadata && (
              <Button type="button" size="sm" variant="secondary" className="pointer-coarse:min-h-11" onClick={onEditComponent}>
                <Pencil aria-hidden="true" />
                {componentActions.metadata.label}
              </Button>
            )}
            {componentActions?.lifecycle && (
              <Button type="button" size="sm" variant="secondary" className="pointer-coarse:min-h-11" onClick={() => onRequestLifecycle(componentActions.lifecycle!.kind)}>
                {lifecycleIcon(componentActions.lifecycle.kind)}
                {componentActions.lifecycle.label}
              </Button>
            )}
          </div>
        )}
      </div>

      {(mpaActions.metadata || mpaActions.addComponent || mpaActions.lifecycle || mpaReasons.length > 0) && (
        <div className="space-y-2" role="group" aria-labelledby="workspace-mpa-actions-heading">
          <h4 id="workspace-mpa-actions-heading" className="text-xs font-semibold uppercase tracking-wide text-fg-secondary">This MPA</h4>
          {mpaReasons.map((reason) => <p key={reason} className="text-xs text-fg-secondary">{reason}</p>)}
          <div className="flex flex-wrap gap-2">
            {mpaActions.metadata && (
              <Button type="button" size="sm" variant="secondary" className="pointer-coarse:min-h-11" onClick={onEditMetadata}>
                <FilePen aria-hidden="true" />
                {mpaActions.metadata.label}
              </Button>
            )}
            {mpaActions.addComponent && (
              <Button type="button" size="sm" variant="secondary" className="pointer-coarse:min-h-11" onClick={onAddComponent}>
                <Plus aria-hidden="true" />
                {mpaActions.addComponent.label}
              </Button>
            )}
            {mpaActions.lifecycle && (
              <Button type="button" size="sm" variant="secondary" className="pointer-coarse:min-h-11" onClick={() => onRequestLifecycle(mpaActions.lifecycle!.kind)}>
                {lifecycleIcon(mpaActions.lifecycle.kind)}
                {mpaActions.lifecycle.label}
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
