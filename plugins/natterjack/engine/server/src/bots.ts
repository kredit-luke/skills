/**
 * Bots: named agents anyone can create (shared/api.ts Bot). A bot is a folder:
 *   bot.json         name, description, color, icon, agent, model, effort, workspace, permissions
 *   instructions.md  what it does: added to the system prompt of every turn it runs
 * Yours are in .claude/ledger/bots/<id>/; the team's in .claude/dashboard/bots/<id>/, added
 * and changed through a PR (read-only here). A bot's memory (memory.md) is always yours, in
 * .claude/ledger/bots/<id>/, team bot or not: each run reads it first and updates it last,
 * which is what carries a bot from one run to the next. A bot isn't a process: its runs
 * start from its channel, Run now, or its schedules (routines with `bot` set).
 * Folders are re-read on every call, so a pulled team bot shows without a restart.
 */

import fs from "node:fs";
import path from "node:path";
import type { Bot, BotInput, BotView, RunMeta } from "../../shared/api.ts";
import { writeAtomic } from "./atomic-write.ts";
import { BOT_EXTRA_EFFORTS, EFFORTS, MODEL_RE, PERMISSION_MODES, ROUTED_MODEL_RE } from "./routines.ts";

export const BOT_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NAME_MAX = 40;
const DESCRIPTION_MAX = 200;
const INSTRUCTIONS_MAX = 20000;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const JQL_MAX = 2000;
/** How often a bot's Jira trigger runs its search (minutes). */
export const JIRA_EVERY_DEFAULT = 5;
export const JIRA_EVERY_MIN = 2;
export const JIRA_EVERY_MAX = 1440;
const ICON_RE = /^[a-z][a-z0-9-]{0,30}$/;
const AGENTS = ["claude", "copilot", "codex"];
/** Efforts Copilot and Codex take besides Claude's (main.ts AGENT_EFFORTS). */
const OTHER_AGENT_EFFORTS = [...EFFORTS, ...BOT_EXTRA_EFFORTS];
/** A new bot's color when none is given. */
export const DEFAULT_BOT_COLOR = "#6366f1";
/** An uploaded or generated icon: icon.<ext> in the bot's folder, up to this size. */
export const ICON_MAX_BYTES = 256 * 1024;
const ICON_TYPES: Record<string, string> = { svg: "image/svg+xml", png: "image/png", webp: "image/webp" };

// ------------------------------------------------------------------ icons

