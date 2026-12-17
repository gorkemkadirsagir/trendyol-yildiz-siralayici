(() => {
  if (window.__tysLoaded) return;
  window.__tysLoaded = true;

  const CARD_SEL = '.p-card-wrppr, [data-testid="product-card"], .product-card';
  let active = false;
  let minCount = 10;
  let timer = null;
  const data = new WeakMap(); // kart -> {avg, count}
  const pending = new WeakSet();

  // "1,2B" / "1.234" / "(345)" -> sayı
  function parseCount(text) {
    if (!text) return 0;
    const t = text.replace(/[()\s]/g, '').toLowerCase();
    const m = t.match(/([\d.,]+)(b|bin|k|m)?/);
    if (!m) return 0;
    let num = m[1];
    const suffix = m[2];
    if (suffix) {
      num = parseFloat(num.replace(',', '.'));
      if (suffix === 'm') return Math.round(num * 1000000);
      return Math.round(num * 1000);
    }
    return parseInt(num.replace(/[.,]/g, ''), 10) || 0;
  }

  function readFromCard(card) {
    let avg = null;
    let count = 0;

    // 1) Yıldız doluluk genişliği (%100 = 5 yıldız)
    const fills = card.querySelectorAll(
      '.rating-score .full, .star-w .full, [class*="rating"] [class*="full"], [class*="Rating"] [class*="full"]'
    );
    for (const el of fills) {
      const w = (el.getAttribute('style') || '').match(/width:\s*([\d.]+)%/);
      if (w) {
        avg = (parseFloat(w[1]) / 100) * 5;
        break;
      }
    }

    // 2) Metin olarak puan (örn. 4,5)
    if (avg == null) {
      const sc = card.querySelector('[class*="rating-score"], [class*="ratingScore"], [class*="rating-text"]');
      if (sc) {
        const m = sc.textContent.match(/(\d)[.,](\d)/);
        if (m) avg = parseFloat(m[1] + '.' + m[2]);
      }
    }

    // Yorum sayısı
    const cEl = card.querySelector(
      '.ratingCount, [class*="ratingCount"], [class*="rating-count"], [class*="total-review"], [class*="review-count"]'
    );
    if (cEl) count = parseCount(cEl.textContent);

    return { avg, count };
  }

  // Kartta yıldız yoksa ürün sayfasından oku
  async function readFromProductPage(card) {
    const a = card.matches('a') ? card : card.querySelector('a[href]');
    if (!a) return { avg: null, count: 0 };
    try {
      const res = await fetch(a.href, { credentials: 'omit' });
      const html = await res.text();
      const avg = html.match(/"averageRating"\s*:\s*([\d.]+)/);
      const cnt = html.match(/"totalCount"\s*:\s*(\d+)/);
      return {
        avg: avg ? parseFloat(avg[1]) : null,
        count: cnt ? parseInt(cnt[1], 10) : 0,
      };
    } catch (e) {
      return { avg: null, count: 0 };
    }
  }

  function getCards() {
    const all = Array.from(document.querySelectorAll(CARD_SEL));
    // iç içe eşleşmeleri ele
    return all.filter((c) => !all.some((o) => o !== c && o.contains(c)));
  }

  async function collect(cards) {
    const jobs = [];
    for (const card of cards) {
      let d = data.get(card);
      if (!d || d.avg == null) {
        d = readFromCard(card);
        data.set(card, d);
      }
      if (d.avg == null && !pending.has(card)) {
        pending.add(card);
        jobs.push(card);
      }
    }
    // ürün sayfasından yedek okuma (3'lü paralel)
    let i = 0;
    async function worker() {
      while (i < jobs.length) {
        const card = jobs[i++];
        data.set(card, await readFromProductPage(card));
        pending.delete(card);
      }
    }
    await Promise.all([worker(), worker(), worker()]);
  }

  function setStatus(msg) {
    const s = document.getElementById('tys-status');
    if (s) s.textContent = msg;
  }

  async function sortNow() {
    const cards = getCards();
    if (!cards.length) {
      setStatus('Ürün kartı bulunamadı.');
      return;
    }
    setStatus('Yıldızlar okunuyor…');
    await collect(cards);

    const parent = cards[0].parentElement;
    const cs = getComputedStyle(parent);
    if (cs.display !== 'flex' && cs.display !== 'grid') {
      parent.style.display = 'flex';
      parent.style.flexWrap = 'wrap';
    }

    const scored = cards.map((card) => {
      const d = data.get(card) || { avg: null, count: 0 };
      const valid = d.avg != null && d.count >= minCount;
      return { card, avg: d.avg, count: d.count, valid };
    });

    scored.sort((a, b) => {
      if (a.valid !== b.valid) return a.valid ? -1 : 1;
      if (b.avg !== a.avg) return (b.avg || 0) - (a.avg || 0);
      return b.count - a.count;
    });

    scored.forEach((s, idx) => {
      s.card.style.order = String(idx);
      if (getComputedStyle(s.card).position === 'static') s.card.style.position = 'relative';
      let badge = s.card.querySelector(':scope > .tys-badge');
      if (s.avg != null) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'tys-badge';
          s.card.appendChild(badge);
        }
        badge.textContent = '★ ' + s.avg.toFixed(1) + ' (' + s.count + ')';
      }
    });

    const ok = scored.filter((s) => s.valid).length;
    setStatus(cards.length + ' ürün sıralandı (' + ok + ' tanesi ≥' + minCount + ' yorumlu).');
  }

  function scheduleSort() {
    clearTimeout(timer);
    timer = setTimeout(sortNow, 600);
  }

  function resetOrder() {
    getCards().forEach((c) => {
      c.style.order = '';
      const b = c.querySelector(':scope > .tys-badge');
      if (b) b.remove();
    });
    setStatus('Sıralama kapalı.');
  }

  function buildPanel() {
    if (document.getElementById('tys-panel')) return;
    const p = document.createElement('div');
    p.id = 'tys-panel';
    p.innerHTML =
      '<b>★ Yıldız Sıralayıcı</b>' +
      '<label>Min. yorum sayısı <input id="tys-min" type="number" min="0" value="' + minCount + '"></label>' +
      '<button id="tys-btn">Yıldıza göre sırala</button>' +
      '<div id="tys-status">Hazır.</div>';
    document.body.appendChild(p);

    const btn = document.getElementById('tys-btn');
    btn.addEventListener('click', () => {
      active = !active;
      btn.classList.toggle('tys-on', active);
      btn.textContent = active ? 'Sıralama AÇIK (kapat)' : 'Yıldıza göre sırala';
      if (active) sortNow();
      else resetOrder();
    });
    document.getElementById('tys-min').addEventListener('change', (e) => {
      minCount = Math.max(0, parseInt(e.target.value, 10) || 0);
      if (active) sortNow();
    });
  }

  // Sonsuz kaydırma / filtre değişimi: yeni kartlar gelince tekrar sırala
  const mo = new MutationObserver((muts) => {
    if (!active) return;
    const relevant = muts.some((m) => {
      if (m.target.closest && m.target.closest('#tys-panel')) return false;
      return Array.from(m.addedNodes).some(
        (n) => n.nodeType === 1 && !n.classList.contains('tys-badge')
      );
    });
    if (relevant) scheduleSort();
  });
  mo.observe(document.body, { childList: true, subtree: true });

  buildPanel();
})();
