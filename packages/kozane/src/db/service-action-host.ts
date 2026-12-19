/** Native hosts can supply durable capture without adding filesystem imports to services. */
import type { ActionGroupResult, CompositionPersistence } from "@kozane/core/actions";
import type { AssetManifest } from "@kozane/core";
import type { AssetManifestRecord } from "./api/asset-manifest-state.js";
import type { DB, Tx } from "./database.js";

export type ServiceActionHost = (request: {
  readonly id: string;
  /** Commit required staging only after enrolled workspace identity has been checked. */
  readonly prepare?: () => Promise<void>;
  readonly beforeLocal?: (tx: Tx) => Promise<void>;
  readonly completeLocal?: (tx: Tx, group: ActionGroupResult) => Promise<void>;
  readonly publishImages?: (
    tx: Tx,
    publication: { readonly id: string; readonly manifest: AssetManifest },
  ) => Promise<readonly AssetManifestRecord[]>;
  readonly execute: (persistence: Required<CompositionPersistence>) => Promise<ActionGroupResult>;
  readonly withoutCapture: () => Promise<ActionGroupResult>;
}) => Promise<ActionGroupResult>;

const hosts = new WeakMap<DB, ServiceActionHost>();
export interface ServiceFileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly birthtimeNs: bigint;
}
export interface ServiceWorkspaceFile {
  readonly path: string;
  readonly root: string;
  readonly managed: string;
  readonly fileIdentity: ServiceFileIdentity;
  readonly rootIdentity: ServiceFileIdentity;
  readonly managedIdentity: ServiceFileIdentity;
}
const files = new WeakMap<DB, ServiceWorkspaceFile>();
const databases = new WeakMap<
  DB,
  { readonly path: string; readonly identity: ServiceFileIdentity }
>();
export function rememberServiceDatabaseFile(
  db: DB,
  file: { readonly path: string; readonly identity: ServiceFileIdentity },
) {
  if (databases.has(db)) throw Error("Service database file already bound");
  databases.set(db, Object.freeze(file));
}
export function serviceDatabaseFile(db: DB) {
  return databases.get(db);
}
export function rememberServiceWorkspaceFile(db: DB, file: ServiceWorkspaceFile): void {
  if (files.has(db)) throw Error("Service workspace file already bound");
  files.set(db, file);
}
export function serviceWorkspaceFile(db: DB): ServiceWorkspaceFile | undefined {
  return files.get(db);
}
export function bindServiceActionHost(db: DB, host: ServiceActionHost): void {
  if (hosts.has(db)) throw Error("Service action host already bound");
  hosts.set(db, host);
}
export function serviceActionHost(db: DB): ServiceActionHost | undefined {
  return hosts.get(db);
}
