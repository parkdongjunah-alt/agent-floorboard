// node --test web/ui/test/configs.test.mjs — проверка team.json, channels.json и strings.ru.json
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const load = (p) => JSON.parse(readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8"));
const team = load("../../data/team.example.json");
const channels = load("../../data/channels.json");
const strings = load("../strings.ru.json");

test("team.json: 7 агентов, валидные id сессий, color и shortName у каждого", () => {
  assert.equal(team.showGuests, false);
  const idsSeen = new Set();
  for (const a of team.agents) {
    assert.ok(!idsSeen.has(a.id), a.id); idsSeen.add(a.id);
    assert.match(a.hostSessionId, /^local_[A-Za-z0-9-]{1,64}$/, a.id);
    assert.ok(typeof a.desk === "string" && a.desk, a.id);
    assert.match(a.color, /^#[0-9A-Fa-f]{6}$/, a.id);
    assert.ok(typeof a.shortName === "string" && a.shortName && Array.from(a.shortName).length <= 12, a.shortName);
    assert.ok(Array.isArray(a.aliases) && a.aliases.length, a.id);
  }
  assert.deepEqual([...idsSeen].sort(), ["analyst", "manager", "qa", "scrum", "writer1", "writer2", "writer3"]);
  const qa = team.agents.find((a) => a.id === "qa");
  assert.equal(qa.frozen, true);
  assert.equal(qa.activeDesk, "qa-temp");
  assert.equal(new Set(team.agents.map((a) => a.hostSessionId)).size, team.agents.length);
});

test("channels.json: у каждого правила источник; каналы и агенты есть в team.json", () => {
  assert.ok(channels._schema);
  const kinds = Object.keys(channels._schema["rule kinds"]);
  const agentIds = new Set(team.agents.map((a) => a.id));
  const teamChannels = new Set(team.agents.map((a) => a.channel));
  for (const c of channels.channels) {
    assert.ok(teamChannels.has(c.id), c.id);
    assert.ok(["active", "frozen"].includes(c.status));
    for (const f of c.formats) assert.ok(agentIds.has(f.agent), f.id);
    for (const r of c.rules) {
      assert.ok(kinds.includes(r.kind), r.id);
      assert.ok(["error", "warn"].includes(r.severity), r.id);
      assert.match(r.source, /пользователь|менеджер/, r.id);
    }
  }
  const lc = channels.channels.find((c) => c.id === "channel-alpha");
  assert.equal(lc.rules.find((r) => r.kind === "per_day").exactly, 1);
  assert.equal(channels.channels.find((c) => c.id === "channel-gamma").status, "frozen");
});

test("strings.ru.json: ключи латиницей, строки ≤ 40, все состояния из STATE.md есть", () => {
  for (const [group, sec] of Object.entries(strings)) {
    if (group === "_schema") continue;
    assert.match(group, /^[a-z_]+$/);
    for (const [k, v] of Object.entries(sec)) {
      assert.match(k, /^[a-z0-9_]+$/, `${group}.${k}`);
      assert.ok(typeof v === "string" && v.length > 0 && Array.from(v).length <= 40, `${group}.${k}: ${v}`);
    }
  }
  for (const s of ["working", "waiting_user", "idle", "stuck", "offline", "side_job"]) assert.ok(strings.state[s], s);
  for (const k of ["tts", "render", "video", "studio", "subagents", "browser", "web_search", "messaging", "command", "reading", "typing", "thinking", "other"]) {
    assert.ok(strings.activity[k], k);
  }
});

test("нигде нет абсолютных путей", () => {
  for (const obj of [team, channels, strings]) assert.ok(!JSON.stringify(obj).includes("/Users/"));
});
