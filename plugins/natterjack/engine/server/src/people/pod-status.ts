/**
 * What a hosted dashboard started with, for the People page: the engine version it runs
 * and how updating the workspace went at start (the entrypoint's NATTERJACK_WORKSPACE_UPDATE).
 * A hosted pod's engine comes from the workspace it pulls at start, not from its image,
 * so a pull that failed (a refused GIT_TOKEN, local commits) leaves it on an old engine
 * with nothing on the cluster to show it.
 *
 * The pod writes the file once it's listening; the People page reads it with
 * `kubectl exec ... cat` (through the kubelet, so the NetworkPolicy that lets only the
 * router reach dashboards doesn't block it). It lives in /tmp so it only ever describes
 * the current start.
 */

import fs from "node:fs";

export const POD_STATUS_FILE = "/tmp/natterjack-status.json";

export interface PodStatus {
  /** The engine version it runs (its package.json). */
  version: string;
  /** "updated", "failed[: reason]", or null when there was nothing to update from. */
  workspaceUpdate: string | null;
  startedAt: string;
}

export function writePodStatus(version: string, env: NodeJS.ProcessEnv = process.env, file = POD_STATUS_FILE): void {
  const status: PodStatus = { version, workspaceUpdate: String(env.NATTERJACK_WORKSPACE_UPDATE || "").trim() || null, startedAt: new Date().toISOString() };
  try { fs.writeFileSync(file, JSON.stringify(status) + "\n"); }
  catch (e: any) { console.error(`Couldn't write ${file} for the People page: ${e?.message || e}`); }
}

/** The file's contents as a PodStatus, or null when it isn't one. */
export function parsePodStatus(text: string): PodStatus | null {
  try {
    const j = JSON.parse(text);
    if (!j || typeof j.version !== "string" || !/^\d+\.\d+\.\d+/.test(j.version)) return null;
    return { version: j.version, workspaceUpdate: typeof j.workspaceUpdate === "string" ? j.workspaceUpdate : null, startedAt: typeof j.startedAt === "string" ? j.startedAt : "" };
  } catch { return null; }
}
