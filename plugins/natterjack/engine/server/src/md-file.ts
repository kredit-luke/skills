import fs from "node:fs";
import path from "node:path";

const MD_EXT = /\.(md|markdown)$/i;
const ONLY_MD = "Only markdown files (.md) open here.";
const OUTSIDE = "That file is outside this workspace and ~/.claude/plans.";
/** Entries the outputs walk looks at, and the matches it stops after, so a huge folder can't stall a request. */
const MAX_WALK = 5000;
const MAX_WALK_MATCHES = 20;
/** Touched files with the name that are looked at on disk. */
const MAX_KNOWN = 50;
const fold = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s);

/** A folder a relative or bare name is also looked for in; `deep`: a bare name is found in its subfolders too. `label` is what the not-found message calls it. */
export interface MdSearchDir { path: string; label: string; deep?: boolean }

type Found = { path: string; st: fs.Stats };
/** `quiet`: a candidate that isn't there or isn't allowed by its name alone; only a file that exists and is refused gives its reason. */
type Refusal = { status: number; message: string; quiet?: boolean };

/**
 * UNC (\\host\share, //host/share), \\?\ and \\.\ paths, and drive-relative ones (C:notes.md): never
 * handed to fs. On Windows, touching a UNC path sends the user's NTLM hash to that host.
 */
const unsafeForm = (p: string) => /^[\\/]{2}/.test(p) || /^[a-z]:(?![\\/])/i.test(p);

const under = (root: string | null, x: string) => { if (!root) return false; const r = path.relative(root, x); return r !== "" && !r.startsWith("..") && !path.isAbsolute(r); };

/**
 * A markdown file a run named (a plan, a HANDOFF.md, a PRD), for the run page's viewer:
 * { path, text, others }. `raw` may start with ~ (the home folder) or be absolute; that file is read.
 * Otherwise it's a name or a relative path, looked for in `bases` (the worktree the run worked in, the
 * folder it started in) and `searchDirs` (the run's outputs folder, ~/.claude/plans), among `known` (files
 * the run read or edited) by their last path segments, and, for a bare name, in the subfolders of a deep
 * search dir. A file in a base is read first (the first base that has it, as before); otherwise the
 * newest match by modified time. The rest are `others` (absolute paths).
 *
 * Only .md and .markdown files are read, by the name asked for and by the file it resolves to, and only
 * from ~/.claude/plans or one of `roots` (this workspace and its worktrees, the run's outputs folder).
 * Every candidate is checked against the roots by its name before any fs call, then again once symlinks
 * are resolved, so a link can't lead out or to a non-markdown file. A relative name may not hold `..`.
 * At most `maxBytes` are read. Not found: the message says where it looked, by label, and that the run's
 * outputs folder is gone when `outputsCleaned`.
 */
