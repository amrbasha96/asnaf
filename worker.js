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
  return JSON.parse(txt);
}

/* expiry cross-check: a date is only kept when the printed characters support it */
const toLatin = (s) => String(s == null ? "" : s)
  .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
  .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06F0));

function parseExpiry(text) {
  const t = toLatin(text).trim();
  if (!t) return { state: "blank" };
  const m = t.match(/(\d{1,4})\s*[\/\-\.\u066B\u066C]\s*(\d{1,2})\s*[\/\-\.\u066B\u066C]\s*(\d{1,4})/);
  if (!m) return { state: "unreadable" };
  let d = parseInt(m[1], 10), mo = parseInt(m[2], 10), y = parseInt(m[3], 10);
  if (m[1].length === 4) { y = parseInt(m[1], 10); d = parseInt(m[2], 10); mo = parseInt(m[3], 10); }
  if (y < 100) y += 2000;
  if (!(d >= 1 && d <= 31 && mo >= 1 && mo <= 12 && y >= 2000 && y <= 2100)) return { state: "unreadable" };
  const iso = y + "-" + String(mo).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  const dt = new Date(iso + "T00:00:00Z");
  if (isNaN(dt.getTime()) || dt.getUTCDate() !== d || dt.getUTCMonth() + 1 !== mo) return { state: "unreadable" };
  return { state: "ok", iso: iso };
}

function combineExpiry(a, b) {
  const r1 = parseExpiry(a), r2 = parseExpiry(b);
  if (r1.state === "blank" && r2.state === "blank") return { expiry: null, state: "blank" };
  if (r1.state === "ok" && r2.state === "ok") {
    return r1.iso === r2.iso ? { expiry: r1.iso, state: "ok" } : { expiry: null, state: "mismatch" };
  }
  if (r1.state === "unreadable" || r2.state === "unreadable") return { expiry: null, state: "unreadable" };
  return { expiry: null, state: "unconfirmed" };
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: H() });
    if (req.method === "GET") return out({ ok: true, service: "asnaf-reader" });
    if (req.method !== "POST") return out({ error: "method" }, 405);
    const origin = req.headers.get("Origin") || "";
    if (origin && origin !== ALLOWED) return out({ error: "origin" }, 403);

    let body;
    try { body = await req.json(); } catch { return out({ error: "bad-json" }, 400); }
    const image = body.image || "";
    const mime = body.mime === "image/png" ? "image/png" : "image/jpeg";
    const names = Array.isArray(body.names) ? body.names.filter((x) => typeof x === "string").slice(0, 500) : [];
    if (!image || image.length > 7000000) return out({ error: "image-missing-or-too-big" }, 400);

    const vocab = names.length
      ? "Existing stock list (use these spellings when the printed item is the same product, character for character):\n" +
        names.map((n) => "- " + n).join("\n") + "\n"
      : "";

    const pRows =
      "This is a photo of an Egyptian pharmacy supplier invoice (STAR). It may be rotated; read it in whichever orientation is upright. " +
      "Reading the table from its right-hand edge, the columns are: line number; the item-code column, " +
      "which on this supplier carries a two-digit number that is that line's margin percentage; the batch column " +
      "with the expiry printed under it as dd/mm/yyyy; the Arabic item name; the quantity; " +
      "the unit sale price; a discount column that repeats the same number on every line; " +
      "and the printed line total, a money figure for that line. " + vocab +
      'Return ONLY JSON {"rows":[{"line":n,"name":str,"batch":str,"expiry_text":str,"qty":n,"sale_price":n,"line_total":n,"margin_pct":n}]} ' +
      "with one object per printed line, in printed order, all of them. " +
      "line_total must be the money figure actually printed for that line, copied as printed; never calculate it and never copy another line's total. " +
      "margin_pct is the two-digit number printed in the item-code column on that same line; use null when you cannot read it. " +
      "Never take margin_pct from the discount column that repeats on every line. " +
      "expiry_text must be the characters actually printed in that line's expiry cell, copied exactly as printed, digits only as they appear. " +
      "If the expiry cell for that line is blank, expiry_text must be an empty string. " +
      "If the cell has marks but you cannot read the digits, write what you can see with ? for the unclear digits. " +
      "Never copy a neighbouring date into expiry_text and never write a date that is not printed in that cell. " +
      "batch is the characters printed in the batch column for that same line.";

    const pExp =
      "This is a photo of an Egyptian pharmacy invoice; it may be rotated, read it in whichever orientation is upright. " +
      "I need ONLY the expiry column, the one printed dd/mm/yyyy, one entry per printed line in line order. " +
      "For each line return the characters you actually see in that line's expiry cell, copied as printed. " +
      "Use an empty string when the cell is blank, and ? for any digit you cannot read. " +
      "Never copy a date from another line and never complete a date you cannot see. " +
      'Return ONLY JSON {"expiries":[str, ...]} with exactly one string per printed line.';

    try {
      const [a, c] = await Promise.all([
        gem(env, pRows, image, mime),
        gem(env, pExp, image, mime).catch(() => null)
      ]);
      const cross = c && Array.isArray(c.expiries) ? c.expiries : null;
      const rows = (a.rows || []).map((r, i) => {
        const sale = typeof r.sale_price === "number" ? r.sale_price : null;
        const qty = typeof r.qty === "number" ? r.qty : null;
        const total = typeof r.line_total === "number" ? r.line_total : null;
        const margin = typeof r.margin_pct === "number" ? r.margin_pct : null;
        /* what the pharmacy paid per unit: the printed line total over the printed quantity.
           The margin percentage is only a fallback for a line whose total is unreadable. */
        let cost = null;
        if (total !== null && qty !== null && qty > 0) cost = Math.round((total / qty) * 100) / 100;
        else if (margin !== null && sale !== null) cost = Math.round(sale * (1 - margin / 100) * 100) / 100;
        let ex;
        if (cross) {
          ex = combineExpiry(r.expiry_text, cross[i]);
        } else {
          const only = parseExpiry(r.expiry_text);
          ex = only.state === "ok" ? { expiry: only.iso, state: "single" }
             : only.state === "unreadable" ? { expiry: null, state: "unreadable" }
             : { expiry: null, state: "blank" };
        }
        return {
          name: (r.name || "").trim(),
          batch: (r.batch || "").trim(),
          expiry: ex.expiry,
          expiry_state: ex.state,
          expiry_text: toLatin(r.expiry_text || "").trim().slice(0, 24),
          qty: qty,
          sale_price: sale,
          line_total: total,
          margin_pct: margin,
          cost: cost
        };
      });
      return out({ rows: rows, count: rows.length, cross_checked: !!cross });
    } catch (e) {
      return out({ error: "read-failed", detail: String(e.message || e).slice(0, 200) }, 502);
    }
  }
};
