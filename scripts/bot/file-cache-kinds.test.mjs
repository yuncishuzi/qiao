// 手机「存储空间」页（2026-12-05）：Bot 页面插件的本地缓存（IndexedDB qiao-files）按类算大小、按类清：
// 知识库原件（kb:）、图片（聊天里的图、小巧画的图、发的照片，或存的时候记了 kind）、文件（别的）。
//
//   node --test scripts/bot/file-cache-kinds.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => (name === "react" ? { createElement: () => null, useRef: () => ({ current: null }), useSyncExternalStore: (_, read) => read() } : {});
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}

/** 够 createFileCache 用的假 IndexedDB：两张表（files 按外给的键、meta 按 key 字段），事务里的请求按序做完再 complete。 */
function fakeIndexedDb() {
  const stores = new Map();
  const later = (fn) => setTimeout(fn, 0);
  const db = {
    createObjectStore(name, options = {}) {
      stores.set(name, { keyPath: options.keyPath ?? null, rows: new Map() });
      return { createIndex: () => {} };
    },
    transaction(names) {
      let pending = 0;
      const tx = {};
      const done = () => {
        if (pending === 0) later(() => tx.oncomplete?.());
      };
      const request = (fn) => {
        const req = {};
        pending += 1;
        later(() => {
          req.result = fn();
          req.onsuccess?.();
          pending -= 1;
          done();
        });
        return req;
      };
      tx.objectStore = (name) => {
        const store = stores.get(name);
        return {
          put: (value, key) => request(() => void store.rows.set(store.keyPath ? value[store.keyPath] : key, value)),
          get: (key) => request(() => store.rows.get(key)),
          getAll: () => request(() => [...store.rows.values()]),
          delete: (key) => request(() => void store.rows.delete(key)),
          clear: () => request(() => void store.rows.clear()),
        };
      };
      later(done);
      void names;
      return tx;
    },
  };
  return {
    stores,
    open() {
      const req = { result: db };
      later(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

const { cacheKindOf, createFileCache } = loadClient().__test;

test("哪一类：kb: 是知识库；聊天里的图、小巧画的图、发的照片是图片；电脑交来的按地址里的文件名分；记了 kind 的按它；别的算文件", () => {
  assert.equal(cacheKindOf("kb:lib1/doc9", { kind: "image" }), "kb");
  assert.equal(cacheKindOf("attachment:s1:sha256:aa"), "image");
  assert.equal(cacheKindOf("img:g1"), "image");
  assert.equal(cacheKindOf("sent-f1"), "image");
  assert.equal(cacheKindOf("file:api/remote/file?device=d&route=presented&sessionId=s&path=%2Fw%2F%E5%9B%BE.PNG"), "image");
  assert.equal(cacheKindOf("file:api/remote/file?device=d&route=presented&sessionId=s&path=%2Fw%2F%E8%A1%A8.xlsx"), "file");
  assert.equal(cacheKindOf("file:api/remote/file?route=export"), "file");
  assert.equal(cacheKindOf("file:x?path=a.bin", { kind: "image" }), "image");
  assert.equal(cacheKindOf("something-old"), "file");
});

test("按类算大小、只清一类（内容和记录一起删）；存的时候按内容类型记 kind", async () => {
  const idb = fakeIndexedDb();
  globalThis.indexedDB = idb;
  try {
    const cache = createFileCache();
    await cache.put("kb:l/d", new Blob(["知识库原件"], { type: "application/pdf" }));
    await cache.put("attachment:s1:sha256:aa", new Blob(["1234"], { type: "image/png" }));
    await cache.put("file:x?path=%2Fw%2Fa.bin", new Blob(["12345678"], { type: "image/jpeg" }));
    await cache.put("file:x?path=%2Fw%2Fb.xlsx", new Blob(["123"], { type: "application/vnd.ms-excel" }));
    assert.equal(idb.stores.get("meta").rows.get("file:x?path=%2Fw%2Fa.bin").kind, "image", "按内容类型记的 kind");
    assert.deepEqual(await cache.usageByKind(), { image: 12, file: 3, kb: 15 });
    await cache.clearKind("image");
    assert.deepEqual(await cache.usageByKind(), { image: 0, file: 3, kb: 15 });
    assert.equal(await cache.get("attachment:s1:sha256:aa"), null);
    assert.equal(idb.stores.get("files").rows.has("file:x?path=%2Fw%2Fa.bin"), false);
    assert.ok(await cache.get("kb:l/d"));
    await cache.clearKind("kb");
    assert.deepEqual(await cache.usageByKind(), { image: 0, file: 3, kb: 0 });
  } finally {
    delete globalThis.indexedDB;
  }
});
