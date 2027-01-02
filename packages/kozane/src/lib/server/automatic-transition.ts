/** Identify transitions that ordinary startup stages and `kozane db migrate` resumes. */
import { UnavailableError } from "../../services/errors.js";

export const automaticInitializationId = "node-workspace-initialization:v1:";
export const automaticEpochId = "node-workspace-epoch:v1:";

/** How long a blocked write waits for another process to finish preparing the workspace. */
const PREPARATION_WAIT_MS = 5_000;
const PREPARATION_POLL_MS = 100;

/** Take the stored request of an unfinished transition. */
export function isAutomaticTransition(request: string): boolean {
  const { kind, id } = JSON.parse(request) as { kind?: unknown; id?: unknown };
  if (typeof id !== "string") return false;
  return (
    (kind === "initialize" && id.startsWith(automaticInitializationId)) ||
    (kind === "migrate" && id.startsWith(automaticEpochId))
  );
}

export class WorkspacePreparationPendingError extends UnavailableError {
  override name = "WorkspacePreparationPendingError";
  constructor() {
    super(
      "Workspace writes are blocked by a transition: preparing this workspace has not finished. " +
        "If no other Kozane process is still starting, run 'kozane db migrate' to resume it.",
    );
  }
}

/**
 * Retry `admit` while another process may still be preparing the workspace. An interrupted
 * preparation never finishes by itself, so after one full wait later calls fail at once.
 */
export function createPreparationWait() {
  let waited = false;
  return async function admitWhenPrepared<T>(admit: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + PREPARATION_WAIT_MS;
    for (;;) {
      try {
        const admitted = await admit();
        waited = false;
        return admitted;
      } catch (error) {
        if (!(error instanceof WorkspacePreparationPendingError) || waited) throw error;
        if (Date.now() >= deadline) {
          waited = true;
          throw error;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, PREPARATION_POLL_MS));
    }
  };
}
