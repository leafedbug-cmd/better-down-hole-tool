import { quantity } from './config.mjs';

function swapGender(c) {
  if (c.includes('M') && !c.includes('MM')) return c.replace('M', 'F');
  if (c.includes('F')) return c.replace('F', 'M');
  return c;
}
export function compat(L, R) {
  if (!L || !R) return false;
  if (L.type === 'Collar' && R.type === 'Drill_Pipe') return (R.collars || []).includes(L.id);
  if (L.rc != null && R.type === 'Collar') return L.rc === R.id;
  if (R.lc != null && L.type === 'Collar') return R.lc === L.id;
  if (!R.cl) return false; // empty connections never "match" (stricter than the original, avoids false positives)
  return [L.cr, L.cr2].filter(Boolean).map(swapGender).includes(R.cl);
}
function linkOK(L, R, P) {
  if (compat(L.part, R)) return true;
  if (L.accChoice > 0) return compat(P[L.accChoice], R);
  if (L.accChoice === 0) return false;
  return L.accs.some((a) => compat(P[a], R));
}
/* Walk the string from the rig outwards. Returns one row per section with status:
   done (user picked) | auto (only one fits) | pending (needs a pick) | skip (optional slot) | blocked (no end tool fits) | locked (waiting on an earlier pick) */
