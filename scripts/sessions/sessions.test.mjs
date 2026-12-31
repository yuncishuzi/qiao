// Unit tests for the dsh-qiao-sessions plugin's node half: which folders
// Delete session removes (the session and the subagent sessions it started),
// the layout check that keeps it inside session storage, and the route.
// Run with the runtime's Node: "$RT/node" --test scripts/sessions/sessions.test.mjs
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

const { sessionTree, sessionDir, deleteSession, createRoutes, HttpError } = await import(
  "../../internal/app/plugins/dsh-qiao-sessions/index.js"
);

const ROOT = "/home/u/.dsh/sessions";

/** A sessionPersistence stand-in with dsh's layout: <root>/<project>/<id>/<log>. */
function persistence(headers, root = ROOT) {
  return {
    root,
    locate: (header) => ({ kind: "jsonl", path: join(root, "proj-1", header.id, "v4.jsonl.zst") }),
    list: async () => headers.map((header) => ({ header })),
  };
}

test("sessionTree follows parentSession down from the root", () => {
  const headers = [
    { id: "a" },
    { id: "b", parentSession: "a" },
    { id: "c", parentSession: "b" },
    { id: "d", parentSession: "x" },
    { id: "e" },
  ];
  assert.deepEqual(sessionTree(headers, "a"), ["a", "b", "c"]);
  assert.deepEqual(sessionTree(headers, "e"), ["e"]);
  assert.deepEqual(sessionTree(headers, "missing"), ["missing"]);
});

test("sessionTree survives a parent cycle", () => {
  assert.deepEqual(sessionTree([{ id: "a", parentSession: "b" }, { id: "b", parentSession: "a" }], "a"), ["a", "b"]);
});

test("sessionDir is the log's folder, two levels under the storage root", () => {
  assert.equal(sessionDir(persistence([]), { id: "s1" }), join(ROOT, "proj-1", "s1"));
});

test("sessionDir refuses anything outside <root>/<project>/<session>", () => {
  const shallow = { root: ROOT, locate: () => ({ path: join(ROOT, "v4.jsonl") }) };
  const escaping = { root: ROOT, locate: () => ({ path: "/etc/passwd/x" }) };
  const deep = { root: ROOT, locate: () => ({ path: join(ROOT, "a", "b", "c", "log") }) };
  for (const store of [shallow, escaping, deep]) {
    assert.throws(() => sessionDir(store, { id: "s1" }), (error) => error instanceof HttpError && error.status === 501);
  }
  assert.throws(() => sessionDir({ root: ROOT }, { id: "s1" }), (error) => error.code === "unsupported");
});

test("deleteSession removes the archived session and its subagents", async () => {
  const removed = [];
  const headers = [{ id: "a" }, { id: "b", parentSession: "a" }, { id: "other" }];
  const result = await deleteSession(
    { registry: { archivedSessionIds: ["a"] }, persistence: persistence(headers), remove: async (dir) => removed.push(dir) },
    "a",
  );
  assert.deepEqual(result, { deleted: ["a", "b"] });
  assert.deepEqual(removed, [join(ROOT, "proj-1", "a"), join(ROOT, "proj-1", "b")]);
});

test("deleteSession refuses a session that is not archived", async () => {
  const removed = [];
  await assert.rejects(
    deleteSession({ registry: { archivedSessionIds: [] }, persistence: persistence([{ id: "a" }]), remove: async (dir) => removed.push(dir) }, "a"),
    (error) => error instanceof HttpError && error.status === 409,
  );
  assert.deepEqual(removed, []);
});

test("deleteSession of a session never written to storage deletes nothing", async () => {
  const result = await deleteSession(
    { registry: { archivedSessionIds: ["blank"] }, persistence: persistence([]), remove: async () => assert.fail("nothing to remove") },
    "blank",
  );
  assert.deepEqual(result, { deleted: [] });
});

/** Calls the handler with a minimal req/res and returns { status, body }. */
async function call(handler, method, path, { headers = {}, body } = {}) {
  let status = 200;
  let text = "";
  const req = {
    method,
    url: path,
    headers,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield JSON.stringify(body);
    },
  };
  const res = {
    set statusCode(value) {
      status = value;
    },
    writeHead(value) {
      status = value;
    },
    end(chunk = "") {
      text += chunk;
    },
  };
  await handler(req, res);
  return { status, body: text === "" ? null : JSON.parse(text) };
}

function routes(overrides = {}) {
  return createRoutes({
    reject: () => undefined,
    registry: { archivedSessionIds: ["a"] },
    persistence: persistence([{ id: "a" }]),
    remove: async () => {},
    ...overrides,
  });
}

test("POST delete needs the x-qiao-sessions header", async () => {
  const { status } = await call(routes(), "POST", "/qiao-sessions/v1/delete", { body: { sessionId: "a" } });
  assert.equal(status, 403);
});

test("POST delete deletes and reports the ids", async () => {
  const { status, body } = await call(routes(), "POST", "/qiao-sessions/v1/delete", {
    headers: { "x-qiao-sessions": "1" },
    body: { sessionId: "a" },
  });
  assert.equal(status, 200);
  assert.deepEqual(body, { deleted: ["a"] });
});

test("POST delete reports every deleted id, including one never written to storage", async () => {
  const seen = [];
  const handler = routes({
    registry: { archivedSessionIds: ["a", "blank"] },
    persistence: persistence([{ id: "a" }, { id: "b", parentSession: "a" }]),
    onDeleted: (ids) => seen.push(ids),
  });
  await call(handler, "POST", "/qiao-sessions/v1/delete", { headers: { "x-qiao-sessions": "1" }, body: { sessionId: "a" } });
  await call(handler, "POST", "/qiao-sessions/v1/delete", { headers: { "x-qiao-sessions": "1" }, body: { sessionId: "blank" } });
  await call(handler, "POST", "/qiao-sessions/v1/delete", { headers: { "x-qiao-sessions": "1" }, body: { sessionId: "unarchived" } });
  assert.deepEqual(seen, [["a", "a", "b"], ["blank"]]);
});

test("route errors keep their status and code", async () => {
  const unarchived = await call(routes(), "POST", "/qiao-sessions/v1/delete", {
    headers: { "x-qiao-sessions": "1" },
    body: { sessionId: "b" },
  });
  assert.equal(unarchived.status, 409);
  assert.equal(unarchived.body.error.code, "not_archived");
  const missing = await call(routes(), "POST", "/qiao-sessions/v1/delete", { headers: { "x-qiao-sessions": "1" }, body: {} });
  assert.equal(missing.status, 400);
  assert.equal((await call(routes(), "GET", "/qiao-sessions/v1/delete")).status, 404);
  assert.equal((await call(routes({ reject: () => 401 }), "POST", "/qiao-sessions/v1/delete")).status, 401);
});
