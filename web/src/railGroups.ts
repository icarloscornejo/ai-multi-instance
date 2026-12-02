import { arrayMove } from "@dnd-kit/sortable";
import type { Instance } from "./types";

export interface OrchestratorGroup {
  orchestrator: Instance;
  children: Instance[];
}

// Display grouping only, the stored order is untouched. A parentId that points at no known
// orchestrator leaves the instance with the normal ones, so nothing ever disappears.
export function groupInstances(instances: Instance[]): { groups: OrchestratorGroup[]; normal: Instance[] } {
  const groups: Map<string, OrchestratorGroup> = new Map(
    instances
      .filter((instance) => instance.orchestrator !== undefined)
      .map((orchestrator) => [orchestrator.id, { orchestrator, children: [] }]),
  );
  const normal: Instance[] = [];
  for (const instance of instances) {
    if (instance.orchestrator !== undefined) continue;
    const group: OrchestratorGroup | undefined = groups.get(instance.parentId ?? "");
    (group?.children ?? normal).push(instance);
  }
  return { groups: [...groups.values()], normal };
}

// The server only accepts a permutation of every id, so the normal ids swap among their own
// slots and everything else stays where it was. null means there is nothing to save.
export function reorderNormal(
  allIds: string[],
  normalIds: string[],
  activeId: string,
  overId: string | null,
): string[] | null {
  const fromIndex: number = normalIds.indexOf(activeId);
  const toIndex: number = overId === null ? -1 : normalIds.indexOf(overId);
  if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return null;
  const moved: string[] = arrayMove(normalIds, fromIndex, toIndex);
  const normalSet: Set<string> = new Set(normalIds);
  let nextNormal: number = 0;
  return allIds.map((id) => (normalSet.has(id) ? moved[nextNormal++] : id));
}