export function compute(rm, cfg) {
  const P = rm.parts, rows = [], secs = rm.sections.filter((x) => x.mode === cfg.mode), n = secs.length;
  const pipeSlots = new Set(secs.filter((s) => s.name === 'Drill Pipe'));
  const options = (s) => pipeSlots.has(s) ? s.opts.filter((o) => o.id === cfg.p) : s.opts;
  const required = (s, i) => i === n - 1 || pipeSlots.has(s);
  const discontinued = (o) => /\bdiscontinued\b/i.test(P[o.id].name);
  const item = (o) => ({ part: P[o.id], accs: o.acc || [], accChoice: undefined });
  const fitsAfter = (F, o) => !F || F.some((L) => linkOK(L, P[o.id], P));
  // collars are sleeves, not threaded joints: the part before a collar still mates with the part after it
  const after = (items, F) => (items.every((x) => x.part.type === 'Collar') ? (F ? [...items, ...F] : null) : items);
  const nextF = (items, curF) => {
    const matchedF = curF ? curF.filter((L) => items.some((x) => linkOK(L, x.part, P))) : null;
    return after(items, matchedF?.length ? matchedF : curF);
  };
  // Rank paths ending in an active tool (2), a discontinued tool (1), or no tool (0).
  const memo = new Map();
  const canFinish = (i, F, honorSel = false) => {
    if (i >= n) return 2;
    const k = `${honorSel ? 1 : 0}|${i}|${F ? F.map((L) => L.part.id + ':' + L.accChoice).join(',') : '-'}`;
    if (memo.has(k)) return memo.get(k);
    const s = secs[i];
    const fits = options(s).filter((o) => (honorSel || !P[o.id].supplier) && fitsAfter(F, o));
    const want = honorSel ? (cfg.sel[s.id] || []).filter((id) => options(s).some((o) => o.id === id)) : [];
    if (want.length) {
      const picked = fits.filter((o) => want.includes(o.id));
      if (picked.length !== want.length) { memo.set(k, 0); return 0; }
      const r = i === n - 1 && picked.every(discontinued) ? 1 : canFinish(i + 1, nextF(picked.map(item), F), true);
      memo.set(k, r); return r;
    }
    let rank = fits.length || required(s, i) ? 0 : canFinish(i + 1, F, honorSel);
    for (const o of fits) {
      rank = Math.max(rank, i === n - 1 && discontinued(o) ? 1 : canFinish(i + 1, nextF([item(o)], F), honorSel));
      if (rank === 2) break;
    }
    memo.set(k, rank); return rank;
  };
  let F = null, blocked = false;
  secs.forEach((s, i) => {
    const row = { sec: s, status: '', cands: [], sel: [], acc: {}, hidden: 0, downstreamFiltered: 0 };
    rows.push(row);
    if (blocked) { row.status = 'locked'; return; }
    const fits = options(s).filter((o) => fitsAfter(F, o));
    if (!fits.length) {
      row.status = required(s, i) ? 'blocked' : 'skip';
      blocked = row.status === 'blocked';
      return;
    }
    const collarsInF = F ? F.filter((L) => L.part.type === 'Collar') : [];
    const passthrough = !required(s, i) && F
      ? F.filter((L) => L.part.type !== 'Collar'
          && !fits.some((o) => linkOK(L, P[o.id], P) || collarsInF.some((C) => L.part.rc === C.part.id && linkOK(C, P[o.id], P))))
      : [];
    const ranked = fits.map((o) => ({
      option: o, rank: i === n - 1 && discontinued(o) ? 1 : canFinish(i + 1, nextF([item(o)], F), false),
    }));
    const viable = ranked.filter(({ rank }) => rank > 0).sort((a, b) => b.rank - a.rank);
    const baseCands = viable.length ? viable.map(({ option }) => option) : fits;
    const wantBase = (cfg.sel[s.id] || []).filter((id) => baseCands.some((o) => o.id === id));
    const hasDownstreamSel = secs.slice(i + 1).some((ds) => (cfg.sel[ds.id] || []).length > 0);
    if (hasDownstreamSel) {
      const rankedDown = baseCands.map((o) => ({
        option: o, rank: canFinish(i + 1, nextF([item(o)], F), true),
      }));
      const viableDown = rankedDown.filter(({ rank }) => rank > 0).sort((a, b) => b.rank - a.rank);
      if (viableDown.length && wantBase.every((id) => viableDown.some((o) => o.id === id))) {
        row.cands = viableDown.map(({ option }) => option);
        row.downstreamFiltered = baseCands.length - row.cands.length;
      } else {
        row.cands = baseCands;
      }
    } else {
      row.cands = baseCands;
    }
    row.hidden = fits.length - row.cands.length;
    const want = (cfg.sel[s.id] || []).filter((id) => row.cands.some((o) => o.id === id));
    if (want.length) { row.sel = want; row.status = 'done'; }
    else if (row.cands.length === 1 && !passthrough.length) { row.sel = [row.cands[0].id]; row.status = 'auto'; }
    else { row.status = 'pending'; }
    // auto-add an adapter/accessory on the upstream part when the chosen part only fits through it
    if (F && row.sel.length) for (const L of F) {
      if (L.accChoice !== undefined || !L.accs.length || !L.row?.sel.includes(L.part.id)) continue;
      const needs = row.sel.map((id) => P[id]).filter((R) => !compat(L.part, R));
      if (!needs.length) continue;
      const a = L.accs.find((a) => needs.some((R) => compat(P[a], R)));
      if (a) { L.accChoice = a; L.row.acc[L.part.id] = { id: a, auto: true }; }
    }
    // A candidate may fit via an available adapter that is absent from the
    // actual parts list. Keep conflicting picks visible for correction.
    if (i === n - 1 && F && F.some((L) => L.accChoice > 0)) {
      const unmatched = row.sel.filter((id) => !F.some((L) =>
        compat(L.accChoice > 0 ? P[L.accChoice] : L.part, P[id])));
      if (unmatched.length) {
        row.adapterConflict = unmatched;
        row.status = 'pending';
      }
    }
    if (row.sel.length) {
      const items = row.sel.map((id) => {
        const opt = s.opts.find((o) => o.id === id), accs = opt.acc || [];
        let ch = cfg.acc[`${s.id}.${id}`];
        if (ch !== undefined && ch !== 0 && !accs.includes(ch)) ch = undefined;
        if (ch > 0) row.acc[id] = { id: ch, auto: false };
        return { part: P[id], accs, accChoice: ch, row };
      });
      F = nextF(items, F);
    } else if (row.cands.length) {
      const items = row.cands.map((opt) => ({ part: P[opt.id], accs: opt.acc || [], accChoice: undefined, row }));
      const candF = nextF(items, F);
      F = passthrough.length ? [...(candF || []), ...passthrough] : candF;
    }
  });
  return rows;
}
export function lineItems(rm, cfg, rows) {
  const P = rm.parts, out = [];
  for (const r of rows) for (const id of r.sel) {
    out.push({ key: `${r.sec.id}.${id}`, sec: r.sec.name, part: P[id], auto: r.status === 'auto', ...(P[id].brand ? { brand: P[id].brand } : {}) });
    const a = r.acc[id];
    if (a) out.push({ key: `${r.sec.id}.${id}.a${a.id}`, sec: `${r.sec.name} add-on`, part: P[a.id], acc: true, auto: a.auto });
  }
  for (const l of out) l.qty = quantity(cfg.q?.[l.key]);
  return out;
}

export function isLoadoutReady(rows) {
  return rows.length > 0 && rows.every((r) => ['done', 'auto', 'skip'].includes(r.status))
    && rows[rows.length - 1].sel.length > 0;
}
