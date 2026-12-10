const ALLOWED = "https://amrbasha96.github.io";
const MODEL = "gemini-3.5-flash-lite";
const H = () => ({
  "Access-Control-Allow-Origin": ALLOWED,
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
});
const out = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: H() });

function agreeExpiry(a, b) {
  const da = parseExpiry(a), db = parseExpiry(b);
  if (da && db) return da === db ? da : null;
  return da || db || null;
}
function expiryConfirmed(a, b) {
  const da = parseExpiry(a), db = parseExpiry(b);
  return !!(da && db && da === db);
}

function parseExpiry(raw) {
  if (typeof raw !== "string") return null;
  const m = raw.match(/(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{4})/);
  if (!m) return null;
  const d = parseInt(m[1], 10), mo = parseInt(m[2], 10), y = parseInt(m[3], 10);
  if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2000 || y > 2100) return null;
  const p = (n) => String(n).padStart(2, "0");
  return y + "-" + p(mo) + "-" + p(d);
}

async function gem(env, prompt, b64, mime) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${env.GEMINI_KEY}`;
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: b64 } }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0, maxOutputTokens: 4096 }
    })
  });
  const t = await r.text();
  if (!r.ok) throw new Error("gemini " + r.status + " " + t.slice(0, 200));
  const j = JSON.parse(t);
  const txt = j.candidates && j.candidates[0] && j.candidates[0].content.parts[0].text;
  if (!txt) throw new Error("empty answer");
  try { return JSON.parse(txt); }
  catch (e) {
    const cleaned = txt.replace(/\\(?!["\\/bfnrtu])/g, "");
    return JSON.parse(cleaned);
  }
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: H() });
    const u = new URL(req.url);
    if (req.method === "GET") return out({ ok: true, service: "asnaf-reader" });
    if (req.method !== "POST") return out({ error: "method" }, 405);
    const origin = req.headers.get("Origin") || "";
    if (origin && origin !== ALLOWED) return out({ error: "origin" }, 403);

    let body;
    try { body = await req.json(); } catch { return out({ error: "bad-json" }, 400); }
    const image = body.image || "";
    const mime = body.mime === "image/png" ? "image/png" : "image/jpeg";
    const names = Array.isArray(body.names) ? body.names.filter(x => typeof x === "string").slice(0, 500) : [];
    if (!image || image.length > 7000000) return out({ error: "image-missing-or-too-big" }, 400);

    const vocab = names.length
      ? "Existing stock list (use these spellings when the printed item is the same product, character for character):\n" +
        names.map(n => "- " + n).join("\n") + "\n"
      : "";

    const pRows =
      "This is a photo of an Egyptian pharmacy supplier invoice (STAR). It may be rotated; read it in whichever orientation is upright. " +
      "The table's columns, from the line-number column onward, are: line number; a two-digit per-line discount percentage; " +
      "the Arabic item name; quantity; the unit sale price; and a constant figure that repeats on every line. " +
      "There is a separate batch column and an expiry column printed dd/mm/yyyy. " + vocab +
      'Return ONLY JSON {"rows":[{"line":n,"name":str,"batch":str,"expiry_raw":str,"qty":n,"sale_price":n}]} ' +
      "with one object per printed line, in printed order, all of them. " +
      "expiry_raw must be the exact characters printed in that line's expiry cell, digit for digit, and an empty string '' when the cell is blank; never copy a neighbouring date and never invent one. " +
      "batch is the characters printed in the batch column for that same line.";

    const pDisc =
      "This is a photo of an Egyptian pharmacy invoice; it may be rotated, read it in whichever orientation is upright. " +
      "Columns from the line-number column onward: line number; a two-digit per-line discount percentage; the Arabic item name; " +
      "quantity; the unit sale price; and a constant figure that repeats on every line. " +
      "I need ONLY the per-line discount percentage column (between the line number and the item name), one integer per line. " +
      "Never return the constant column and never the sale price. If a cell is not clearly legible, return null for that line instead of guessing. " +
      'Return ONLY JSON {"discounts":[int or null, ...]} in line order.';

    const pTot =
      "This is a photo of an Egyptian pharmacy invoice; it may be rotated, read it in whichever orientation is upright. " +
      "The table is numbered 1 to 20 down its first column. On each numbered line the money block holds a discount " +
      "percentage and, beside or under it, the printed line total in pounds. " +
      'Return ONLY JSON {"totals":[number or null, ...], "expiries":[string, ...]} with 20 entries each, in printed line order. ' +
      "totals lists the printed line total of each line (for example 69.12, 25.20, 62.10), not the percentage and not the unit price; " +
      "use null where a total is not legible. expiries lists, for each line, the exact characters printed in that line's expiry cell " +
      "digit for digit, and an empty string where that cell is blank; never copy a neighbouring date and never invent one.";

    const attempt = async () => {
      const [a, b, c] = await Promise.all([
        gem(env, pRows, image, mime),
        gem(env, pDisc, image, mime).catch(() => ({ discounts: [] })),
        gem(env, pTot, image, mime).catch(() => ({ totals: [] }))
      ]);
      const raw = Array.isArray(c.totals) ? c.totals : [];
      const shifted = [];
      for (let off = -2; off <= 2; off++) {
        const t = (a.rows || []).map((_, i) => {
          const v = raw[i + off];
          return typeof v === "number" ? v : null;
        });
        let good = 0, seen = 0;
        (a.rows || []).forEach((r, i) => {
          const s = typeof r.sale_price === "number" ? r.sale_price : null;
          const q = typeof r.qty === "number" ? r.qty : null;
          if (s === null || q === null) return;
          seen++;
          const v = t[i];
          if (v !== null && v > 0 && v >= 0.35 * s * q && v <= 0.95 * s * q) good++;
        });
        shifted.push({ off, t, good, seen });
      }
      shifted.sort((x, y) => (y.good - x.good) || (Math.abs(x.off) - Math.abs(y.off)));
      const best = shifted[0];
      const totals = best && best.seen > 0 && best.good === best.seen ? best.t : [];
      const rows = (a.rows || []).map((r, i) => {
        const d = Array.isArray(b.discounts) && typeof b.discounts[i] === "number" ? b.discounts[i] : null;
        const sale = typeof r.sale_price === "number" ? r.sale_price : null;
        const q = typeof r.qty === "number" && r.qty > 0 ? r.qty : null;
        const printed = typeof totals[i] === "number" ? totals[i] : null;
        let cost = null, src = null;
        if (printed !== null && q !== null) { cost = Math.round((printed / q) * 100) / 100; src = "printed"; }
        // no printed total means no cost: never derive one from the discount column
        const ratio = cost !== null && sale ? cost / sale : null;
        const check = ratio === null ? true : (ratio < 0.45 || ratio > 0.85);
        return {
          name: (r.name || "").trim(),
          batch: (r.batch || "").trim(),
          expiry: parseExpiry(r.expiry_raw) || parseExpiry(Array.isArray(c.expiries) ? c.expiries[i] : ""),
          expiry_unconfirmed: !expiryConfirmed(r.expiry_raw, Array.isArray(c.expiries) ? c.expiries[i] : ""),
          qty: typeof r.qty === "number" ? r.qty : null,
          sale_price: sale,
          discount_pct: d,
          cost: check ? null : cost,
          cost_source: src,
          check: check
        };
      });
      return out({ rows: rows, count: rows.length });
    };
    try {
      return await attempt();
    } catch (e) {
      try { return await attempt(); } catch (e2) { e = e2; }
      return out({ error: "read-failed", detail: String(e.message || e).slice(0, 200) }, 502);
    }
  }
};
