// 拖卡片（指针事件，不用库）：鼠标按下移动几像素就开始拖；手指要长按一下才开始（不然是在滚动看板）。
// 拖的时候原卡片换成一个占位框，松手后回调 onDrop(卡片 id, 目标列 id, 放在哪张卡片前面 | null)。
// 约定的结构：每列是 .col[data-id]，里面的卡片列表是 .cards，卡片是 .card[data-id]。
function enableCardDrag(board, { onDrop }) {
  const HOLD_MS = 250; // 手指长按多久开始拖
  const SLOP = 6; // 移动多少像素算「拖」（鼠标）/ 算「在滚动」（手指）
  let s = null; // 正在进行的一次按下：{ card, pointerId, touch, x0, y0, x, y, timer, dragging, ghost, holder, dx, dy }
  let suppressClick = false;

  board.addEventListener("pointerdown", (event) => {
    if (s || (event.pointerType === "mouse" && event.button !== 0)) return;
    const card = event.target.closest(".card");
    if (!card || event.target.closest("button, input, textarea, select, a")) return;
    const touch = event.pointerType !== "mouse";
    s = { card, pointerId: event.pointerId, touch, x0: event.clientX, y0: event.clientY, x: event.clientX, y: event.clientY, dragging: false };
    if (touch) s.timer = setTimeout(() => s && start(), HOLD_MS);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  });

  // 拖着的时候不让手指滚动页面（要非被动的 touchmove 才能拦）
  board.addEventListener("touchmove", (event) => { if (s?.dragging) event.preventDefault(); }, { passive: false });
  // 拖完松手会多来一个 click，别让它打开卡片
  board.addEventListener("click", (event) => {
    if (!suppressClick) return;
    suppressClick = false;
    event.stopPropagation();
    event.preventDefault();
  }, true);
  window.addEventListener("keydown", (event) => { if (event.key === "Escape" && s?.dragging) finish(false); });

  function onMove(event) {
    if (!s || event.pointerId !== s.pointerId) return;
    s.x = event.clientX;
    s.y = event.clientY;
    const far = Math.hypot(s.x - s.x0, s.y - s.y0) > SLOP;
    if (!s.dragging) {
      if (!far) return;
      if (s.touch) return void reset(); // 长按之前就动了：是在滚动
      start();
    }
    event.preventDefault();
    place();
  }

  function onUp(event) {
    if (!s || event.pointerId !== s.pointerId) return;
    if (s.dragging) finish(true);
    else reset();
  }

  function onCancel(event) {
    if (!s || event.pointerId !== s.pointerId) return;
    if (s.dragging) finish(false);
    else reset();
  }

  function start() {
    clearTimeout(s.timer);
    const rect = s.card.getBoundingClientRect();
    s.dragging = true;
    s.dx = s.x - rect.left;
    s.dy = s.y - rect.top;
    // 跟着指针走的「影子」
    s.ghost = s.card.cloneNode(true);
    s.ghost.classList.add("ghost");
    s.ghost.removeAttribute("data-selected");
    s.ghost.style.width = `${rect.width}px`;
    document.body.append(s.ghost);
    // 原位置换成占位框
    s.holder = document.createElement("div");
    s.holder.className = "holder";
    s.holder.style.height = `${rect.height}px`;
    s.card.before(s.holder);
    s.card.classList.add("dragging");
    document.body.classList.add("is-dragging");
    navigator.vibrate?.(10);
    place();
    s.raf = requestAnimationFrame(autoScroll);
  }

  // 把影子挪到指针下，占位框挪到指针下面那一列的对应位置
  function place() {
    s.ghost.style.transform = `translate(${s.x - s.dx}px, ${s.y - s.dy}px) rotate(1.5deg)`;
    const under = document.elementFromPoint(s.x, s.y);
    const list = under?.closest(".col")?.querySelector(".cards");
    if (!list) return;
    const cards = [...list.querySelectorAll(".card:not(.dragging)")];
    const next = cards.find((c) => {
      const r = c.getBoundingClientRect();
      return s.y < r.top + r.height / 2;
    });
    if (next) { if (s.holder.nextElementSibling !== next) next.before(s.holder); }
    else if (list.lastElementChild !== s.holder) list.append(s.holder);
  }

  // 靠近看板左右边、列表上下边时自动滚
  function autoScroll() {
    if (!s?.dragging) return;
    const edge = 40;
    const b = board.getBoundingClientRect();
    if (s.x < b.left + edge) board.scrollLeft -= 12;
    else if (s.x > b.right - edge) board.scrollLeft += 12;
    const list = s.holder.closest(".cards");
    if (list) {
      const r = list.getBoundingClientRect();
      if (s.y < r.top + edge) list.scrollTop -= 10;
      else if (s.y > r.bottom - edge) list.scrollTop += 10;
    }
    place();
    s.raf = requestAnimationFrame(autoScroll);
  }

  function finish(drop) {
    const { card, holder } = s;
    const colId = holder.closest(".col")?.dataset.id;
    let next = holder.nextElementSibling;
    while (next && !next.classList.contains("card")) next = next.nextElementSibling;
    if (next === card) next = next.nextElementSibling;
    const beforeId = next?.classList.contains("card") ? next.dataset.id : null;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    reset();
    if (drop && colId) onDrop(card.dataset.id, colId, beforeId);
  }

  function reset() {
    if (!s) return;
    clearTimeout(s.timer);
    cancelAnimationFrame(s.raf);
    s.ghost?.remove();
    s.holder?.remove();
    s.card.classList.remove("dragging");
    document.body.classList.remove("is-dragging");
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    s = null;
  }

  return { get dragging() { return Boolean(s?.dragging); } };
}
