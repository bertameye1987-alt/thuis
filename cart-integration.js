/* Integratielaag voor externe winkels. Bevat bewust GEEN echte Collect & Go-koppeling:
   alleen de mapping-validatie, hoeveelheidsconversie en de interface voor een latere adapter. */
(function (root) {
  'use strict';
  const RETAILER = 'Collect & Go';
  const U = { g: ['m', 1], gr: ['m', 1], kg: ['m', 1000], ml: ['v', 1], cl: ['v', 10], dl: ['v', 100], l: ['v', 1000], liter: ['v', 1000] };
  const fam = u => U[(u || '').trim().toLowerCase()] || ['c', 1]; // alles anders telt als 'stuks' (fles, pak, stuk, ...)

  /* Gewenste hoeveelheid -> aantal bestelbare eenheden. Gooit een duidelijke fout bij onverenigbare eenheden. */
  function orderableQuantity(qty, unit, m) {
    const size = Number(m.packageSize) || 1, mult = Number(m.quantityMultiplier) || 1;
    const a = fam(unit), b = fam(m.packageUnit == null || m.packageUnit === '' ? unit : m.packageUnit);
    if (a[0] !== b[0]) throw new Error('Eenheden niet combineerbaar: ' + (unit || 'stuk') + ' en ' + (m.packageUnit || 'stuk'));
    return Math.ceil((qty * a[1]) / (size * b[1]) - 1e-9) * mult;
  }

  /* Interface. Een toekomstige adapter implementeert addToCart/identify; de rest blijft hetzelfde. */
  const service = {
    retailer: RETAILER,
    adapter: null,
    validateMappings(lines, mappings) {
      return lines.map(l => {
        const m = mappings.find(x => x.productId === l.pid && x.retailer === RETAILER);
        if (!m) return { pid: l.pid, state: 'Unlinked' };
        const r = { pid: l.pid, state: m.status || 'VerificationRequired' };
        if (r.state === 'Linked') { try { r.orderable = orderableQuantity(l.qty, l.unit, m); } catch (e) { r.error = e.message; r.state = 'VerificationRequired'; } }
        return r;
      });
    },
    syncStatus(lines, mappings) {   // los van de aankoopstatus
      if (!lines.length) return 'NotReady';
      return service.validateMappings(lines, mappings).every(r => r.state === 'Linked' && !r.error) ? 'ReadyForSync' : 'NotReady';
    },
    async addToCart() { // nog niet geïmplementeerd; mag nooit een aankoop registreren
      return { status: 'ManualActionRequired', message: 'Automatisch vullen van het winkelmandje volgt in een volgende versie.' };
    },
  };
  const api = { RETAILER, orderableQuantity, service };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CartIntegration = Object.assign(service, { orderableQuantity, RETAILER });
})(typeof window !== 'undefined' ? window : globalThis);
