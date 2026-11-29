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
      name, brand: clean((Array.isArray(p.brands) ? p.brands : String(p.brands || '').split(','))[0] || '').replace(/^[a-z]{2}:/, ''),
      detail: clean(p.quantity), barcode: p.code || '',
      portion: liquid ? '100 ml' : '100 g',
      cal: num(cal), p: num(n.proteins_100g), c: num(n.carbohydrates_100g),
      f: num(n.fiber_100g), s: num(n.sugars_100g), fat: num(n.fat_100g),
    };
  }
  const OFF_FIELDS = 'code,product_name,generic_name,brands,quantity,nutriments';

  // Name search. The old full-text search (cgi/search.pl) is overloaded and
  // often answers 503 without CORS headers, which browsers report as "could not
  // be reached". So: find barcodes with the newer search service
  // (search.openfoodfacts.org, CORS-enabled), then read each product's
  // nutrition from the product API, which is reliable. The old search is only
  // a fallback if the new one fails.
  const OFF_SEARCH = 'https://search.openfoodfacts.org/search';
  const OFF_TOP = 10;

  function product(code) {
    return getJSON(`${OFF}/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`)
      .then(d => (d && d.status === 1 && d.product ? fromOFF({ code, ...d.product }) : null));
  }

  async function searchOFF(q) {
    let codes;
    try {
      const d = await getJSON(`${OFF_SEARCH}?q=${encodeURIComponent(q)}&page_size=${OFF_TOP + 5}&fields=code,product_name`);
      codes = [...new Set((d.hits || []).map(h => String(h.code || '')).filter(c => /^\d{6,14}$/.test(c)))].slice(0, OFF_TOP);
    } catch (e) {
      const d = await getJSON(`${OFF}/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=15&fields=${OFF_FIELDS}`);
      return (d.products || []).map(fromOFF).filter(Boolean);
    }
    if (!codes.length) return [];
    const got = await Promise.allSettled(codes.map(product));
    const ok = got.filter(g => g.status === 'fulfilled');
    if (!ok.length) throw got[0].reason; // every product read failed: report it
    return ok.map(g => g.value).filter(Boolean); // drops products with no nutrition data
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

  // ── Camera barcode scanning ──────────────────────────────────────────────
  // Uses the browser's own BarcodeDetector where it exists (Android Chrome).
  // Elsewhere (iPhone Safari) it loads ZXing from unpkg, only when the user
  // first taps Scan. The camera is stopped as soon as a code is read or the
  // scanner is closed.
  const ZXING_SRC = 'https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js';
  const ZXING_SRI = 'sha384-BzBxP10ZE72aitqj5UMmUsbKFliP/DZqA8Wq+BNNhlIJDGoEd1tpkMYXOg9+n6sB';
  const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
  let zxingLoad = null;

  function loadZXing() {
    if (window.ZXing) return Promise.resolve(window.ZXing);
    if (!zxingLoad) zxingLoad = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = ZXING_SRC; s.integrity = ZXING_SRI; s.crossOrigin = 'anonymous';
      s.onload = () => window.ZXing ? resolve(window.ZXing) : reject(new Error('scanner failed to load'));
      s.onerror = () => { zxingLoad = null; reject(new Error('scanner failed to load')); };
      document.head.appendChild(s);
    });
    return zxingLoad;
  }

  function canScan() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia); }

  async function nativeDetector() {
    if (!('BarcodeDetector' in window)) return null;
    try {
      const have = await window.BarcodeDetector.getSupportedFormats();
      const use = FORMATS.filter(f => have.includes(f));
      return use.length ? new window.BarcodeDetector({ formats: use }) : null;
    } catch (e) { return null; }
  }

  function scanError(e) {
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Camera access is blocked. Allow the camera for this site in your browser settings, or type the number instead.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No camera found on this device. Type the number instead.';
    if (n === 'NotReadableError') return 'The camera is in use by another app. Close it and try again.';
    if (e && e.message === 'scanner failed to load') return 'The scanner could not load. Check your connection, or type the number instead.';
    return 'The camera could not start. Type the number instead.';
  }

  // Starts the camera in `video` and calls onCode(digits) once, or onError(msg).
  // Returns stop() right away, so closing the scanner mid-start still works.
  function startScan(video, onCode, onError) {
    let stopped = false, stream = null, reader = null, timer = null;
    const stop = () => {
      stopped = true; clearTimeout(timer);
      try { reader && reader.reset(); } catch (e) {}
      if (stream) stream.getTracks().forEach(t => t.stop());
      if (video) video.srcObject = null;
    };
    const found = raw => {
      const d = String(raw || '').replace(/\D/g, '');
      if (stopped || ![8, 12, 13, 14].includes(d.length)) return;
      stop(); onCode(d);
    };
    (async () => {
      try {
        if (!canScan()) throw Object.assign(new Error('no camera api'), { name: 'NotFoundError' });
        const detector = await nativeDetector();
        const ZX = detector ? null : await loadZXing();
        if (stopped) return;
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
        if (stopped) return stop(); // closed while the permission prompt was up
        video.setAttribute('playsinline', ''); video.muted = true;
        if (detector) {
          video.srcObject = stream; await video.play();
          const tick = async () => {
            if (stopped) return;
            try { const r = await detector.detect(video); if (r && r[0]) return found(r[0].rawValue); } catch (e) {}
            timer = setTimeout(tick, 150);
          };
          tick();
        } else {
          const hints = new Map();
          hints.set(ZX.DecodeHintType.POSSIBLE_FORMATS, [ZX.BarcodeFormat.EAN_13, ZX.BarcodeFormat.EAN_8, ZX.BarcodeFormat.UPC_A, ZX.BarcodeFormat.UPC_E]);
          // No TRY_HARDER: in ZXing 0.21 it stops live-video reads from ever succeeding.
          reader = new ZX.BrowserMultiFormatReader(hints, 150);
          reader.timeBetweenDecodingAttempts = 100; // don't spin the CPU between frames
          reader.decodeFromStream(stream, video, res => { if (res) found(res.getText()); });
        }
      } catch (e) {
        if (stopped) return;
        stop(); onError(scanError(e));
      }
    })();
    return stop;
  }

  return { search, barcode, usdaKey, setUsdaKey, canScan, startScan, _fromOFF: fromOFF, _fromUSDA: fromUSDA };
})();
