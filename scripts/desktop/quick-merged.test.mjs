// dsh-qiao-desktop: quick / direct / fast 的用例再走一遍合并调用那条路（lib/quick.js askSentence：一句话的几个判断并成一次决策调用）。
// 每个用例给的分开问的 gate（kindGate、judge、dropGate、addOnGate）拼成注入的 sentenceGate（quick-merged-gate.mjs），
// 插话（steer）、上一件做完了（freed / doneFor）、让路（makeWayDone）、暂停着的（parked）、
// 本机的字先到时整句提前问（hearWhole ahead，direct / fast 的 + cloud 用例）都照样过。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/quick-merged.test.mjs
globalThis.QUICK_MERGED_RUN = true;
await import("./quick.test.mjs");
await import("./direct.test.mjs");
await import("./fast.test.mjs");
