// lookup.js — find macros online (plain JS, no build step).
//
// Two sources, searched side by side:
//  - USDA FoodData Central: whole foods, lab data. Needs a free api.data.gov key.
//  - Open Food Facts: packaged/branded foods and barcodes. No key.
//
// Results are suggestions only. Nothing here writes user data: the app fills
// the "New ingredient" form and the user saves it themselves.
//
// The USDA key is kept in 'ct-usda-v1' on this device only. It does not start
// with "macro", so it is never backed up or synced to GitHub.

window.FoodLookup = (function () {
  const KEY_STORE = 'ct-usda-v1';
  const OFF = 'https://world.openfoodfacts.org';
  const USDA = 'https://api.nal.usda.gov/fdc/v1';
  const TIMEOUT_MS = 12000;

  function usdaKey() { try { return (JSON.parse(localStorage.getItem(KEY_STORE)) || {}).key || ''; } catch (e) { return ''; } }
  // Called only from the user's own save/remove action.
  function setUsdaKey(key) {
    try {
      const k = String(key || '').trim();
      if (k) localStorage.setItem(KEY_STORE, JSON.stringify({ key: k }));
      else localStorage.removeItem(KEY_STORE);
      return '';
    } catch (e) { return 'Could not save the key on this device.'; }
  }

  const num = v => { const n = parseFloat(v); return isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : 0; };
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

  async function getJSON(url) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
      if (!res.ok) { const e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
      return await res.json();
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('took too long to answer');
      throw e;
    } finally { clearTimeout(t); }
  }

  // ── Open Food Facts ──────────────────────────────────────────────────────
  // Values are per 100 g (or 100 ml for drinks).
  function fromOFF(p) {
    const n = p.nutriments || {};
    let cal = n['energy-kcal_100g'];
    if (cal == null && n['energy_100g'] != null) cal = n['energy_100g'] / 4.184; // kJ → kcal
    const name = clean(p.product_name || p.generic_name);
    if (!name || cal == null) return null;
    const liquid = /ml|cl|\bl\b/i.test(String(p.quantity || '')) && !/g\b/i.test(String(p.quantity || ''));
    return {
      source: 'off', id: 'off:' + (p.code || name),
      name, brand: clean(String(p.brands || '').split(',')[0]),
      detail: clean(p.quantity), barcode: p.code || '',
      portion: liquid ? '100 ml' : '100 g',
      cal: num(cal), p: num(n.proteins_100g), c: num(n.carbohydrates_100g),
      f: num(n.fiber_100g), s: num(n.sugars_100g), fat: num(n.fat_100g),
    };
  }
  const OFF_FIELDS = 'code,product_name,generic_name,brands,quantity,nutriments';

  async function searchOFF(q) {
    const url = `${OFF}/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=15&fields=${OFF_FIELDS}`;
    const d = await getJSON(url);
    return (d.products || []).map(fromOFF).filter(Boolean);
  }

  async function barcode(code) {
    const c = String(code || '').replace(/\D/g, '');
    if (c.length < 6) return { result: null, error: 'Enter the digits under the barcode.' };
    try {
      const d = await getJSON(`${OFF}/api/v2/product/${c}.json?fields=${OFF_FIELDS}`);
      const r = d && d.status === 1 && d.product ? fromOFF({ code: c, ...d.product }) : null;
      return r ? { result: r, error: '' } : { result: null, error: 'No product with this barcode on Open Food Facts, or it has no nutrition data.' };
    } catch (e) {
      if (e.status === 404) return { result: null, error: 'No product with this barcode on Open Food Facts.' };
      return { result: null, error: 'Open Food Facts: ' + plain(e) };
    }
  }

  // ── USDA FoodData Central ────────────────────────────────────────────────
  // Foundation, SR Legacy and Survey foods report per 100 g.
  function nutrient(list, numbers, unit) {
    for (const want of numbers) {
      const hit = list.find(x => String(x.nutrientNumber) === want && (!unit || String(x.unitName || '').toUpperCase() === unit));
      if (hit && hit.value != null) return hit.value;
    }
    return null;
  }
  function fromUSDA(f) {
    const L = f.foodNutrients || [];
    // 208 = Energy; Foundation foods often only have 957/958 (Atwater energy).
    const cal = nutrient(L, ['208', '958', '957'], 'KCAL');
    const name = clean(f.description);
    if (!name || cal == null) return null;
    const type = { Foundation: 'Foundation', 'SR Legacy': 'SR Legacy', 'Survey (FNDDS)': 'Survey' }[f.dataType] || f.dataType || '';
    return {
      source: 'usda', id: 'usda:' + f.fdcId,
      name: name.charAt(0) + name.slice(1).toLowerCase(), brand: '',
      detail: type, portion: '100 g',
      cal: num(cal), p: num(nutrient(L, ['203'])), c: num(nutrient(L, ['205'])),
      f: num(nutrient(L, ['291'])), s: num(nutrient(L, ['269', '269.3'])), fat: num(nutrient(L, ['204'])),
    };
  }

  async function searchUSDA(q) {
    const key = usdaKey();
    if (!key) { const e = new Error('nokey'); e.nokey = true; throw e; }
    const types = encodeURIComponent('Foundation,SR Legacy,Survey (FNDDS)');
    const url = `${USDA}/foods/search?api_key=${encodeURIComponent(key)}&query=${encodeURIComponent(q)}&pageSize=15&dataType=${types}`;
    const d = await getJSON(url);
    return (d.foods || []).map(fromUSDA).filter(Boolean);
  }

  function plain(e) {
    if (e.status === 403 || e.status === 401) return 'the key was refused. Check it and save it again.';
    if (e.status === 429) return 'too many searches. Wait a minute and try again.';
    if (e.status >= 500) return 'the service is down right now. Try again later.';
    if (e.message === 'took too long to answer') return e.message + '.';
    return navigator.onLine === false ? 'no internet connection.' : 'could not be reached.';
  }

  // Search both at once. One failing never hides the other's results.
  async function search(query) {
    const q = clean(query);
    if (q.length < 2) return { usda: [], off: [], errors: {} };
    const [u, o] = await Promise.allSettled([searchUSDA(q), searchOFF(q)]);
    const errors = {};
    if (u.status === 'rejected') errors.usda = u.reason && u.reason.nokey ? 'nokey' : 'USDA: ' + plain(u.reason);
    if (o.status === 'rejected') errors.off = 'Open Food Facts: ' + plain(o.reason);
    return { usda: u.status === 'fulfilled' ? u.value : [], off: o.status === 'fulfilled' ? o.value : [], errors };
  }

  return { search, barcode, usdaKey, setUsdaKey, _fromOFF: fromOFF, _fromUSDA: fromUSDA };
})();
