/* ---------- 現在推薦（後台編輯器）：像 Google 表單一樣一張一張卡片，就地改、拖拉排序、自動儲存 ---------- */
const FEATURED_MAX = 12;
const featuredButton = (planId, subId = '') => {
  if (!feat('featured')) return '';
  const on = Store.list('featured').some(x => x.planId === planId && x.subId === subId);
  return `<button class="btn sm soft" data-act="featured-add" data-plan-id="${esc(planId)}" data-sub-id="${esc(subId)}"${on ? ' disabled' : ''}>${on ? '已推薦' : '加入推薦'}</button>`;
};
UI.actions['featured-add'] = b => {
  if (!can('plans')) return;
  const sort = Math.max(0, ...Store.list('featured').map(x => x.sort)) + 1;
  act(() => q(sb.from('featured_items').insert({ club_id: clubId(), plan_id: b.dataset.planId, sub_plan_id: b.dataset.subId || null, sort })), '已加入「現在推薦」');
};

const Featured = (() => {
  /* 還沒存完的東西：畫面以這裡為準，全部存完（或失敗）就清掉，回到資料庫的樣子 */
  let edit = {}, removed = new Set(), order = null;
  let drafts = [], serial = 0, pending = 0, chain = Promise.resolve(), status = '', redrawing = false;
  const timers = {};

  const saved = () => {
    const list = Store.list('featured').filter(x => !removed.has(x.id)).map(x => ({ ...x, ...edit[x.id] }));
    if (order) { const at = x => { const i = order.indexOf(x.id); return i < 0 ? order.length : i; }; list.sort((a, b) => at(a) - at(b)); }
    return list;
  };
  /* 清單順序：存好的項目，複製出來的草稿排在來源下面，新增的草稿排最後 */
  const cards = () => {
    const list = saved().map(x => ({ key: x.id, x }));
    drafts.forEach(d => {
      let i = d.after ? list.findIndex(c => c.key === d.after) : -1;
      if (i >= 0) { while (list[i + 1] && list[i + 1].draft && list[i + 1].x.after === d.after) i++; list.splice(i + 1, 0, { key: d.key, x: d, draft: true }); }
      else list.push({ key: d.key, x: d, draft: true });
    });
    return list;
  };
  const value = x => (x.planId ? `${x.planId}|${x.subId}` : '');
  const targetName = t => (t.sub ? `${t.plan.name}・${t.sub.name}` : `${t.plan.name}（整個方案）`);
  const titleText = (c, n) => { const t = featuredTarget(c.x); return t ? `${n}. ${targetName(t)}` : c.draft ? `${n}. 新的推薦` : `${n}. （這個項目目前不能顯示）`; };
  const stateHTML = c => {
    const t = featuredTarget(c.x);
    if (c.draft) return `<span class="badge warn">${c.x.saving ? '儲存中' : '還沒選項目'}</span>`;
    return featuredExpired(c.x) ? '<span class="badge dim">已到期</span>' : t && !t.plan.on ? '<span class="badge dim">方案已下架，顧客看不到</span>' : '';
  };
  /* 和首頁卡片用同一套價錢與限時特價 */
  const previewHTML = x => {
    const t = featuredTarget(x);
    if (!t) return '<span class="small muted">選好項目後，這裡會顯示顧客看到的樣子。</span>';
    const { plan, sub } = t, f = sub && flashOf(plan, sub);
    const note = x.note.trim();
    return `<div class="small muted">顧客看到的樣子</div>${note ? `<div><span class="tag flash feat-note">${esc(note)}</span></div>` : ''}<b class="pv-name">${esc(sub ? sub.name : plan.name)}</b> <span class="small muted">${sub ? esc(plan.name) : '整個方案'}</span>
      <div class="row between"><span class="pv-price">${sub ? `<b class="price">${subPrice(plan, sub)}</b>` : planFrom(plan)}</span>${f ? flashTag(f.label) : ''}</div>`;
  };
  const itemOptions = c => {
    const used = new Set([...saved().filter(x => x.id !== c.x.id), ...drafts.filter(d => d.saving && d.key !== c.key)].map(value));
    const opt = (v, text) => `<option value="${esc(v)}"${v === value(c.x) ? ' selected' : used.has(v) ? ' disabled' : ''}>${esc(text)}${used.has(v) && v !== value(c.x) ? '（已在清單）' : ''}</option>`;
    const groups = [...Store.list('plans')].sort((a, b) => a.sort - b.sort).filter(p => p.subs.length).map(p => `<optgroup label="${esc(p.name)}${p.on ? '' : '（已下架）'}">${opt(`${p.id}|`, `${p.name}（整個方案）`)}${p.subs.map(s => opt(`${p.id}|${s.id}`, `${p.name}・${s.name}`)).join('')}</optgroup>`);
    return `${featuredTarget(c.x) ? '' : '<option value="" selected disabled>請選擇要推薦的項目</option>'}${groups.join('')}`;
  };
  const cardHTML = (c, i) => {
    const { x, key, draft } = c, name = featuredTarget(x);
    const label = name ? targetName(name) : '新的推薦';
    return `<div class="feat-row${draft ? ' draft' : ''}" data-card="${esc(key)}"${draft ? '' : ` data-featured="${esc(x.id)}" data-sort-item`}>
      <div class="sort-head">${sortHandle(label, draft)}<div class="grow"><b class="feat-name">${esc(titleText(c, i + 1))}</b> <span class="feat-state">${stateHTML(c)}</span></div></div>
      <label class="f">推薦項目<select id="ft-item-${esc(key)}" data-field="item" data-change="ft-item"${x.saving ? ' disabled' : ''}>${itemOptions(c)}</select></label>
      <div class="feat-fields"><label class="f">備註（選填，最多 30 字）<input id="ft-note-${esc(key)}" data-field="note" data-change="ft-note" maxlength="30" autocomplete="off" placeholder="例如：今晚主打" value="${esc(x.note)}"></label>
      <label class="f">自動下架時間（選填，台灣時間）<input id="ft-ends-${esc(key)}" data-field="ends" data-change="ft-ends" type="datetime-local" value="${esc(x.endsAt ? tpeStamp(x.endsAt) : '')}"><span class="small muted">留空＝一直顯示到你移除。</span></label></div>
      <p class="err ft-err" role="alert">${esc(x.error || '')}</p>
      <div class="feat-preview" aria-live="off">${previewHTML(x)}</div>
      <div class="row feat-acts">${draft ? '' : `<button type="button" class="iconbtn" data-sort-move="-1" data-field="up" aria-label="上移">↑</button><button type="button" class="iconbtn" data-sort-move="1" data-field="down" aria-label="下移">↓</button>`}
        <span class="grow"></span>${feat('featured') && !draft ? '<button type="button" class="btn sm soft" data-act="ft-copy" data-field="copy">複製</button>' : ''}<button type="button" class="btn sm danger" data-act="ft-del" data-field="del">移除</button></div></div>`;
  };
  const STATUS = { saving: '儲存中…', saved: '✓ 已儲存', error: '沒有儲存，已還原' };
  const html = () => {
    const list = cards(), full = list.length >= FEATURED_MAX;
    return `<div class="card" id="featured-admin" style="margin-bottom:14px"><div class="row between"><h3 style="margin:0">現在推薦</h3><span class="small muted" id="featured-status" role="status">${STATUS[status] || ''}</span></div>
    <p class="small muted" style="margin:6px 0">首頁最上面推的單，照這裡的順序顯示，最多 ${FEATURED_MAX} 項。按住 ⠿ 拖拉排序，改完自動儲存。</p>
    ${feat('featured') ? '' : `<p class="small" id="featured-paused"><span class="badge warn">暫停中</span> 「現在推薦」功能已關閉：首頁不顯示。${role() === 'boss' ? '' : '請老闆'}到「設定」打開就恢復。</p>`}
    <div class="feat-list" id="feat-list">${list.map(cardHTML).join('')}</div>
    ${list.length ? '' : '<p class="muted small" id="feat-empty" style="margin:0 0 8px">還沒有推薦項目，首頁不會出現這一區。</p>'}
    ${feat('featured') ? `<button type="button" class="btn ghost block" id="ft-new" data-act="ft-new"${full ? ' disabled' : ''}>＋ 新增推薦</button>${full ? `<p class="small muted center" style="margin:6px 0 0">已經有 ${FEATURED_MAX} 項，移除一項才能再加。</p>` : ''}` : ''}</div>`;
  };

  const box = () => $('#featured-admin');
  const bind = () => Sortable.bind($('#feat-list'), items => reorder(items.map(i => i.dataset.featured)), { collapse: true });
  const typing = () => { const f = document.activeElement; return !!(box() && box().contains(f) && f.matches('input,textarea')); };
  /* 整個重畫，游標和正在打的字留在原位。rekey：草稿剛存好，卡片換了代號 */
  function redraw({ keep = true, rekey = {} } = {}) {
    const el = box();
    if (!el || Sortable.active) return;
    const f = el.contains(document.activeElement) ? document.activeElement : null;
    const card = f && f.closest('[data-card]'), field = f && f.dataset.field;
    const typed = f && f.matches('input') ? f.value : null;
    const id = f && !card ? f.id : '';
    redrawing = true;
    el.outerHTML = html();
    redrawing = false;
    bind();
    let next = null;
    if (card && field) { const k = rekey[card.dataset.card] || card.dataset.card; next = $(`[data-card="${k}"] [data-field="${field}"]`, box()) || $(`[data-card="${k}"] [data-sort-handle]`, box()); }
    else if (card) next = $(`[data-card="${card.dataset.card}"] [data-sort-handle]`, box());
    else if (id) next = $('#' + id, box());
    if (next && !next.disabled) { if (keep && typed != null && next.matches('input')) next.value = typed; next.focus({ preventScroll: true }); }
  }
  /* 只更新文字部分：正在打字時不能把輸入框換掉（手機鍵盤會收起來） */
  function refreshText() {
    const el = box();
    if (!el) return;
    cards().forEach((c, i) => {
      const row = $(`[data-card="${c.key}"]`, el);
      if (!row) return;
      $('.feat-name', row).textContent = titleText(c, i + 1);
      $('.feat-state', row).innerHTML = stateHTML(c);
      $('.feat-preview', row).innerHTML = previewHTML(c.x);
      $('.ft-err', row).textContent = c.x.error || '';
    });
    $('#featured-status', el).textContent = STATUS[status] || '';
  }
  /* 方案列上的「加入推薦／已推薦」跟著清單走 */
  function syncButtons() {
    const on = new Set(saved().map(value));
    $$('[data-act="featured-add"]').forEach(b => {
      const used = on.has(`${b.dataset.planId}|${b.dataset.subId}`);
      b.disabled = used;
      b.textContent = used ? '已推薦' : '加入推薦';
    });
  }
  const show = s => { status = s; const el = $('#featured-status'); if (el) el.textContent = STATUS[s] || ''; };

  /* 一件一件照順序存；失敗就跳提示並回到資料庫的樣子 */
  function save(job, undo) {
    pending++;
    show('saving');
    let failed = false, rekey = null;
    chain = chain.then(async () => {
      try { const r = await job(); rekey = (r && r.rekey) || null; await Store.reload(); } catch (e) {
        failed = true;
        UI.toast(errText(e), 'bad');
        if (undo) undo();
        await Store.reload().catch(() => {});
      }
      pending--;
      if (failed || !pending) { edit = {}; order = null; removed.clear(); }
      show(failed ? 'error' : pending ? 'saving' : 'saved');
      syncButtons();
      if (failed) redraw({ keep: false });
      else if (rekey || (!pending && !typing())) redraw({ rekey: rekey || {} });
      else refreshText();
    });
    return chain;
  }

  function reorder(ids) {
    order = ids;
    refreshText();
    save(async () => {
      /* 排隊期間清單可能又多了或少了項目 */
      const have = Store.list('featured').map(x => x.id);
      await rpc('reorder_featured', { p_club: clubId(), p_ids: [...ids.filter(i => have.includes(i)), ...have.filter(i => !ids.includes(i))] });
    });
  }
  const patch = (id, local, data) => {
    edit[id] = { ...edit[id], ...local };
    refreshText();
    save(() => mustChange(sb.from('featured_items').update(data).eq('id', id)));
  };
  /* 草稿選好項目才寫進資料庫 */
  function create(d) {
    d.saving = true;
    redraw();
    const sent = {};
    save(async () => {
      Object.assign(sent, { note: d.note.trim(), endsAt: d.endsAt });
      const sort = Math.max(0, ...Store.list('featured').map(x => x.sort)) + 1;
      const row = await q(sb.from('featured_items').insert({ club_id: clubId(), plan_id: d.planId, sub_plan_id: d.subId || null, note: sent.note, ends_at: sent.endsAt || null, sort }).select('id').single());
      drafts = drafts.filter(x => x !== d);
      /* 插入期間又改了字 */
      if (d.note.trim() !== sent.note || d.endsAt !== sent.endsAt) await mustChange(sb.from('featured_items').update({ note: d.note.trim(), ends_at: d.endsAt || null }).eq('id', row.id));
      if (d.after) {
        await Store.reload();
        const ids = Store.list('featured').map(x => x.id).filter(i => i !== row.id);
        const at = ids.indexOf(d.after);
        if (at >= 0) { ids.splice(at + 1, 0, row.id); await rpc('reorder_featured', { p_club: clubId(), p_ids: ids }); }
      }
      return { rekey: { [d.key]: row.id } };
    }, () => { if (drafts.includes(d)) { d.saving = false; d.planId = ''; d.subId = ''; } });
  }

  const find = el => {
    const key = el.closest('[data-card]').dataset.card;
    const d = drafts.find(x => x.key === key);
    return d ? { key, x: d, draft: true } : { key, x: saved().find(x => x.id === key) };
  };
  const addDraft = (extra = {}) => {
    if (cards().length >= FEATURED_MAX) return UI.toast(`「現在推薦」最多 ${FEATURED_MAX} 項，請先移除不需要的`, 'bad');
    const d = { key: `new${++serial}`, planId: '', subId: '', note: '', endsAt: '', after: '', ...extra };
    drafts.push(d);
    redraw();
    const sel = $(`#ft-item-${d.key}`);
    if (sel) { sel.focus({ preventScroll: true }); sel.closest('[data-card]').scrollIntoView({ block: 'nearest' }); }
  };

  UI.actions['ft-new'] = () => { if (can('plans')) addDraft(); };
  UI.actions['ft-copy'] = b => {
    if (!can('plans')) return;
    const { x } = find(b);
    if (!x) return;
    addDraft({ note: x.note, endsAt: x.endsAt && !featuredExpired(x) ? x.endsAt : '', after: x.id });
    UI.toast('已複製備註和時間，請再選一個項目');
  };
  UI.actions['ft-del'] = async b => {
    if (!can('plans')) return;
    const { x, draft } = find(b);
    if (draft) { drafts = drafts.filter(d => d !== x); return redraw(); }
    const t = featuredTarget(x);
    if (!await UI.ask({ title: '移除推薦', text: `把「${t ? targetName(t) : '這個項目'}」從「現在推薦」移除？方案本身不受影響。`, ok: '移除', danger: true })) return;
    removed.add(x.id);
    redraw();
    syncButtons();
    save(() => mustChange(sb.from('featured_items').delete().eq('id', x.id)));
  };
  UI.changes['ft-item'] = el => {
    if (!can('plans')) return;
    const { x, draft } = find(el);
    const [planId, subId] = el.value.split('|');
    if (!planId) return;
    if (draft) { Object.assign(x, { planId, subId, error: '' }); return create(x); }   // 時間欄填錯的值沒有收下，用上一個有效的
    edit[x.id] = { ...edit[x.id], planId, subId };
    redraw();
    syncButtons();
    save(() => mustChange(sb.from('featured_items').update({ plan_id: planId, sub_plan_id: subId || null }).eq('id', x.id)));
  };
  UI.changes['ft-note'] = el => {
    if (!can('plans') || redrawing) return;
    const { x, draft } = find(el);
    if (draft) { x.note = el.value; return refreshText(); }
    if (x && el.value.trim() !== x.note) patch(x.id, { note: el.value.trim() }, { note: el.value.trim() });
  };

  /* 重畫時留下的字，瀏覽器不會再發 change：離開欄位時再比一次 */
  document.addEventListener('focusout', e => { if (!redrawing && e.target.isConnected && e.target.matches && e.target.matches('#featured-admin [data-field="note"]')) UI.changes['ft-note'](e.target); });
  /* 時間欄位：電腦上一格一格打的時候也會觸發 change，停一下或離開欄位才存 */
  function commitEnds(el, leaving) {
    clearTimeout(timers[el.id]);
    if (!el.isConnected || !can('plans')) return;
    const { x, draft } = find(el);
    if (!x) return;
    const v = el.value, old = x.endsAt ? tpeStamp(x.endsAt) : '', target = draft ? x : (edit[x.id] = { ...edit[x.id] });
    const setError = text => { target.error = text; $('.ft-err', el.closest('[data-card]')).textContent = text; };
    if (v === old && !el.validity.badInput) return setError('');
    const bad = el.validity.badInput ? '時間沒有填完整' : v && Date.parse(tpeIso(v)) <= Date.now() ? '下架時間已經過了' : '';
    if (bad) {
      setError(bad);
      if (leaving && !el.validity.badInput) el.value = old;   // 不能存的值不留在畫面上
      return;
    }
    setError('');
    const endsAt = v ? tpeIso(v) : '';
    if (draft) { x.endsAt = endsAt; return refreshText(); }
    patch(x.id, { endsAt }, { ends_at: endsAt || null });
  }
  UI.changes['ft-ends'] = el => {
    clearTimeout(timers[el.id]);
    if (redrawing) return;
    /* 年份還沒打完（0002、0020…）先不理 */
    if (el.value && el.value < '2000') return;
    timers[el.id] = setTimeout(() => commitEnds(el, false), 700);
  };
  document.addEventListener('focusout', e => { if (!redrawing && e.target.matches && e.target.matches('#featured-admin [data-field="ends"]')) commitEnds(e.target, true); });
  /* 備註邊打邊看預覽 */
  document.addEventListener('input', e => {
    if (!e.target.matches || !e.target.matches('#featured-admin [data-field="note"]')) return;
    const { x, draft } = find(e.target);
    if (!x) return;
    if (draft) x.note = e.target.value;
    $('.feat-preview', e.target.closest('[data-card]')).innerHTML = previewHTML({ ...x, note: e.target.value });
  });

  return { html, bind, get busy() { return pending > 0; }, reset() { drafts = []; edit = {}; removed.clear(); order = null; status = ''; } };
})();
