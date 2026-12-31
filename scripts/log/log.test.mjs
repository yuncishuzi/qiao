// Unit tests for dsh-qiao-log: which dsh logger messages become `[qiao-log] …` lines on stderr.
//
//   node --test scripts/log/log.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-log");
const { TAG, forwardLogs, lineFor, messageText } = await import(`${PLUGIN}/lib/forward.js`);

const warn = (name, ...args) => ({ type: "warn", name, args });

test("Qiao's plugins, qiao-im and dsh's skill-load failures go out; the rest stays in memory", () => {
  const cases = [
    [warn("qiao-kb", "qiao-kb: distill failed: 502"), "[qiao-log] qiao-kb warn: qiao-kb: distill failed: 502"],
    [{ type: "error", name: "qiao-remote", args: ["[qiao-remote] slow read 1200ms"] }, "[qiao-log] qiao-remote error: [qiao-remote] slow read 1200ms"],
    // A nameless sub-plugin of qiao-bot: recognised by its text.
    [warn("root", "ds-bot: the other dsh has closed; this one now saves the Bot team"), "[qiao-log] root warn: ds-bot: the other dsh has closed; this one now saves the Bot team"],
    [warn("dsh-feishu", "ws closed: %s", new Error("ECONNRESET")), "[qiao-log] dsh-feishu warn: ws closed: ECONNRESET"],
    [warn("dsh-im:group-history", "access revoked"), "[qiao-log] dsh-im:group-history warn: access revoked"],
    [warn("dsh-im-host", "session sync failed"), "[qiao-log] dsh-im-host warn: session sync failed"],
    [warn("skill-office", 'skill-office: skill "office-docx" is unavailable: ENOENT'), '[qiao-log] skill-office warn: skill-office: skill "office-docx" is unavailable: ENOENT'],
    [warn("skill", 'skill provider "%s" skipped: %s', "dsh-office", new Error("boom")), '[qiao-log] skill warn: skill provider "dsh-office" skipped: boom'],
    [warn("skill-filesystem", 'skill root "/u/.dsh/skills" skipped: EACCES'), '[qiao-log] skill-filesystem warn: skill root "/u/.dsh/skills" skipped: EACCES'],
    // Not ours, or not worth keeping.
    [{ type: "info", name: "qiao-kb", args: ["qiao-kb: feedback attached"] }, null],
    [{ type: "debug", name: "qiao-kb", args: ["x"] }, null],
    [warn("skill", 'skill "office" from bundled ignored because a higher-priority skill already exists'), null],
    [warn("skill-filesystem", "skill file /u/x/SKILL.md ignored: missing YAML frontmatter"), null],
    [warn("dsh-imx", "not IM"), null],
    [warn("llm", "retrying"), null],
  ];
  for (const [message, want] of cases) assert.equal(lineFor(message), want, JSON.stringify(message.args));
  assert.ok(TAG === "[qiao-log]");
});

test("messageText: one line, placeholders filled, errors by message", () => {
  assert.equal(messageText(["a %s b %d", "x", 3, "rest"]), "a x b 3 rest");
  assert.equal(messageText(["first\nsecond"]), "first");
  assert.equal(messageText([{ a: 1 }]), '{"a":1}');
  assert.equal(messageText([new Error("boom")]), "boom");
});

test("forwardLogs replays the buffer, then follows the exporter until disposed", () => {
  const exporters = [];
  const logger = {
    buffer: [warn("qiao-kb", "qiao-kb: early"), { type: "info", name: "x", args: ["skill-office: info only"] }],
    exporter(exporter) {
      exporters.push(exporter);
      return () => exporters.splice(exporters.indexOf(exporter), 1);
    },
  };
  const lines = [];
  const dispose = forwardLogs(logger, (line) => lines.push(line));
  assert.equal(exporters.length, 1);
  assert.equal(exporters[0].levels.default, 1, "warn and error only");
  exporters[0].export(warn("qiao-skills", "qiao-skills: late"));
  exporters[0].export(warn("other", "nothing"));
  assert.deepEqual(lines, ["[qiao-log] qiao-kb warn: qiao-kb: early", "[qiao-log] qiao-skills warn: qiao-skills: late"]);
  dispose();
  assert.equal(exporters.length, 0);
  assert.doesNotThrow(() => forwardLogs(undefined)());
});

test("lineFor takes info lines only at level 2 and up (QIAO_LOG_LEVEL, the lab)", () => {
  const info = { type: "info", name: "qiao-bot", args: ["ds-bot: outward %s: %s", "push", "asked"] };
  assert.equal(lineFor(info), null, "not set: warn and error only");
  assert.equal(lineFor(info, 3), "[qiao-log] qiao-bot info: ds-bot: outward push: asked");
  assert.equal(lineFor({ type: "debug", name: "qiao-bot", args: ["x"] }, 3), null);
});
