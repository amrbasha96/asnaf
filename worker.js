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
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: b64 } }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0, maxOutputTokens: 4096 }
      })
    });
    const t = await r.text();
    if (!r.ok) {
      /* the free tier answers 429 and 503 under load; one short retry is cheaper than
         telling him the invoice could not be read */
      if ((r.status === 429 || r.status >= 500) && attempt < 2) {
        await new Promise((res) => setTimeout(res, 800 + attempt * 1200));
        continue;
      }
      throw new Error("gemini " + r.status + " " + t.slice(0, 200));
    }
    const j = JSON.parse(t);
    const txt = j.candidates && j.candidates[0] && j.candidates[0].content.parts[0].text;
    if (!txt) throw new Error("empty answer");
    try {
      return JSON.parse(txt);
    } catch (e) {
      /* the model sometimes emits a broken escape and the whole answer is unusable;
         one more ask is cheaper than telling him the invoice could not be read */
      if (attempt === 0) { await new Promise((res) => setTimeout(res, 500)); continue; }
      throw new Error("bad-json " + String(e && e.message));
    }
  }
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

    /* second pass over magnified crops: the app cuts each line's name cell out of the
       photo and upscales it, because at the photo's own size the name column is only a
       few pixels tall and the model guesses. */
    if (body.mode === "names") {
      const strips = Array.isArray(body.strips) ? body.strips.filter((x) => typeof x === "string").slice(0, 6) : [];
      if (!strips.length) return out({ error: "no-strips" }, 400);
      const pStrip =
        "This image is a vertical stack of separate printed item names cut from one Egyptian pharmacy supplier invoice, " +
        "one product name per row, stacked from top to bottom, with a blank gap between them. " +
        "Return ONLY JSON {\"names\":[str, ...]} with exactly one entry per row, in the same order top to bottom, all of them. " +
        "Copy each name exactly as printed, character for character: do not correct its spelling, do not translate it, " +
        "do not complete a letter you cannot see, keep the word boundaries exactly as printed, and keep every number inside the name. " +
        "The text may be stretched with kashida; read the letters and ignore the stretching. Use ? for a letter you cannot read.";
      try {
        const got = await Promise.all(strips.map((s) => gem(env, pStrip, s, "image/png").catch(() => null)));
        return out({ strips: got.map((g) => (g && Array.isArray(g.names) ? g.names : null)) });
      } catch (e) {
        return out({ error: "names-failed", detail: String(e.message || e).slice(0, 200) }, 502);
      }
    }

    /* a second, narrower read: the same photo asked only for the item names. The full
       read has eight fields per line and the names suffer; asked on their own they come
       back much closer to the printed page. */
    if (body.mode === "names-only") {
      const img = body.image || "";
      if (!img) return out({ error: "image-missing" }, 400);
      const pn =
        "This is a photo of an Egyptian pharmacy supplier invoice. It may be rotated; read it in whichever orientation is upright. " +
        "I need ONLY the Arabic item name column: one entry for every printed line, in printed order, all of them. " +
        "Copy each name exactly as printed, character for character: do not correct its spelling, do not translate it, " +
        "do not complete a letter you cannot see, keep the word boundaries exactly as printed, and keep every number inside the name. " +
        "The text may be stretched with kashida; read the letters and ignore the stretching. " +
        "Use ? for a letter you cannot read. " +
        'Return ONLY JSON {"names":[{"line":n,"name":str}]} with one object per printed line, where line is the printed line number.';
      try {
        const r = await gem(env, pn, img, body.mime === "image/png" ? "image/png" : "image/jpeg");
        const list = Array.isArray(r.names) ? r.names : [];
        return out({ names: list.map((x, i) => ({ line: typeof x.line === "number" ? x.line : i + 1, name: String(x.name == null ? "" : x.name) })) });
      } catch (e) {
        return out({ error: "names-failed", detail: String(e.message || e).slice(0, 200) }, 502);
      }
    }

    const image = body.image || "";
    const mime = body.mime === "image/png" ? "image/png" : "image/jpeg";
    const names = Array.isArray(body.names) ? body.names.filter((x) => typeof x === "string").slice(0, 500) : [];
    if (!image || image.length > 7000000) return out({ error: "image-missing-or-too-big" }, 400);

    const vocab = names.length
      ? "Existing stock list (use these spellings when the printed item is the same product, character for character):\n" +
        names.map((n) => "- " + n).join("\n") + "\n"
      : "";

    /* same product spelled two ways: drop the marks, unify the letter shapes, keep the
       spaces, so a split word still counts as a different reading */
    const normName = (s) => toLatin(s)
      .replace(/[\u064B-\u065F\u0670\u0640\u06D6-\u06ED]/g, "")
      .replace(/[\u0622\u0623\u0625\u0671]/g, "\u0627")
      .replace(/\u0649/g, "\u064A")
      .replace(/\u0629/g, "\u0647")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

    /* the numbers inside a name are the strength and the pack size: ٥٠ مجم is not ٢٠ مجم */
    const digitsOf = (s) => toLatin(s).replace(/[^0-9]/g, "");

    const vocabNorm = new Map();
    names.forEach((n) => {
      const k = normName(n);
      if (k && !vocabNorm.has(k)) vocabNorm.set(k, n);
    });

    const pRows =
      "This is a photo of an Egyptian pharmacy supplier invoice (STAR). It may be rotated; read it in whichever orientation is upright. " +
      "Reading each printed line from the line-number column onward, the columns are: the line number; " +
      "a two-digit number in the item-code column that is that line's margin percentage; the batch column, " +
      "with the expiry printed under it as dd/mm/yyyy; the Arabic item name; the quantity; " +
      "the unit sale price; and the printed line total for that line. " +
      "One column repeats the same money figure on every line (a supplier discount); that repeating figure " +
      "is never the unit sale price and never the line total. The unit sale price and the line total both " +
      "change from line to line. " + vocab +
      'Return ONLY JSON {"rotate":n,"table_box":[ymin,xmin,ymax,xmax],"name_band":[start,end],"rows":[{"line":n,"name":str,"batch":str,"expiry_text":str,"qty":n,"sale_price":n,"line_total":n,"margin_pct":n,"ny":n}]} ' +
      "with one object per printed line, in printed order, all of them. " +
      "rotate is the clockwise rotation in degrees, 0, 90, 180 or 270, that makes this table upright. " +
      "table_box is four integers 0 to 1000 in the image's own coordinates, 0,0 at its top-left as it is, " +
      "around the whole printed table including its header and its last line. " +
      "name_band is two integers 0 to 1000 measured across the upright table's width, left to right, " +
      "marking where the item-name column starts and where it ends. " +
      "ny is, for each row, the vertical centre of that line's item name as an integer 0 to 1000 " +
      "measured down the upright table from its top edge to its bottom edge. " +
      "line_total must be the money figure actually printed for that line, copied as printed; never calculate it and never copy another line's total. " +
      "sale_price must be the unit sale price printed on that same line, never the figure that repeats on every line. " +
      "name must be the Arabic item name printed in that line's name cell, copied character for character: keep the word order, " +
      "keep every number inside the name, and never substitute a similar product or a name from another line. " +
      "The name may be printed with stretched (kashida) letters: read the letters themselves and keep the word boundaries exactly as printed, " +
      "never split one printed word into two and never join two printed words into one. " +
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
      'Return ONLY JSON {"expiries":[{"line":n,"expiry_text":str}]} with one object per printed line, in printed order, all of them, ' +
      "where line is the printed line number of that row.";

    const pName =
      "This is a photo of an Egyptian pharmacy invoice; it may be rotated, read it in whichever orientation is upright. " +
      "I need ONLY the Arabic item name column, one entry per printed line. " +
      "Copy each name exactly as printed, character for character: do not correct its spelling, do not translate it, " +
      "do not complete a letter you cannot see, and keep the word boundaries exactly as printed. " +
      "The text may be stretched with kashida; read the letters and ignore the stretching. " +
      "Never split one printed word into two, never join two printed words into one, and never write a name from another line. " +
      "Use ? for a letter you cannot read. " +
      'Return ONLY JSON {"names":[{"line":n,"name":str}]} with one object per printed line, in printed order, all of them, ' +
      "where line is the printed line number of that row.";

    try {
      const [a, c, nm] = await Promise.all([
        gem(env, pRows, image, mime),
        gem(env, pExp, image, mime).catch(() => null),
        gem(env, pName, image, mime).catch(() => null)
      ]);
      const rowsA = a.rows || [];
      /* the second read is matched to the rows by the printed line number, so a dropped
         cell cannot shift every date after it */
      const byLine = new Map();
      if (c && Array.isArray(c.expiries)) {
        c.expiries.forEach((e, i) => {
          if (e === null || e === undefined) return;
          const ln = typeof e === "object" ? Number(e.line) : i + 1;
          const txt = typeof e === "object" ? e.expiry_text : e;
          if (Number.isFinite(ln) && !byLine.has(ln)) byLine.set(ln, txt == null ? "" : String(txt));
        });
      }
      const namesByLine = new Map();
      if (nm && Array.isArray(nm.names)) {
        nm.names.forEach((e, i) => {
          if (!e || typeof e !== "object") return;
          const ln = Number(e.line);
          if (Number.isFinite(ln) && !namesByLine.has(ln)) namesByLine.set(ln, String(e.name == null ? "" : e.name));
        });
      }
      const rows = rowsA.map((r, i) => {
        const sale = typeof r.sale_price === "number" ? r.sale_price : null;
        const qty = typeof r.qty === "number" ? r.qty : null;
        const total = typeof r.line_total === "number" ? r.line_total : null;
        const margin = typeof r.margin_pct === "number" ? r.margin_pct : null;
        /* what the pharmacy paid per unit: the printed line total over the printed quantity.
           The margin percentage is only a fallback for a line whose total is unreadable. */
        /* the two printed numbers must agree: line total / qty is the same money as
           sale price less the margin percentage. When they disagree the model misread one
           of them, so the row is flagged for the counter instead of storing a wrong cost. */
        const derived = margin !== null && sale !== null ? Math.round(sale * (1 - margin / 100) * 100) / 100 : null;
        /* the printed numbers have to reconcile with each other: line total = sale x qty x (1 - margin).
           Solving for the sale price and comparing catches a misread of any one of them, including a
           column shift that puts the line total or the repeating discount where the sale price belongs. */
        const saleFromTotal = total !== null && qty !== null && qty > 0 && margin !== null && margin > 0 && margin < 100
          ? Math.round((total / (qty * (1 - margin / 100))) * 100) / 100
          : null;
        let cost = null;
        let costState = "none";
        if (total !== null && qty !== null && qty > 0) {
          const fromTotal = Math.round((total / qty) * 100) / 100;
          const agrees = derived === null || Math.abs(derived - fromTotal) <= 0.011;
          const saleAgrees = saleFromTotal === null || sale === null || Math.abs(saleFromTotal - sale) <= 0.02;
          if (agrees && saleAgrees) { cost = fromTotal; costState = "total"; }
          else costState = "disagree";
        } else if (derived !== null) {
          cost = derived;
          costState = "margin";
        }
        let ex;
        const crossText = byLine.has(i + 1) ? byLine.get(i + 1) : null;
        if (crossText !== null) {
          ex = combineExpiry(r.expiry_text, crossText);
        } else {
          const only = parseExpiry(r.expiry_text);
          ex = only.state === "ok" ? { expiry: only.iso, state: "single" }
             : only.state === "unreadable" ? { expiry: null, state: "unreadable" }
             : { expiry: null, state: "blank" };
        }
        /* the name is read twice. When the two reads agree, or one of them is exactly a product
           already in stock, the row is trusted; otherwise it is flagged instead of quietly
           storing a name the reader was not sure of. A disagreement in the numbers inside the
           name is never resolved by the stock list: a different strength or pack size is a
           different product, so that row is always flagged. */
        const nameA = (r.name || "").trim();
        const nameB = namesByLine.has(i + 1) ? namesByLine.get(i + 1).trim() : "";
        let name = nameA;
        let nameState = "single";
        if (nameB) {
          const kA = normName(nameA);
          const kB = normName(nameB);
          const dA = digitsOf(nameA);
          const dB = digitsOf(nameB);
          if (kA && kA === kB) nameState = "ok";
          else if (dA && dB && dA !== dB) nameState = "digits";
          else if (vocabNorm.has(kA)) { name = vocabNorm.get(kA); nameState = "ok"; }
          else if (vocabNorm.has(kB)) { name = vocabNorm.get(kB); nameState = "ok"; }
          else nameState = "mismatch";
        }
        return {
          line: typeof r.line === "number" ? r.line : i + 1,
          name: name,
          batch: (r.batch || "").trim(),
          expiry: ex.expiry,
          expiry_state: ex.state,
          expiry_text: toLatin(r.expiry_text || "").trim().slice(0, 24),
          name_state: nameState,
          ny: typeof r.ny === "number" ? r.ny : null,
          table: a.table_box && a.table_box.length === 4 ? { rotate: Number(a.rotate) || 0, box: a.table_box.map((v) => Number(v)), band: Array.isArray(a.name_band) && a.name_band.length === 2 ? a.name_band.map((v) => Number(v)) : null } : null,
          qty: qty,
          sale_price: sale,
          line_total: total,
          margin_pct: margin,
          cost: cost,
          cost_state: costState,
          check: costState === "disagree" || cost === null || nameState === "mismatch" || nameState === "digits"
        };
      });
      return out({ rows: rows, count: rows.length, cross_checked: byLine.size > 0 });
    } catch (e) {
      return out({ error: "read-failed", detail: String(e.message || e).slice(0, 200) }, 502);
    }
  }
};
