// Compile time only: `npm run build` fails when a type that server and web both declare stops
// matching. Never imported, so nothing of it reaches the bundle.
import type * as server from "../../server/src/types";
import type * as web from "./types";

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;
type Flat<T> = { [K in keyof T]: T[K] };

export type TypesDrift = [
  Expect<Equals<web.AgentProvider, server.AgentProvider>>,
  Expect<Equals<web.ReportedState, server.ReportedState>>,
  Expect<Equals<web.ReportedChild, server.ReportedChild>>,
  Expect<Equals<web.ConversationIdentity["provider"], server.AgentProvider>>,
  Expect<Equals<web.OrchestratorConfig, server.OrchestratorConfig>>,
  Expect<Equals<web.PrEventsSetting, server.PrEventsSetting>>,
  Expect<Equals<web.BranchAction, server.BranchAction>>,
  Expect<Equals<web.LocationInfo, server.LocationInfo>>,
  Expect<Equals<web.LocationBranches, server.LocationBranches>>,
  Expect<Equals<web.StaleBranchesResponse, server.StaleBranchesResponse>>,
  Expect<Equals<web.UpdateInstancePayload, server.UpdateInstancePayload>>,
  // The server adds `configured` and `availability` to the config it answers with.
  Expect<Equals<Flat<Omit<web.DashboardConfig, "configured" | "availability">>, server.DashboardConfig>>,
  // The web always sends a whole orchestrator config, the server also takes a partial one.
  Expect<
    Equals<
      Flat<web.CreateInstancePayload>,
      Flat<Omit<server.CreateInstancePayload, "orchestrator"> & { orchestrator?: { config: server.OrchestratorConfig } }>
    >
  >,
  // publicInstance strips the two hashes; the web view also leaves configDir out.
  Expect<
    Equals<Flat<web.Instance>, Flat<Omit<server.InstanceRecord, "tokenHash" | "configDir">>>
  >,
];