/** The drawing elements an icon may have (lowercase, no namespace prefix): anything else goes, with what's inside it. */
const SVG_TAGS = new Set(["svg", "g", "path", "circle", "ellipse", "line", "polyline", "polygon", "rect", "defs", "use", "symbol", "title", "desc", "lineargradient", "radialgradient", "stop", "clippath", "mask", "text", "tspan"]);
/** Elements whose text is kept (everything else's text is dropped). */
const SVG_TEXT_TAGS = new Set(["title", "desc", "text", "tspan"]);
/** Presentation and geometry attributes an icon may have (lowercase); anything else (on*, style, prefixed names) goes. */
const SVG_ATTRS = new Set([
  "viewbox", "width", "height", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "d", "points", "transform", "id",
  "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit",
  "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "opacity", "clip-rule", "clip-path", "mask", "offset", "stop-color",
  "stop-opacity", "gradientunits", "gradienttransform", "preserveaspectratio", "version", "font-size", "font-family", "font-weight",
  "text-anchor", "dominant-baseline", "href", "xlink:href", "xmlns", "xmlns:xlink",
]);
const XMLNS: Record<string, string> = { xmlns: "http://www.w3.org/2000/svg", "xmlns:xlink": "http://www.w3.org/1999/xlink" };
const SVG_TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?)*)\s*(\/?)>|([^<]+)|</g;
const SVG_ATTR = /([^\s=>\/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>"']+))?/g;
/** SVG is case-sensitive: the camelCase names the lists hold in lowercase. */
const SVG_CASE: Record<string, string> = {
  lineargradient: "linearGradient", radialgradient: "radialGradient", clippath: "clipPath",
  viewbox: "viewBox", preserveaspectratio: "preserveAspectRatio", gradientunits: "gradientUnits", gradienttransform: "gradientTransform",
};
const svgCase = (name: string) => SVG_CASE[name] || name;

/** An attribute's value if it may stay: links and url() only to the icon's own elements (#id), the two namespaces as they are. */
function svgAttrValue(name: string, raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const v = raw.replace(/^["']|["']$/g, "").replace(/&quot;/g, '"');
  if (name in XMLNS) return v === XMLNS[name] ? v : null;
  if (name === "href" || name === "xlink:href") return /^#[\w.-]+$/.test(v) ? v : null;
  // url(#id) only (fill, clip-path, mask…); no other url(), no script, no entities that could hide one.
  if (/url\s*\(/i.test(v) && !/^url\(\s*#[\w.-]+\s*\)$/.test(v.trim())) return null;
  if (/javascript:|[<>&]|expression\s*\(/i.test(v)) return null;
  return v;
}

/**
 * An SVG cut down to a list of drawing elements and attributes: anything not on it goes, so
 * scripts, styles, foreign content, event handlers, outside links and url()s, and anything
 * namespace-prefixed (`s:style`, `q:href`) can't survive. The page shows icons in an <img>
 * (where nothing runs) and serves them with a CSP that loads nothing; this keeps the file inert
 * too. Throws when it isn't an SVG.
 */
export function sanitizeSvg(text: string): string {
  const src = String(text || "").replace(/^﻿/, "");
  let out = "";
  const stack: { tag: string; keep: boolean }[] = [];
  let sawRoot = false;
  SVG_TOKEN.lastIndex = 0;
  for (let m = SVG_TOKEN.exec(src); m; m = SVG_TOKEN.exec(src)) {
    const [, closing, rawTag, rawAttrs, selfClosing, textPart] = m;
    const inKept = stack.every((s) => s.keep);
    if (textPart !== undefined) {
      const parent = stack[stack.length - 1];
      if (inKept && parent && SVG_TEXT_TAGS.has(parent.tag)) out += textPart.replace(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/gi, "&amp;");
      continue;
    }
    if (!rawTag) continue; // comments, CDATA, doctype, processing instructions, a stray "<"
    const tag = rawTag.toLowerCase();
    if (closing) {
      // Close up to the matching open element (an unbalanced close is ignored).
      const i = stack.map((s) => s.tag).lastIndexOf(tag);
      if (i < 0) continue;
      while (stack.length > i) {
        const s = stack.pop()!;
        if (s.keep && stack.every((x) => x.keep)) out += `</${svgCase(s.tag)}>`;
      }
      if (!stack.length && sawRoot) break;
      continue;
    }
    if (!sawRoot && tag !== "svg") continue; // anything before the root
    const keep = inKept && SVG_TAGS.has(tag);
    if (tag === "svg" && !sawRoot) sawRoot = true;
    if (keep) {
      const attrs: string[] = [];
      SVG_ATTR.lastIndex = 0;
      for (let a = SVG_ATTR.exec(rawAttrs || ""); a; a = SVG_ATTR.exec(rawAttrs || "")) {
        const name = a[1].toLowerCase();
        if (!SVG_ATTRS.has(name)) continue;
        const value = svgAttrValue(name, a[2]);
        if (value !== null) attrs.push(`${svgCase(name)}="${value.replace(/"/g, "&quot;")}"`);
      }
      out += `<${svgCase(tag)}${attrs.length ? " " + attrs.join(" ") : ""}${selfClosing ? "/" : ""}>`;
    }
    if (!selfClosing) stack.push({ tag, keep });
    else if (!stack.length) break;
  }
  if (!sawRoot || !out.startsWith("<svg")) throw new Error("That isn't an SVG.");
  // An unclosed root (a cut-off file): close what's open.
  while (stack.length) { const s = stack.pop()!; if (s.keep && stack.every((x) => x.keep)) out += `</${svgCase(s.tag)}>`; }
  return out;
}

/** The kind of image `data` is (by its bytes, not its name), or null when it isn't one an icon can be. */
export function iconKind(data: Buffer): "svg" | "png" | "webp" | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (data.length >= 12 && data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (/<svg[\s>]/i.test(data.subarray(0, 4096).toString("utf-8"))) return "svg";
  return null;
}

/** What Generate asks Claude (askClaude, no tools) for: a simple white line icon the page shows on the bot's color. */
export function iconPrompt(bot: { name: string; description?: string; instructions?: string }): string {
  const job = [bot.description, (bot.instructions || "").slice(0, 600)].filter(Boolean).join("\n");
  return [
    `Draw an icon for a bot named "${bot.name}".`,
    job ? `What it does:\n${job}` : "",
    `Answer with one SVG and nothing else: <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">, then 1 to 6 simple <path>, <circle>, <rect>, <line> or <polyline> elements. White strokes only, no fills except "none", no text, no gradients, no <style> or scripts. Keep it simple and recognisable at 24 px: one clear symbol for what the bot does, centred with about 2 px of margin.`,
  ].filter(Boolean).join("\n\n");
}

/** The SVG in Claude's answer (it may come in a code fence), sanitised. Throws when there's none. */
export function svgFromAnswer(answer: string): string {
  const m = String(answer || "").match(/<svg[\s>][\s\S]*<\/svg>/i);
  if (!m) throw new Error("Claude didn't answer with an SVG. Try again.");
  return sanitizeSvg(m[0]);
}

/** A name as a bot id: "Jira Watcher" → "jira-watcher". */
export function botId(name: string): string {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "bot";
}

/**
 * A bot as it's stored, checked and tidied: unknown keys dropped, empty ones left out.
 * Throws an Error that says what's wrong.
 */
export function checkBot(input: any): Bot {
  if (!input || typeof input !== "object") throw new Error("A bot must be an object.");
  const str = (v: unknown) => (v == null ? "" : String(v).trim());
  const id = str(input.id);
  if (!BOT_ID_RE.test(id)) throw new Error("A bot's id is lowercase letters, digits and dashes.");
  const name = str(input.name);
  if (!name) throw new Error("Give the bot a name.");
  if (name.length > NAME_MAX) throw new Error(`The name is longer than ${NAME_MAX} characters.`);
  const color = str(input.color) || DEFAULT_BOT_COLOR;
  if (!COLOR_RE.test(color)) throw new Error(`"${color}" isn't a color (use #rrggbb).`);
  const instructions = input.instructions == null ? "" : String(input.instructions).replace(/\r\n/g, "\n").trim();
  if (!instructions) throw new Error("Say what the bot does: its instructions are empty.");
  if (instructions.length > INSTRUCTIONS_MAX) throw new Error(`The instructions are longer than ${INSTRUCTIONS_MAX} characters.`);
  const out: Bot = { id, name, color: color.toLowerCase(), instructions };

  const description = str(input.description);
  if (description.length > DESCRIPTION_MAX) throw new Error(`The description is longer than ${DESCRIPTION_MAX} characters.`);
  if (description) out.description = description;
  const icon = str(input.icon);
  if (icon) {
    if (!ICON_RE.test(icon)) throw new Error(`Unknown icon ${icon}.`);
    out.icon = icon;
  }
  const agent = str(input.agent);
  if (agent) {
    if (!AGENTS.includes(agent)) throw new Error(`Unknown agent ${agent} (claude, copilot or codex).`);
    out.agent = agent as Bot["agent"];
  }
  const model = str(input.model);
  if (model) {
    if (!MODEL_RE.test(model) && !ROUTED_MODEL_RE.test(model)) throw new Error(`Invalid model ${model}.`);
    if (ROUTED_MODEL_RE.test(model) && out.agent && out.agent !== "claude") throw new Error("Local and team models run on Claude Code: pick claude as the agent.");
    out.model = model;
  }
  const effort = str(input.effort);
  if (effort) {
    if (!(out.agent && out.agent !== "claude" ? OTHER_AGENT_EFFORTS : EFFORTS).includes(effort)) throw new Error(`Unknown effort ${effort}.`);
    out.effort = effort as Bot["effort"];
  }
  const workspace = str(input.workspace);
  if (workspace) {
    if (!/^[\w.-]{1,80}$/.test(workspace)) throw new Error(`Unknown workspace ${workspace}.`);
    out.workspace = workspace;
  }
  const mode = str(input.permissionMode);
  if (mode) {
    if (!PERMISSION_MODES.includes(mode)) throw new Error(`Unsupported permission mode ${mode}.`);
    out.permissionMode = mode as Bot["permissionMode"];
  }
  if (input.planMode === true) out.planMode = true;
  if (input.jira != null && input.jira !== "") {
    const jql = str(input.jira?.jql);
    if (jql) {
      if (jql.length > JQL_MAX) throw new Error(`The Jira search is longer than ${JQL_MAX} characters.`);
      const every = input.jira.everyMinutes == null || input.jira.everyMinutes === "" ? JIRA_EVERY_DEFAULT : Number(input.jira.everyMinutes);
      if (!Number.isInteger(every) || every < JIRA_EVERY_MIN || every > JIRA_EVERY_MAX) throw new Error(`Check Jira every ${JIRA_EVERY_MIN} to ${JIRA_EVERY_MAX} minutes.`);
      out.jira = { jql, everyMinutes: every };
    }
  }
  return out;
}

/** A bot in effect: where it's from, and why it can't run (if so). */
export interface ResolvedBot { bot: Bot; source: "team" | "personal"; problem: string | null }

export class Bots {
  /** .claude/dashboard/bots: the team's (read-only here). */
  teamDir: string;
  /** .claude/ledger/bots: yours, and every bot's memory. */
  personalDir: string;

  constructor(opts: { teamDir: string; personalDir: string }) {
    this.teamDir = opts.teamDir;
    this.personalDir = opts.personalDir;
  }

  /** Every bot folder (one with a bot.json) in `dir`, by id. */
  private _read(dir: string, source: "team" | "personal"): ResolvedBot[] {
    let names: string[] = [];
    try { names = fs.readdirSync(dir).filter((n) => BOT_ID_RE.test(n)).sort(); } catch { return []; }
    const out: ResolvedBot[] = [];
    for (const id of names) {
      const file = path.join(dir, id, "bot.json");
      if (!fs.existsSync(file)) continue; // a team bot's memory folder in the ledger, or a stray folder
      let raw: any = {};
      let problem: string | null = null;
      try { raw = JSON.parse(fs.readFileSync(file, "utf-8").replace(/^﻿/, "")); } catch (e) { problem = `bot.json isn't valid JSON: ${(e as Error).message}`; }
      let instructions = "";
      try { instructions = fs.readFileSync(path.join(dir, id, "instructions.md"), "utf-8"); } catch { /* checked below */ }
      let bot: Bot;
      try {
        if (problem) throw new Error(problem);
        bot = checkBot({ ...raw, id, instructions });
      } catch (e) {
        problem = (e as Error).message;
        bot = { id, name: String(raw?.name || id).slice(0, NAME_MAX), color: COLOR_RE.test(String(raw?.color)) ? String(raw.color) : DEFAULT_BOT_COLOR, instructions };
      }
      out.push({ bot, source, problem });
    }
    return out;
  }

  /** Team bots first; one of yours with a team bot's id is left out (the team's wins). */
  list(): ResolvedBot[] {
    const team = this._read(this.teamDir, "team");
    const ids = new Set(team.map((b) => b.bot.id));
    return [...team, ...this._read(this.personalDir, "personal").filter((b) => !ids.has(b.bot.id))];
  }

  get(id: string): ResolvedBot | null {
    if (!BOT_ID_RE.test(String(id || ""))) return null;
    return this.list().find((b) => b.bot.id === id) || null;
  }

  isTeam(id: string): boolean {
    return BOT_ID_RE.test(String(id || "")) && fs.existsSync(path.join(this.teamDir, id, "bot.json"));
  }

  /** The bot's memory file (always in the ledger, which may not have it yet). */
  memoryFile(id: string): string {
    return path.join(this.personalDir, id, "memory.md");
  }

  memoryBytes(id: string): number {
    try { return fs.statSync(this.memoryFile(id)).size; } catch { return 0; }
  }

  /** The Bots page's list (and the Runs page's channels). */
  view(): BotView[] {
    return this.list().map(({ bot, source, problem }) => {
      const icon = this.iconFile(bot.id);
      // ?v= changes with the file, so a new icon shows without a reload.
      const iconUrl = icon ? `/api/bots/${bot.id}/icon?v=${Math.round(icon.mtimeMs)}` : null;
      return { ...bot, source, problem, memoryBytes: this.memoryBytes(bot.id), iconUrl };
    });
  }

  /** The folder a bot's files are in (the team's, or yours), or null when there's no such bot. */
  private _dir(id: string): string | null {
    if (!BOT_ID_RE.test(String(id || ""))) return null;
    if (this.isTeam(id)) return path.join(this.teamDir, id);
    const mine = path.join(this.personalDir, id);
    return fs.existsSync(path.join(mine, "bot.json")) ? mine : null;
  }

  /** The bot's uploaded or generated icon (icon.svg, icon.png or icon.webp in its folder), or null. */
  iconFile(id: string): { file: string; type: string; mtimeMs: number } | null {
    const dir = this._dir(id);
    if (!dir) return null;
    for (const [ext, type] of Object.entries(ICON_TYPES)) {
      const file = path.join(dir, `icon.${ext}`);
      try { return { file, type, mtimeMs: fs.statSync(file).mtimeMs }; } catch { /* next kind */ }
    }
    return null;
  }

  /** Give one of your bots an image as its icon (replacing any other): PNG, WebP or SVG (sanitised). */
  setIcon(id: string, data: Buffer) {
    if (this.isTeam(id)) throw new Error("A team bot's icon is changed through a pull request (.claude/dashboard/bots).");
    const dir = this._dir(id);
    if (!dir) throw new Error(`No bot ${id}.`);
    if (!data.length) throw new Error("The file is empty.");
    if (data.length > ICON_MAX_BYTES) throw new Error(`An icon can be up to ${ICON_MAX_BYTES / 1024} KB.`);
    const kind = iconKind(data);
    if (!kind) throw new Error("An icon is a PNG, WebP or SVG image.");
    const bytes = kind === "svg" ? Buffer.from(sanitizeSvg(data.toString("utf-8")), "utf-8") : data;
    this.removeIcon(id);
    writeAtomic(path.join(dir, `icon.${kind}`), bytes);
  }

  /** Back to its built-in icon. */
  removeIcon(id: string) {
    if (this.isTeam(id)) throw new Error("A team bot's icon is changed through a pull request (.claude/dashboard/bots).");
    const dir = this._dir(id);
    if (!dir) throw new Error(`No bot ${id}.`);
    for (const ext of Object.keys(ICON_TYPES)) fs.rmSync(path.join(dir, `icon.${ext}`), { force: true });
  }

  /** Create (no id) or replace one of yours. Returns it as saved. */
  save(input: BotInput): Bot {
    let id = String(input.id || "").trim();
    if (id) {
      if (this.isTeam(id)) throw new Error("Team bots are changed through a pull request (.claude/dashboard/bots).");
      if (!fs.existsSync(path.join(this.personalDir, id, "bot.json"))) throw new Error(`No bot ${id} of yours to change.`);
    } else {
      const base = botId(input.name);
      id = base;
      for (let n = 2; this.isTeam(id) || fs.existsSync(path.join(this.personalDir, id, "bot.json")); n++) id = `${base.slice(0, 36)}-${n}`;
    }
    const bot = checkBot({ ...input, id });
    const dir = path.join(this.personalDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const { id: _id, instructions, ...settings } = bot;
    writeAtomic(path.join(dir, "instructions.md"), instructions + "\n");
    writeAtomic(path.join(dir, "bot.json"), JSON.stringify(settings, null, 2) + "\n");
    return bot;
  }

  /** Delete one of yours, memory and all. */
  remove(id: string) {
    if (this.isTeam(id)) throw new Error("Team bots are removed through a pull request (.claude/dashboard/bots).");
    const dir = path.join(this.personalDir, id);
    if (!BOT_ID_RE.test(String(id || "")) || !fs.existsSync(path.join(dir, "bot.json"))) throw new Error(`No bot ${id}.`);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  /** Forget what the bot remembers (its next run starts from its instructions alone). */
  clearMemory(id: string) {
    if (!this.get(id)) throw new Error(`No bot ${id}.`);
    fs.rmSync(this.memoryFile(id), { force: true });
  }
}

/**
 * Whether the routine a run's latest turn proposed is created straight away (the run page offers
 * Undo): a bot's run, from a turn a person started, proposed in that turn, and valid. A turn a
 * routine, a watch or the dashboard started only proposes it (Create on the run page), so a bot
 * can't keep adding schedules of its own unseen.
 */
export function autoCreatesRoutine(meta: Pick<RunMeta, "botId" | "botTagOnly" | "routineProposal" | "turnAutomatic" | "autonomous" | "turnStartedAt">): boolean {
  const p = meta.routineProposal;
  // A run only tagged with a bot (factory intake) isn't the bot's: its routine is only proposed.
  if (!meta.botId || meta.botTagOnly || !p || p.error || p.routineId || meta.turnAutomatic || meta.autonomous) return false;
  return !meta.turnStartedAt || Date.parse(p.proposedAt) >= Date.parse(meta.turnStartedAt);
}

/**
 * factory.json intake.bot as a run's tag: the id when this dashboard has that bot (`has`), else
 * no tag and the warning to log. A tag only sets RunMeta.botId and botTagOnly, nothing else.
 */
export function botTag(id: string | null | undefined, has: (id: string) => boolean): { botId: string | undefined; warning: string | null } {
  if (!id) return { botId: undefined, warning: null };
  if (has(id)) return { botId: id, warning: null };
  return { botId: undefined, warning: `Factory intake: no bot ${id} on this dashboard; the run isn't tagged.` };
}

/**
 * How a launch uses its `botId`. The implement preset (deck.json issues.implementPreset) only ever
 * takes it as a tag, so the bot's instructions, memory, model, effort, access and workspace never
 * apply to it; any other launch runs as the bot. `remember`: a person's launch of implement from
 * the dialog (trigger "manual") that made a choice: a bot id, or "" for no bot. A launch without a
 * `botId` (the dialog showed no bot field) chose nothing, so nothing is saved.
 */
export function launchBotPlan(presetId: string | null | undefined, implementPreset: string, botId: string | null | undefined, trigger: string): { bot: string | null; tag: string | null; remember: boolean } {
  const id = botId ? String(botId) : null;
  if (presetId && presetId === implementPreset) return { bot: null, tag: id, remember: trigger === "manual" && typeof botId === "string" };
  return { bot: id, tag: null, remember: false };
}

/**
 * The bot the launch dialog starts an Implement run on: the one you remembered when this dashboard
 * has it and it can run (`usable`), none when you chose none (""), and otherwise (nothing remembered,
 * or it's gone or broken) the Factory's intake bot when usable, else none.
 */
export function effectiveImplementBot(remembered: string | undefined, intakeBot: string | null | undefined, usable: (id: string) => boolean): string | null {
  if (remembered === "") return null;
  if (remembered && usable(remembered)) return remembered;
  return intakeBot && usable(intakeBot) ? intakeBot : null;
}

/**
 * What an Implement launch from the dialog saves as your issues.implementBot: undefined to leave it,
 * null to clear it, or the pick ("" = no bot). `offered` is what the dialog started on
 * (effectiveImplementBot). A launch on that default isn't a choice, so a later change to the intake
 * bot still reaches you; it does clear a remembered bot the dialog skipped (gone or broken), so that
 * one can't come back later over the bot you launched on.
 */
export function implementBotToSave(pick: string, stored: string | undefined, offered: string | null): string | null | undefined {
  if ((pick || null) !== offered) return pick;
  return stored === undefined || (stored || null) === offered ? undefined : null;
}

/**
 * What a bot run's system prompt gets on every turn (RunMeta.extraPrompt): who it is, its
 * instructions, and its memory file. The run reads and updates that file itself, so a later
 * turn always sees the latest. `memoryFile` is in a folder the run may write (--add-dir).
 */
export function botPrompt(bot: Bot, memoryFile: string): string {
  const memory = memoryFile.replace(/\\/g, "/");
  return [
    `You are running as the dashboard bot "${bot.name}"${bot.description ? ` (${bot.description})` : ""}. Its instructions follow; within the dashboard's rules above, they decide how you work.`,
    `<bot-instructions>\n${bot.instructions}\n</bot-instructions>`,
    `Your memory as this bot is the file ${memory}. Read it at the start of each turn if it exists (the first run has none). Before you end a turn, update it with what a later run of yours needs: what you've already handled (ticket keys, PR numbers, dates), decisions, and open items. Keep it under about 150 lines: rewrite and prune it rather than only appending. Never put secrets or credentials in it.`,
    `When the person asks you to do something on a schedule, end your turn with a <<ROUTINE>> block as the dashboard's rules describe: it becomes one of your schedules, and each time it fires a new run of yours starts with these instructions and your memory. Write its prompt as the task for that run. You can have several schedules; propose one per turn.`,
  ].join("\n\n");
}

/** The built-in icons a bot can pick (web/src/app/shared/icon.component.ts BOT_ICONS). */
export const BUILT_IN_BOT_ICONS = ["bot", "issues", "reviews", "bug", "code", "chart", "mail", "chat", "calendar", "meetings", "shield", "rocket", "star", "check", "flag", "heart", "eye", "search", "bolt", "docs", "people", "infrastructure", "package", "sun"];

/**
 * The system prompt of a "Build with Claude" run (LaunchRequest.botBuilder): Claude works out the
 * bot with the person and ends with a <<BOT>> block. Nothing is created until they click Create
 * bot on the run page, where the block shows as a card.
 */
export function builderPrompt(opts: { workspaces: string[] }): string {
  return [
    `You are helping the person set up a dashboard bot: a named agent with its own instructions, LLM and memory, which they can message and give schedules to. Each message or schedule starts a new run of it; a memory file carries it from run to run.`,
    `Work it out with them, one question block at a time (the dashboard's rules above say how to ask). Settle: what the bot is for and what "done" looks like for one run; which repos, tools or connectors it needs (check the ones it would use are there and signed in, read-only); how much it may do without asking (read-only by default; changes only if they want it to make them); and a short name. If they already said enough, don't ask again: propose. Schedules come later: once the bot exists they message it ("every weekday at 9, …") and it sets them up itself.`,
    `Then end your turn with exactly one block, the bot as JSON:`,
    `<<BOT>>\n{"name":"Jira watch","description":"Items waiting on my answer","color":"#0ea5e9","icon":"issues","agent":"claude","model":"sonnet","effort":"low","planMode":true,"instructions":"…"}\n<</BOT>>`,
    [
      `Fields:`,
      `- name (required, up to 40 characters) and description (one line, optional).`,
      `- color: #rrggbb.`,
      `- icon: one of ${BUILT_IN_BOT_ICONS.join(", ")}. (They can upload or generate one later.)`,
      `- agent: claude (default), copilot or codex; model and effort only if the job needs something other than the defaults. A cheap model and low effort suit routine checks.`,
      `- planMode: true for a bot that only reads and reports; leave it out (and set "permissionMode":"acceptEdits" only if they asked) for one that changes things.`,
      opts.workspaces.length > 1 ? `- workspace: one of ${opts.workspaces.join(", ")}, only if it should always work in that one.` : null,
      `- jira: {"jql":"…","everyMinutes":5}, only for a bot that should wake when Jira issues change (e.g. ones waiting on the person). The dashboard runs the JQL every few minutes and starts a run listing the issues that are new in the results or changed; the instructions then say what to do with them. everyMinutes ${JIRA_EVERY_MIN} to ${JIRA_EVERY_MAX}.`,
      `- instructions (required): what the bot does on each run, written to the bot as "you". Say where to look, what to check, what to report and in what shape, what it must never do, and what to keep in its memory file between runs (what it has already handled). Plain Markdown, as long as the job needs and no longer.`,
    ].filter(Boolean).join("\n"),
    `The block is a proposal: the run page shows it as a card at the top of the page, above the transcript, and nothing is saved until they click Create bot there. If you mention it, say it's at the top (never "below"). If they want changes, they reply and you end that turn with a new block. Don't write any bot files yourself.`,
  ].join("\n\n");
}

/**
 * The prompt of a Share to team run: open a pull request that adds one of your bots to the team's
 * folder. The run does it with git and gh like any change, so the workspace's own conventions
 * (branch names, signed commits, PR template) apply.
 */
export function sharePrompt(bot: Bot, opts: { fromDir: string; teamDir: string }): string {
  const from = opts.fromDir.replace(/\\/g, "/");
  const to = opts.teamDir.replace(/\\/g, "/");
  return [
    `Share the dashboard bot "${bot.name}" (${bot.id}) with the team by opening a pull request that adds it to the team's bots.`,
    `1. Follow this repository's own conventions for branches, commits and pull requests (CLAUDE.md, CONTRIBUTING, a PR template). Start a new branch from the up-to-date default branch; don't commit to it directly.`,
    `2. Copy bot.json, instructions.md and the icon file (icon.svg, icon.png or icon.webp, if there is one) from ${from}/ to ${to}/${bot.id}/. Never copy memory.md or anything else from that folder: memory is personal. Don't change the files' content.`,
    `3. Commit only that folder, push the branch, and open the pull request. Its description says what the bot does (from its description and instructions), which LLM it runs on, and that once it merges everyone gets it on the Bots page.`,
    `4. Don't merge it. Reply with the pull request's link. Once it merges, the team's copy replaces this personal one (same id); the person's memory for it stays.`,
  ].join("\n");
}
