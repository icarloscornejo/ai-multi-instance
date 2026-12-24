import { arrayMove } from "@dnd-kit/sortable";
import type { Instance, ReportedConductor } from "./types";

export interface RemoteOrchestrator {
  name: string;
  computer: string;
}

export interface ConductorGroup {
  id: string;
  name: string;
  // Reported once, and not for a while.
  silent: boolean;
  children: Instance[];
}

// An orchestrator has its session here, or runs on another computer.
export type OrchestratorGroup = { id: string; conductors: ConductorGroup[]; children: Instance[] } & (
  | { orchestrator: Instance; remote?: undefined }
  | { orchestrator?: undefined; remote: RemoteOrchestrator }
);

// The server's REPORT_FRESH_MS; its module reads files, so the web cannot import it.
const REPORT_FRESH_MS = 5 * 60_000;

export const remoteId = ({ name, computer }: RemoteOrchestrator): string => `remote:${JSON.stringify([computer, name])}`;
export const remoteLabel = ({ name, computer }: RemoteOrchestrator): string => `${name} (${computer})`;
export const childrenOf = (group: OrchestratorGroup): Instance[] => [...group.conductors.flatMap((one) => one.children), ...group.children];

const CONDUCTOR_PARENT_PREFIX = "conductor:";

// The name of the conductor (drvr) that created an instance, which has no instance of its own.
export function conductorName(parentId: string | undefined): string | undefined {
  return parentId?.startsWith(CONDUCTOR_PARENT_PREFIX) ? parentId.slice(CONDUCTOR_PARENT_PREFIX.length) : undefined;
}

// Display grouping only, the stored order is untouched. A parentId that points at no known
// orchestrator leaves the instance with the normal ones, so nothing ever disappears. A conductor
// goes under the orchestrator it reported; one with none here is returned in `conductors`.
export function groupInstances(
  instances: Instance[],
  reported: ReportedConductor[] = [],
): { groups: OrchestratorGroup[]; conductors: ConductorGroup[]; normal: Instance[] } {
  const groups: Map<string, OrchestratorGroup> = new Map(
    instances
      .filter((instance) => instance.orchestrator !== undefined)
      .map((orchestrator) => [orchestrator.id, { id: orchestrator.id, orchestrator, conductors: [], children: [] }]),
  );
  const conductors: Map<string, ConductorGroup> = new Map();
  const loose: ConductorGroup[] = [];
  const normal: Instance[] = [];
  const conductorGroup = (name: string, silent: boolean): ConductorGroup => {
    const group: ConductorGroup = { id: `conductor:${name}`, name, silent, children: [] };
    conductors.set(name, group);
    return group;
  };

  for (const { name, orchestrator, reportAgeMs } of reported) {
    // Negative is a clock that moved back, as stale as an old one.
    const group: ConductorGroup = conductorGroup(name, reportAgeMs < 0 || reportAgeMs > REPORT_FRESH_MS);
    let boss: OrchestratorGroup | undefined;
    if (orchestrator.sameComputer) {
      boss = [...groups.values()].find((one) => one.orchestrator?.label === orchestrator.name);
    } else {
      const remote: RemoteOrchestrator = { name: orchestrator.name, computer: orchestrator.computer };
      const id: string = remoteId(remote);
      boss = groups.get(id) ?? { id, remote, conductors: [], children: [] };
      groups.set(id, boss);
    }
    (boss?.conductors ?? loose).push(group);
  }

  for (const instance of instances) {
    if (instance.orchestrator !== undefined) continue;
    // A copied token acts as an orchestrator instance: only the report knows its children. A detached
    // one has no parent and is never claimed.
    const name: string | undefined =
      conductorName(instance.parentId) ??
      (instance.parentId === undefined ? undefined : reported.find((one) => one.children.includes(instance.id))?.name);
    if (name !== undefined) {
      let group: ConductorGroup | undefined = conductors.get(name);
      if (group === undefined) loose.push((group = conductorGroup(name, false)));
      group.children.push(instance);
      continue;
    }
    const group: OrchestratorGroup | undefined = groups.get(instance.parentId ?? "");
    (group?.children ?? normal).push(instance);
  }
  return { groups: [...groups.values()], conductors: loose, normal };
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
