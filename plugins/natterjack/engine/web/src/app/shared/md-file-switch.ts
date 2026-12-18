import type { RunMdFile } from '../../../../shared/api';

/** Every file that matched the name the run used: the one that opened first, then the server's `others` (newest first). */
export const sameName = (f: RunMdFile): string[] => [f.path, ...(f.others ?? [])];

/** The files the viewer can switch to: every one with the name except the one shown. */
export const otherFiles = (group: string[], shown: string): string[] => group.filter((p) => p !== shown);

export const othersLabel = (n: number): string => `${n} other file${n === 1 ? ' shares' : 's share'} this name`;
