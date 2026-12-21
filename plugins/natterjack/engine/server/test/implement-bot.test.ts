// The bot a person files their Implement runs under: remembered in their settings, resolved to a
// default for the launch dialog, and only ever a tag on the implement preset.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Deck } from "../src/deck.ts";
import { effectiveImplementBot, implementBotToSave, launchBotPlan } from "../src/bots.ts";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-implement-bot-"));
after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });
const allowed = { models: () => true, efforts: ["low"] };

function freshDeck() {
  const dir = fs.mkdtempSync(path.join(TMP, "deck-"));
  return { deck: new Deck(dir, path.join(dir, "settings.json")), file: path.join(dir, "settings.json") };
}

// ------------------------------------------------------------ personal settings

test("implementBot is saved per person, kept as an explicit no-bot (\"\"), and cleared with null", () => {
  const { deck } = freshDeck();
  deck.savePersonal({ issues: { implementBot: "engineer" } }, allowed);
  assert.equal(deck.personal().issues.implementBot, "engineer");
  deck.savePersonal({ issues: { implementBot: "" } }, allowed);
  assert.equal(deck.personal().issues.implementBot, "", "no bot, chosen: not the same as nothing remembered");
  deck.savePersonal({ issues: { implementBot: null } }, allowed);
  assert.equal("implementBot" in deck.personal().issues, false);
});

test("a bad implementBot id is refused and nothing is written", () => {
  const { deck } = freshDeck();
  deck.savePersonal({ issues: { implementBot: "engineer" } }, allowed);
  for (const bad of ["Not An Id", "../x", 42, {}, "-lead"]) {
    assert.throws(() => deck.savePersonal({ issues: { implementBot: bad as any } }, allowed), /bot/i);
  }
  assert.equal(deck.personal().issues.implementBot, "engineer");
});

test("implementBot and the board filter don't touch each other or the other personal keys", () => {
  const { deck, file } = freshDeck();
  deck.savePersonal({ limits: { maxConcurrentRuns: 3 }, defaults: { effort: "low" }, issues: { query: "assignee = currentUser()" } }, allowed);
  deck.savePersonal({ issues: { implementBot: "engineer" } }, allowed);
  assert.deepEqual(deck.personal(), { limits: { maxConcurrentRuns: 3 }, defaults: { effort: "low" }, issues: { query: "assignee = currentUser()", implementBot: "engineer" } });
  deck.savePersonal({ issues: { query: "project = X" } }, allowed);
  assert.equal(deck.personal().issues.implementBot, "engineer", "saving the filter keeps the bot");
  deck.savePersonal({ issues: { query: null } }, allowed);
  assert.deepEqual(deck.personal().issues, { implementBot: "engineer" });
  // A hand-edited file with a bad id reads as nothing remembered.
  fs.writeFileSync(file, JSON.stringify({ issues: { implementBot: "Bad Id" } }));
  assert.deepEqual(deck.personal().issues, {});
});

test("a settings file that doesn't parse is never written over", () => {
  const { deck, file } = freshDeck();
  const broken = '{"limits":{"maxConcurrentRuns":3},}';
  fs.writeFileSync(file, broken);
  assert.throws(() => deck.savePersonal({ issues: { implementBot: "engineer" } }, allowed), /isn't valid JSON/);
  assert.throws(() => deck.savePersonal({ limits: { maxConcurrentRuns: 4 } }, allowed), /isn't valid JSON/);
  assert.equal(fs.readFileSync(file, "utf-8"), broken);
});

// ------------------------------------------------------------ the dialog's default

test("effectiveImplementBot: the remembered bot wins; an explicit no-bot wins over intake", () => {
  const usable = (id: string) => ["engineer", "intake"].includes(id);
  assert.equal(effectiveImplementBot("engineer", "intake", usable), "engineer");
  assert.equal(effectiveImplementBot("", "intake", usable), null);
});

test("effectiveImplementBot: a missing or broken remembered bot falls back to intake, else none", () => {
  const usable = (id: string) => id === "intake";
  assert.equal(effectiveImplementBot("gone", "intake", usable), "intake");
  assert.equal(effectiveImplementBot("gone", null, usable), null);
  assert.equal(effectiveImplementBot("gone", "also-gone", usable), null);
});

test("effectiveImplementBot: nothing remembered → the intake bot when usable, else none", () => {
  assert.equal(effectiveImplementBot(undefined, "intake", (id) => id === "intake"), "intake");
  assert.equal(effectiveImplementBot(undefined, "intake", () => false), null);
  assert.equal(effectiveImplementBot(undefined, null, () => true), null);
});

// ------------------------------------------------------------ the launch

test("launchBotPlan: the implement preset takes the bot as a tag, never as the full bot", () => {
  assert.deepEqual(launchBotPlan("implement", "implement", "engineer", "manual"), { bot: null, tag: "engineer", remember: true });
  assert.deepEqual(launchBotPlan("implement", "implement", "engineer", "routine:nightly"), { bot: null, tag: "engineer", remember: false });
  assert.deepEqual(launchBotPlan("build", "build", "engineer", "manual"), { bot: null, tag: "engineer", remember: true }, "the team's own implement preset id");
});

test("launchBotPlan: other presets and plain runs keep the full bot, and nothing is remembered", () => {
  assert.deepEqual(launchBotPlan("explain", "implement", "engineer", "manual"), { bot: "engineer", tag: null, remember: false });
  assert.deepEqual(launchBotPlan(undefined, "implement", "engineer", "manual"), { bot: "engineer", tag: null, remember: false });
  assert.deepEqual(launchBotPlan(undefined, "implement", undefined, "jira:engineer"), { bot: null, tag: null, remember: false });
});

test("launchBotPlan: only a person's launch from the dialog that made a choice is remembered, a no-bot one too", () => {
  assert.deepEqual(launchBotPlan("implement", "implement", "", "manual"), { bot: null, tag: null, remember: true });
  assert.deepEqual(launchBotPlan("implement", "implement", undefined, "manual"), { bot: null, tag: null, remember: false }, "no bot field: nothing chosen");
  assert.deepEqual(launchBotPlan("implement", "implement", null, "manual"), { bot: null, tag: null, remember: false });
  for (const trigger of ["routine:nightly", "jira:engineer", "factory", "factory-auto", "issues", "meetings"]) {
    assert.equal(launchBotPlan("implement", "implement", undefined, trigger).remember, false, trigger);
  }
});

// ------------------------------------------------------------ what a launch saves

test("implementBotToSave: a pick other than the dialog's default is saved, no bot (\"\") too", () => {
  assert.equal(implementBotToSave("engineer", undefined, null), "engineer");
  assert.equal(implementBotToSave("", "engineer", "engineer"), "");
  assert.equal(implementBotToSave("", undefined, "intake"), "");
  assert.equal(implementBotToSave("other", "engineer", "engineer"), "other");
});

test("implementBotToSave: launching on the default saves nothing, so intake.bot changes still reach you", () => {
  assert.equal(implementBotToSave("", undefined, null), undefined);
  assert.equal(implementBotToSave("intake", undefined, "intake"), undefined);
  assert.equal(implementBotToSave("engineer", "engineer", "engineer"), undefined);
  assert.equal(implementBotToSave("", "", null), undefined);
});

test("implementBotToSave: on the default, a remembered bot the dialog skipped (gone or broken) is cleared", () => {
  assert.equal(implementBotToSave("intake", "broken", "intake"), null);
  assert.equal(implementBotToSave("", "gone", null), null);
});
