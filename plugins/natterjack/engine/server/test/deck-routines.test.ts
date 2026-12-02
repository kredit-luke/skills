import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Deck } from "../src/deck.ts";

test("Deck.saveTeamRoutine replaces one routine in deck.json and leaves the rest alone", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dash-deck-"));
  const file = path.join(root, ".claude", "dashboard", "deck.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = {
    limits: { maxConcurrentRuns: 3 },
    presets: [{ id: "brief", prompt: "Brief." }],
    routines: [{ id: "a", preset: "brief", every: "30m", enabled: true }, { id: "b", preset: "brief", at: "09:00", enabled: true }],
  };
  fs.writeFileSync(file, JSON.stringify(before, null, 2) + "\n");
  try {
    const deck = new Deck(root, path.join(root, ".claude", "ledger", "settings.json"));
    deck.saveTeamRoutine("a", { id: "a", enabled: true, preset: "brief", every: "2h", days: "weekdays" });
    const after = JSON.parse(fs.readFileSync(file, "utf-8"));
    assert.deepEqual(after, { ...before, routines: [{ id: "a", enabled: true, preset: "brief", every: "2h", days: "weekdays" }, before.routines[1]] });
    assert.equal(deck.teamConfig().routines[0].every, "2h");
    assert.throws(() => deck.saveTeamRoutine("ghost", { id: "ghost" }), /no routine ghost/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
