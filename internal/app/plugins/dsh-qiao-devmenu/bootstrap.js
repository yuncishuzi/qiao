/*
 * 调试菜单的登记处（dsh-qiao-devmenu 的 node 半边经 webserver/index-inject 当作 <head> 里的一段脚本写进页面，
 * 比任何插件的前端都早）：全局 `__qiaoDebug`。只在开发版里有——发布版里这个插件那一行是 disabled，页面里没有这段脚本，
 * 各插件里的 `globalThis.__qiaoDebug?.register(...)` 什么都不做。
 *
 * - register(scope, actions, options)：登记一组调试动作，回撤下的函数。
 *   scope：哪一页（"agent"、"bot.chat"、"bot.tasks"、"settings.<分区>"、"panel.<面板>"……），当前页是它或它下面的（前缀加「.」）时
 *   排在「本页」；"jump" 进「跳到…」；"global.<类>"（global.account、global.network、global.look）进「全局」那一类。
 *   actions：[{ label, run, desc?, danger? } | { label, items: [...] } | "-"]，或者打开菜单时才调的 () => 这样的数组（拿那一刻的数据）。
 *   options：{ label（这一组的名字）, active()（自己判断是不是当前页，盖过 scope 的判断）, order }。
 * - page(detect)：登记一个「当前在哪页」的判断，detect() 回 { key, title } 或 null（Bot 页由 dsh-qiao-bot 判断）。
 * - provide(name, value) / use(name)：插件之间递东西（比如 Bot 插件给出切 Agent | Bot 模式的开关）。
 * - remember(key, undo)：调试动作改了东西，记下怎么放回去（同一个 key 只记第一次的）；restore(key) 放回 key 和 key.* 的，
 *   restoreAll() 全放回去。
 * - patch(key, target, prop, value)：按属性换掉一个值，记下原来的属性描述（还原时原样放回，原来没有就删掉）。
 * - overlay(key, source, transform)：给一个 { getSnapshot, subscribe, set } 的小 store 罩一层（读到的是 transform(真的)），
 *   还原时去掉这一层；真的那份不动（只是换个一样内容的新对象，好让订阅的组件重画）。
 * - bindPage(key, scope)：这个 key 的假状态只属于 scope 那一页（及其下面的页）：离开那一页时 devmenu 自动放回去。
 * - note(event)：记一条调试记录（devmenu 的记录器起来以后接上）。
 */
(function () {
  "use strict";
  if (globalThis.__qiaoDebug) return;
  var entries = new Set();
  var detectors = new Set();
  var provided = new Map();
  var restores = new Map();
  var listeners = new Set();
  var layered = new WeakMap();
  var pageBound = new Map();
  var changed = function () {
    listeners.forEach(function (listener) {
      try {
        listener();
      } catch (error) {
        console.warn("[qiao-debug] listener", error);
      }
    });
  };
  /** 换一个一样内容的新对象：小 store 的 set 认新对象才通知订阅者。 */
  var poke = function (source) {
    if (!source || typeof source.set !== "function") return;
    source.set(function (value) {
      if (Array.isArray(value)) return value.slice();
      if (value !== null && typeof value === "object") return Object.assign({}, value);
      return value;
    });
  };
  var api = {
    version: 1,
    register: function (scope, actions, options) {
      var entry = { scope: String(scope), actions: actions, label: options && options.label, active: options && options.active, order: (options && options.order) || 0 };
      entries.add(entry);
      changed();
      return function () {
        if (entries.delete(entry)) changed();
      };
    },
    entries: function () {
      return Array.from(entries);
    },
    page: function (detect) {
      detectors.add(detect);
      return function () {
        detectors.delete(detect);
      };
    },
    detectors: function () {
      return Array.from(detectors);
    },
    provide: function (name, value) {
      provided.set(name, value);
      return function () {
        if (provided.get(name) === value) provided.delete(name);
      };
    },
    use: function (name) {
      return provided.get(name);
    },
    remember: function (key, undo) {
      if (!restores.has(key)) restores.set(key, undo);
      changed();
    },
    has: function (key) {
      return restores.has(key);
    },
    keys: function () {
      return Array.from(restores.keys());
    },
    /** 放回 key 和它下面的（key 加「.」开头的，一个动作顺带改的几样），后记的先放。 */
    restore: function (key) {
      var keys = Array.from(restores.keys()).filter(function (item) {
        return item === key || item.indexOf(key + ".") === 0;
      });
      if (keys.length === 0) return false;
      keys.reverse().forEach(function (item) {
        var undo = restores.get(item);
        restores.delete(item);
        pageBound.delete(item);
        try {
          undo();
        } catch (error) {
          console.warn("[qiao-debug] restore " + item, error);
        }
      });
      changed();
      return true;
    },
    /** 后改的先放回去（同一个东西先后被两个动作改过时，最后回到最早的样子）。 */
    restoreAll: function () {
      var keys = Array.from(restores.keys()).reverse();
      keys.forEach(function (key) {
        if (restores.has(key)) api.restore(key);
      });
      return keys.length;
    },
    patch: function (key, target, prop, value) {
      if (!target) return false;
      if (!restores.has(key)) {
        var own = Object.getOwnPropertyDescriptor(target, prop);
        restores.set(key, function () {
          if (own) Object.defineProperty(target, prop, own);
          else delete target[prop];
        });
      }
      Object.defineProperty(target, prop, { value: value, configurable: true, writable: true, enumerable: true });
      changed();
      return true;
    },
    overlay: function (key, source, transform) {
      if (!source || typeof source.getSnapshot !== "function") return false;
      // 同一个 key 再罩一次：先揭掉上一层
      api.restore(key);
      // 一个 store 上可以罩好几层（各自的 key，各自还原）：getSnapshot 只换一次，按罩上的先后一层层变
      var held = layered.get(source);
      if (!held) {
        var real = source.getSnapshot;
        held = { own: Object.getOwnPropertyDescriptor(source, "getSnapshot"), layers: new Map(), seenIn: undefined, seenOut: undefined, primed: false, version: 0, seenVersion: -1 };
        layered.set(source, held);
        source.getSnapshot = function () {
          var value = real.call(source);
          if (!held.primed || value !== held.seenIn || held.version !== held.seenVersion) {
            held.primed = true;
            held.seenIn = value;
            held.seenVersion = held.version;
            var out = value;
            held.layers.forEach(function (layer) {
              out = layer(out);
            });
            held.seenOut = out;
          }
          return held.seenOut;
        };
      }
      held.layers.set(key, transform);
      held.version += 1;
      restores.set(key, function () {
        held.layers.delete(key);
        held.version += 1;
        if (held.layers.size === 0) {
          layered.delete(source);
          if (held.own) Object.defineProperty(source, "getSnapshot", held.own);
          else delete source.getSnapshot;
        }
        poke(source);
      });
      poke(source);
      changed();
      return true;
    },
    bindPage: function (key, scope) {
      pageBound.set(key, String(scope));
    },
    /** [[key, scope]]：还没放回去的、属于某一页的假状态。 */
    bound: function () {
      return Array.from(pageBound.entries()).filter(function (pair) {
        return restores.has(pair[0]);
      });
    },
    subscribe: function (listener) {
      listeners.add(listener);
      return function () {
        listeners.delete(listener);
      };
    },
    note: function () {},
  };
  Object.defineProperty(globalThis, "__qiaoDebug", { value: api, configurable: true, writable: false });
})();
