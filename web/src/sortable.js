/* 可重複使用的拖拉排序（滑鼠、手指、鍵盤）。用 Pointer Events 自己寫：HTML5 的拖放在手機瀏覽器不能用。
   清單：Sortable.bind(list, onSort, { collapse, title })
   項目：list 的直接子元素，加 data-sort-item
   把手：項目裡的 data-sort-handle（只有把手會拖，其他地方照常捲動）；聚焦後按 ↑↓ 移動
   按鈕：data-sort-move="-1"／"1" 是不拖拉也能排的備用上移／下移
   collapse：拖的時候只留每個項目的 .sort-head，長表單才拖得動；title(item) 填進 .sort-title */
const Sortable = (() => {
  const lists = new WeakMap();
  const EDGE = 72, SLOP = 4;
  let drag = null;
  const itemsOf = list => [...list.children].filter(c => c.hasAttribute('data-sort-item'));
  /* 事件目標所在的、已綁定清單的項目 */
  const itemAt = el => { for (let i = el.closest('[data-sort-item]'); i; i = i.parentElement && i.parentElement.closest('[data-sort-item]')) if (lists.has(i.parentElement)) return i; return null; };
  /* 第一個不能再上移、最後一個不能再下移 */
  function sync(list) {
    const items = itemsOf(list);
    items.forEach((item, k) => $$('[data-sort-move]', item).forEach(b => {
      const off = +b.dataset.sortMove < 0 ? k === 0 : k === items.length - 1;
      if (off && document.activeElement === b) { const h = $('[data-sort-handle]', item); if (h) h.focus({ preventScroll: true }); }
      b.disabled = off;
    }));
  }
  function bind(list, onSort, opts = {}) {
    if (!list) return;
    const first = !lists.has(list);
    lists.set(list, { onSort, ...opts });
    if (first) new MutationObserver(() => { if (!drag) sync(list); }).observe(list, { childList: true });
    sync(list);
  }
  function done(list) { sync(list); lists.get(list).onSort(itemsOf(list), list); }

  /* 不拖拉的移動：搬動旁邊那一個，自己不離開畫面，焦點才不會掉 */
  function step(item, d) {
    const list = item.parentElement, items = itemsOf(list), other = items[items.indexOf(item) + d];
    if (!other) return;
    list.insertBefore(other, d < 0 ? item.nextSibling : item);
    done(list);
    item.scrollIntoView({ block: 'nearest' });
  }

  const scrollerOf = el => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p;
    return document.scrollingElement;
  };
  /* 看得到的上下緣：整頁要扣掉固定的頁首和底部選單 */
  const viewOf = s => {
    if (s !== document.scrollingElement) { const r = s.getBoundingClientRect(); return [r.top, r.bottom]; }
    const head = $('header.top'), bar = $('#tabbar');
    return [head ? head.getBoundingClientRect().bottom : 0, innerHeight - (bar && bar.offsetParent !== null && getComputedStyle(bar).display !== 'none' ? bar.offsetHeight : 0)];
  };

  function lift() {
    const { item, list } = drag, o = lists.get(list);
    const rect = item.getBoundingClientRect();
    drag.started = true;
    drag.next = item.nextSibling;
    drag.scroller = scrollerOf(list);
    drag.style = item.getAttribute('style');
    list.style.minHeight = `${list.offsetHeight}px`;   // 收合時頁面不能突然變短
    const ph = drag.ph = document.createElement('div');
    ph.className = 'sort-ph';
    list.insertBefore(ph, item);
    if (o.title) itemsOf(list).forEach(i => { const t = $('.sort-title', i); if (t) t.textContent = o.title(i); });
    if (o.collapse) list.classList.add('sorting');
    item.classList.add('sort-dragging');
    document.body.classList.add('is-sorting');
    Object.assign(item.style, { width: `${rect.width}px`, left: '0px', top: '0px' });
    const zero = item.getBoundingClientRect();   // fixed 的原點（外層有 transform 時不是畫面左上角）
    drag.left = rect.left - zero.left;
    drag.zeroTop = zero.top;
    ph.style.height = `${item.offsetHeight}px`;
    drag.grab = Math.min(drag.y0 - rect.top, item.offsetHeight - 8);
    /* 收合後讓空位留在手指下面 */
    drag.scroller.scrollTop += ph.getBoundingClientRect().top - rect.top;
    const gap = rect.top - ph.getBoundingClientRect().top;
    if (gap > 1) list.style.paddingTop = `${parseFloat(getComputedStyle(list).paddingTop) + gap}px`;
    follow();
    drag.raf = requestAnimationFrame(autoScroll);
  }
  function follow() {
    const { item, y } = drag;
    item.style.left = `${drag.left}px`;
    item.style.top = `${y - drag.grab - drag.zeroTop}px`;
  }
  /* 空位跟著手指走：放在第一個中線低於手指的項目前面 */
  function place() {
    const { list, item, ph, y } = drag;
    const others = itemsOf(list).filter(i => i !== item);
    if (!others.length) return;
    const target = others.find(i => { const r = i.getBoundingClientRect(); return y < r.top + r.height / 2; });
    if (target) { if (ph.nextElementSibling !== target) list.insertBefore(ph, target); }
    else { const last = others[others.length - 1]; if (last.nextSibling !== ph) list.insertBefore(ph, last.nextSibling); }
  }
  function autoScroll() {
    if (!drag || !drag.started) return;
    if (!drag.item.isConnected || !drag.ph.isConnected) return end(false);
    const [top, bottom] = viewOf(drag.scroller), y = drag.y;
    const speed = y < top + EDGE ? -Math.min(1, (top + EDGE - y) / EDGE) : y > bottom - EDGE ? Math.min(1, (y - bottom + EDGE) / EDGE) : 0;
    if (speed) { drag.scroller.scrollTop += Math.round(speed * 16) || Math.sign(speed); place(); }
    drag.raf = requestAnimationFrame(autoScroll);
  }
  function end(drop) {
    const d = drag;
    if (!d) return;
    drag = null;
    if (!d.started) return;
    cancelAnimationFrame(d.raf);
    const { item, list, ph } = d;
    const was = ph.getBoundingClientRect().top;
    const alive = item.isConnected && ph.isConnected;
    const before = itemsOf(list).indexOf(item);
    if (alive) list.insertBefore(item, drop ? ph : d.next);
    ph.remove();
    item.classList.remove('sort-dragging');
    if (d.style == null) item.removeAttribute('style'); else item.setAttribute('style', d.style);
    list.classList.remove('sorting');
    list.style.minHeight = '';
    list.style.paddingTop = '';
    document.body.classList.remove('is-sorting');
    if (!alive) return;
    if (drop) d.scroller.scrollTop += item.getBoundingClientRect().top - was;
    item.scrollIntoView({ block: 'nearest' });
    d.handle.focus({ preventScroll: true });
    if (drop && itemsOf(list).indexOf(item) !== before) done(list); else sync(list);
  }

  document.addEventListener('pointerdown', e => {
    const handle = e.target.closest('[data-sort-handle]');
    if (!handle || drag || e.button !== 0 || !e.isPrimary) return;
    const item = itemAt(handle);
    if (!item) return;
    e.preventDefault();
    handle.focus({ preventScroll: true });
    try { handle.setPointerCapture(e.pointerId); } catch (x) { /* 抓不到也沒關係，事件掛在 window */ }
    drag = { item, list: item.parentElement, handle, id: e.pointerId, x0: e.clientX, y0: e.clientY, y: e.clientY, started: false };
  });
  window.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.y = e.clientY;
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < SLOP) return;
      lift();
    }
    e.preventDefault();
    follow();
    place();
  }, { passive: false });
  window.addEventListener('pointerup', e => { if (drag && e.pointerId === drag.id) { drag.y = e.clientY; if (drag.started) { follow(); place(); } end(true); } });
  window.addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.id) end(false); });
  /* 捕獲階段：拖拉中的 Esc 只取消拖拉，不關掉彈窗 */
  window.addEventListener('keydown', e => {
    if (drag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false); return; }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const handle = e.target.closest && e.target.closest('[data-sort-handle]');
    const item = handle && itemAt(handle);
    if (!item) return;
    e.preventDefault();
    step(item, e.key === 'ArrowUp' ? -1 : 1);
  }, true);
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-sort-move]');
    const item = b && !b.disabled && itemAt(b);
    if (item) step(item, +b.dataset.sortMove);
  });

  return { bind, sync, cancel: () => end(false), get active() { return !!drag; } };
})();

const sortHandle = (label, off = false) => `<button type="button" class="sort-handle" data-sort-handle aria-label="拖拉排序${label ? `：${esc(label)}` : ''}（也可以按上下方向鍵）"${off ? ' disabled' : ''}><span aria-hidden="true">⠿</span></button>`;