export function readRunMarkdown(raw: string, opts: {
  home: string; bases: string[]; roots: string[];
  known?: string[]; searchDirs?: MdSearchDir[]; outputsCleaned?: boolean; maxBytes?: number;
}): { path: string; text: string; others: string[] } {
  const bad = (status: number, message: string) => Object.assign(new Error(message), { status });
  const given = String(raw || "").trim();
  if (!given || given.length > 1000 || given.includes("\0")) throw bad(400, "Bad path");
  if (!MD_EXT.test(given)) throw bad(400, ONLY_MD);
  const real = (p: string) => { try { return fs.realpathSync.native(p); } catch { return null; } };
  const rootsGiven = [path.join(opts.home, ".claude", "plans"), ...opts.roots].map((r) => path.resolve(r));
  const roots = rootsGiven.map(real).filter((r): r is string => !!r);
  // The name check passes a path under a root as given or as resolved (a root reached through a link).
  const allowedByName = (p: string) => {
    if (unsafeForm(p) || !path.isAbsolute(p)) return null;
    const full = path.resolve(p);
    return [...rootsGiven, ...roots].some((r) => under(r, full)) ? full : null;
  };
  const check = (p: string): Found | Refusal => {
    const full = allowedByName(p);
    if (!full) return { status: 403, message: OUTSIDE, quiet: true };
    if (!MD_EXT.test(full)) return { status: 400, message: ONLY_MD, quiet: true };
    const r = real(full);
    if (!r) return { status: 404, message: `The file isn't there: ${given}`, quiet: true };
    if (!MD_EXT.test(r)) return { status: 400, message: ONLY_MD };
    if (unsafeForm(r) || !roots.some((root) => under(root, r))) return { status: 403, message: OUTSIDE };
    let st: fs.Stats;
    try { st = fs.statSync(r); } catch { return { status: 404, message: `The file isn't there: ${given}`, quiet: true }; }
    if (!st.isFile()) return { status: 404, message: `Not a file: ${given}` };
    return { path: r, st };
  };
  const read = (f: Found, others: string[]) => {
    const max = opts.maxBytes ?? 300_000;
    const buf = Buffer.alloc(Math.min(f.st.size, max));
    const fd = fs.openSync(f.path, "r");
    let n = 0;
    try { while (n < buf.length) { const got = fs.readSync(fd, buf, n, buf.length - n, n); if (!got) break; n += got; } } finally { fs.closeSync(fd); }
    const text = buf.subarray(0, n).toString("utf-8");
    return { path: f.path, text: f.st.size > max ? text + "\n\n…(cut here)" : text, others };
  };

  const expanded = given.replace(/^~(?=$|[\\/])/, opts.home);
  // \\host\share isn't absolute off Windows: refuse it here, the same on every platform.
  if (/^[\\/]{2}/.test(expanded)) throw bad(403, OUTSIDE);
  if (path.isAbsolute(expanded)) {
    const f = check(expanded);
    if ("status" in f) throw bad(f.status, f.message);
    return read(f, []);
  }

  // A relative name: the same segment rule as a run's output files, except that a leading ./ is
  // dropped and a dot folder (.claude/…) is allowed, as it was before.
  const rel = expanded.replace(/^(\.[\\/])+/, "");
  const parts = rel.split(/[\\/]/);
  if (parts.includes("..")) throw bad(403, OUTSIDE);
  if (/^[a-z]:/i.test(rel) || parts.some((s) => !s || s === ".")) throw bad(400, "Bad path");
  const dirs = opts.searchDirs || [];
  const candidates = [...opts.bases, ...dirs.map((d) => d.path)].map((d) => path.join(d, ...parts));
  let known = 0;
  for (const k of opts.known || []) {
    if (known >= MAX_KNOWN) break;
    const full = allowedByName(k);
    if (!full) continue;
    const segs = full.split(/[\\/]/);
    if (segs.length <= parts.length || parts.some((s, i) => fold(s) !== fold(segs[segs.length - parts.length + i]))) continue;
    candidates.push(full);
    known++;
  }
  if (parts.length === 1) for (const d of dirs) if (d.deep) candidates.push(...findByName(d.path, parts[0]));

  const found = new Map<string, Found>();
  const baseRank = new Map<string, number>();
  let refused: Refusal | null = null;
  for (const [i, c] of candidates.entries()) {
    const f = check(c);
    if ("status" in f) { if (!f.quiet && !refused) refused = f; continue; }
    const key = fold(f.path);
    if (!found.has(key)) found.set(key, f);
    if (i < opts.bases.length && !baseRank.has(key)) baseRank.set(key, i);
  }
  // A file the run's worktree or start folder has opens, as before (worktree first); otherwise the newest.
  // The others stay newest first.
  const rank = (f: Found) => baseRank.get(fold(f.path)) ?? opts.bases.length;
  const all = [...found.values()].sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  const open = all.reduce<Found | null>((best, f) => (!best || rank(f) < rank(best) ? f : best), null);
  if (open) return read(open, all.filter((f) => f !== open).map((f) => f.path));
  if (refused) throw bad(refused.status, refused.message);
  const places = [
    ...(opts.bases.length > 1 ? ["the run's worktree and the folder it started in"] : opts.bases.length ? ["the folder the run started in"] : []),
    ...dirs.map((d) => d.label),
    ...(opts.known?.length ? [`${opts.known.length} file${opts.known.length === 1 ? "" : "s"} this run touched`] : []),
  ];
  const looked = places.length > 1 ? `${places.slice(0, -1).join(", ")} and ${places[places.length - 1]}` : places[0];
  throw bad(404, `The file isn't there: ${given}.${looked ? ` Looked in ${looked}.` : ""}${opts.outputsCleaned ? " This run's outputs folder has been cleaned up since it finished." : ""}`);
}

/** Files named `name` under `root` (any case on Windows): no dot entries, no links or junctions, at most MAX_WALK entries looked at. */
function findByName(root: string, name: string): string[] {
  const out: string[] = [];
  const want = fold(name);
  let seen = 0;
  // One entry at a time (opendir, not readdir), so a folder with a million files stops at the cap.
  const walk = (dir: string, depth: number) => {
    let d: fs.Dir;
    try { d = fs.opendirSync(dir); } catch { return; }
    try {
      for (let e = d.readSync(); e; e = d.readSync()) {
        if (++seen > MAX_WALK || out.length >= MAX_WALK_MATCHES) return;
        if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (depth < 8) walk(full, depth + 1); }
        else if (e.isFile() && fold(e.name) === want) out.push(full);
      }
    } catch { /* a folder that went away mid-walk */ } finally { d.closeSync(); }
  };
  walk(root, 0);
  return out;
}
