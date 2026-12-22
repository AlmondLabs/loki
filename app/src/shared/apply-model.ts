import type { AppliedModel, ModelSelection, ReasoningEffort } from "../../../core/models.ts";
import type { Runtime } from "../../../core/attention/protocol.ts";

export interface ApplyModelDeps {
  updateModel: (rt: Runtime, selection: ModelSelection) => Promise<{ applied: AppliedModel | null; error: string | null }>;
  setDeskModel: (scope: string, handle: string, effort: ReasoningEffort | null) => void;
  recordUsed: (handle: string) => void;
}

export async function applyModel(
  deps: ApplyModelDeps,
  scope: string,
  rt: Runtime,
  selection: ModelSelection,
): Promise<{ applied: AppliedModel; error: null } | { applied: null; error: string }> {
  const { applied, error } = await deps.updateModel(rt, selection);
  if (error || !applied) return { applied: null, error: error ?? "the daemon did not return the applied model" };
  deps.setDeskModel(scope, applied.handle, applied.reasoning_effort);
  deps.recordUsed(applied.handle);
  return { applied, error: null };
}
