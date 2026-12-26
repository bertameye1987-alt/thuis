/* Voorspellingslogica: regelgebaseerd, zonder afhankelijkheid van een winkel of van de UI. */
(function (root) {
  'use strict';
  const DAY = 864e5, WEEK = 7 * DAY;
  const DEFAULTS = { windowDays: 7, minPurchases: 2, highMinIntervals: 4, highMaxCv: 0.25,
    mediumMinIntervals: 2, mediumMaxCv: 0.5, enoughStockDelayDays: 14, step: 1 };
  const day = s => Date.parse(s + 'T12:00:00Z');
  const fmt = ms => new Date(ms).toISOString().slice(0, 10);
  const mean = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
  const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return !s.length ? 0 : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const cv = a => { if (a.length < 2) return 1; const m = mean(a); return m ? Math.sqrt(mean(a.map(x => (x - m) ** 2))) / m : 1; };

  // Aankopen op dezelfde dag en van hetzelfde type worden samengevoegd (voorkomt deling door nul).
  function normalize(purchases) {
    const map = new Map();
    for (const p of purchases) {
      if (!(p.quantity > 0)) continue;
      const type = p.type || 'Normal', k = p.date + '|' + type, o = map.get(k);
      if (o) o.quantity += p.quantity; else map.set(k, { date: p.date, quantity: p.quantity, type });
    }
    return [...map.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  /* Schat verbruik en volgende aankoop uit bevestigde aankopen van één product.
     - Alleen 'Normal' aankopen vormen een interval.
     - 'ExtraStock' wordt bij het interval geteld waarin het gekocht werd (verhoogt voorraad, niet het verbruik).
     - 'OneTime' wordt genegeerd.
     - Verbruik per interval = (hoeveelheid + extra voorraad) / weken; het gemiddelde is de mediaan (robuust). */
  function analyse(purchases, opts) {
    const o = { ...DEFAULTS, ...opts };
    const all = normalize(purchases);
    const normal = all.filter(p => p.type === 'Normal');
    const extra = all.filter(p => p.type === 'ExtraStock');
    if (normal.length < o.minPurchases) return { status: 'insufficient', nPurchases: normal.length };
    const rates = [], weeks = [];
    for (let i = 0; i < normal.length - 1; i++) {
      const a = normal[i], b = normal[i + 1], w = (day(b.date) - day(a.date)) / WEEK;
      if (!(w > 0)) continue;
      const ex = extra.filter(e => e.date >= a.date && e.date < b.date).reduce((s, e) => s + e.quantity, 0);
      rates.push((a.quantity + ex) / w); weeks.push(w);
    }
    if (!rates.length) return { status: 'insufficient', nPurchases: normal.length };
    const rateWeek = median(rates), cycleWeeks = median(weeks);
    const last = normal[normal.length - 1];
    const extraAfter = extra.filter(e => e.date >= last.date).reduce((s, e) => s + e.quantity, 0);
    const supplyWeeks = (last.quantity + extraAfter) / rateWeek;           // geschat, geen echte voorraad
    const expectedNext = fmt(day(last.date) + supplyWeeks * WEEK);
    const qtys = normal.map(p => p.quantity);
    const variation = Math.max(cv(rates), cv(qtys));
    const confidence = rates.length >= o.highMinIntervals && variation <= o.highMaxCv ? 'high'
      : rates.length >= o.mediumMinIntervals && variation <= o.mediumMaxCv ? 'medium' : 'low';
    const raw = rateWeek * cycleWeeks, step = o.step || 1;
    return { status: 'ok', nPurchases: normal.length, rateWeek, cycleWeeks, avgQty: median(qtys),
      lastDate: last.date, lastQty: last.quantity, supplyWeeks, expectedNext, estimatedStock: true,
      confidence, suggestedQty: Math.max(step, Math.round(raw / step) * step) };
  }

  /* Welke producten zijn nodig binnen één boodschappencyclus na de geplande datum? */
  function suggest(ctx, opts) {
    const o = { ...DEFAULTS, ...opts }, out = [];
    const limit = day(ctx.plannedDate) + o.windowDays * DAY;
    for (const p of ctx.products) {
      if (p.autoSuggest === false || (ctx.listed && ctx.listed.has(p.id))) continue;
      const a = analyse((ctx.purchases || []).filter(x => x.productId === p.id), o);
      if (a.status !== 'ok') continue;
      let next = day(a.expectedNext);
      for (const f of ctx.feedback || []) // 'Nog voldoende voorraad' stelt de volgende aankoop uit
        if (f.productId === p.id && f.reason === 'EnoughStock' && f.date >= a.lastDate)
          next = Math.max(next, day(f.date) + o.enoughStockDelayDays * DAY);
      if (next <= limit) out.push({ productId: p.id, name: p.name, unit: p.defaultUnit || '', qty: a.suggestedQty, analysis: a, expectedNext: fmt(next) });
    }
    return out.sort((a, b) => (a.expectedNext < b.expectedNext ? -1 : 1));
  }

  /* Zet de uitkomst van een ronde om in aankopen en itemwijzigingen.
     Aankoop-id = ronde + product: opnieuw afronden of corrigeren overschrijft dezelfde aankoop (geen dubbels). */
  const OUTCOMES = ['Purchased', 'PartiallyPurchased', 'NotPurchased', 'Unavailable', 'Postponed', 'Cancelled'];
  function settle(sessionId, lines, date, retailer) {
    const purchases = [], items = [];
    for (const l of lines) {
      if (!OUTCOMES.includes(l.status)) throw new Error('Onbekende status voor ' + l.name);
      const planned = Number(l.qty) || 0;
      let actual = l.status === 'Purchased' ? (l.actual === undefined || l.actual === '' ? planned : Number(l.actual)) : l.status === 'PartiallyPurchased' ? Number(l.actual) : 0;
      if (!(actual >= 0)) throw new Error('Ongeldige hoeveelheid voor ' + l.name);
      if (l.status === 'Purchased' && actual <= 0) throw new Error(l.name + ': gekocht hoeveelheid moet groter zijn dan 0');
      if (l.status === 'PartiallyPurchased' && !(actual > 0 && actual < planned)) throw new Error(l.name + ': gedeeltelijk gekocht moet tussen 0 en de geplande hoeveelheid liggen');
      if (actual > 0)
        purchases.push({ id: sessionId + '|' + l.pid, productId: l.pid, sessionId, date, quantity: actual, unit: l.unit || '', retailer: retailer || '', type: l.type || 'Normal' });
      const patch = { status: l.status, actualQty: actual };
      if (l.status === 'Purchased' || l.status === 'NotPurchased' || l.status === 'Cancelled') patch.done = true;
      else patch.done = false;                                                   // uitgesteld / niet beschikbaar: blijft op de lijst
      if (l.status === 'PartiallyPurchased') patch.quantity = planned - actual;   // restant naar volgende ronde
      if (l.itemId) items.push({ itemId: l.itemId, patch });
    }
    return { purchases, items };
  }

  const api = { DEFAULTS, normalize, analyse, suggest, settle, OUTCOMES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Predict = api;
})(typeof window !== 'undefined' ? window : globalThis);
