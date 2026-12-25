// ===== KitchenOracle (QSR Order Rush Predictor): all logic runs in the browser =====
let PERIODS = ["Breakfast", "Lunch", "Evening", "Dinner"];   // replaced by the periods found in the data
const PERIOD_ORDER = ["Breakfast", "Lunch", "Snacks", "Evening", "Dinner", "Late Night"];
const TEST_DAYS = 60;               // last 60 days of orders = test data (never used for learning)
const FLAGS = ["holiday", "festival", "local_event", "promotion"];
const FLAG_NAMES = { holiday: "holiday", festival: "festival", local_event: "local event", promotion: "promotion" };
let SAFETY = 0.5, CUR = null, CUR_ITEM = null;  // extra buffer above the prediction (0 = exact prediction)
let DATA = null, MODEL_ALL = null, MODEL_TEST = null, TEST_START = null, charts = {};

// ---------- 1. Read CSV files ----------
// Understands commas, semicolons or tabs, and "quoted, text".
function parseCSV(text) {
  text = text.replace(/^\ufeff/, "").trim();
  const first = text.split(/\r?\n/, 1)[0];
  const sep = [",", ";", "\t"].map(c => [first.split(c).length, c]).sort((a, b) => b[0] - a[0])[0][1];
  let rows;
  if (!text.includes('"')) rows = text.split(/\r\n|\n|\r/).map(l => l.split(sep)); // fast path
  else {
    rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else if (c === '"' && !cell.trim()) { q = true; cell = ""; }
      else if (c === sep) { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += c;
    }
    row.push(cell); rows.push(row);
  }
  const head = rows[0].map(h => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  const out = rows.slice(1).filter(r => r.some(c => c.trim())).map(r => {
    const o = {}; head.forEach((h, i) => o[h] = (r[i] || "").trim()); return o;
  });
  out.columns = head;
  return out;
}

// ---------- 1b. Check the files before using them ----------
const MIN_DAYS = 14, MIN_PROOF_DAYS = 56;   // fewer days than this = refuse / no proof section
const COLS = { // our name: other names we accept
  date: ["order_date", "day_date"], time_period: ["period", "meal_period", "meal"], menu_item: ["item", "item_name", "product", "dish"],
  item_category: ["category"], order_channel: ["channel"], time: ["order_time"], quantity_ordered: ["quantity", "qty"],
  quantity_prepared: ["prepared", "prepared_quantity", "prepared_qty"], quantity_sold: ["sold", "sold_quantity"], unsold_quantity: ["unsold", "quantity_unsold", "wasted"],
};
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
// Names from a file are shown on the page, so characters that could act as page code are swapped for harmless ones.
const safeText = v => v.replace(/</g, "‹").replace(/>/g, "›").replace(/["`]/g, "'").replace(/\|/g, "/").replace(/\s+/g, " ").trim();
const toNum = v => v === undefined || v === "" ? NaN : Number(String(v).replace(/,/g, ""));
const isoDate = (y, m, d) => { y = +y; m = +m; d = +d; if (y < 100) y += 2000;
  const t = new Date(Date.UTC(y, m - 1, d));
  return y > 1990 && y < 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null; };
const SLASHED = /^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4}|\d{2})(?=$|[ T])/;

function readDate(v, monthFirst) {
  let m;
  if ((m = v.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?=$|[ T])/))) return isoDate(m[1], m[2], m[3]);
  if ((m = v.match(SLASHED))) return monthFirst ? isoDate(m[3], m[1], m[2]) : isoDate(m[3], m[2], m[1]);
  if ((m = v.match(/^(\d{1,2})[- ]([A-Za-z]{3})[a-z]*[- ,]+(\d{4}|\d{2})$/))) return isoDate(m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, m[1]);
  return null;
}

// Returns clean rows + notes for the user, or throws an Error with a plain message.
function checkFiles(orders, prep, cal) {
  const notes = [], files = [["orders", orders, ["date", "time_period", "menu_item"]],
    ["menu_preparation", prep, ["date", "time_period", "menu_item", "quantity_prepared"]], ["calendar", cal, ["date"]]];
  let dayFirst = false, monthFirst = false, slashed = false;
  files.forEach(([name, rows, need]) => {
    const have = new Set(rows.columns);
    const rename = Object.entries(COLS).filter(([k]) => !have.has(k)).map(([k, alt]) => [k, alt.find(a => have.has(a))]).filter(x => x[1]);
    rename.forEach(([k]) => have.add(k));
    const missing = need.filter(c => !have.has(c));
    if (missing.length) throw new Error(`The ${name} file is missing the column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. It has: ${rows.columns.map(safeText).filter(Boolean).join(", ") || "nothing"}. Did you choose the right file?`);
    if (!rows.length) throw new Error(`The ${name} file has column names but no rows of data.`);
    rows.forEach(r => {
      rename.forEach(([k, a]) => r[k] = r[a]);
      const m = r.date.match(SLASHED); if (!m) return;
      slashed = true; if (+m[1] > 12) dayFirst = true; if (+m[2] > 12) monthFirst = true;
    });
  });
  if (dayFirst && monthFirst) throw new Error("Some dates look like day-month-year and others like month-day-year. Please use one style in all files, for example 2026-12-25.");
  if (slashed) notes.push(`Dates were read as ${monthFirst ? "month-day-year" : "day-month-year"}.`);

  const clean = files.map(([name, rows, need]) => {
    const seen = new Map(); let badDate = 0, badOther = 0, sample = "";
    const good = rows.filter(r => {
      let d = seen.get(r.date);
      if (d === undefined) seen.set(r.date, d = readDate(r.date, monthFirst));
      if (!d) { badDate++; sample = sample || r.date; return false; }
      r.date = d;
      for (const k in r) if (k !== "date" && r[k]) r[k] = safeText(r[k]);
      if (name === "calendar") return true;
      let ok = r.time_period && r.menu_item;
      if (name === "orders" && r.quantity_ordered !== undefined) { r.quantity_ordered = toNum(r.quantity_ordered); ok = ok && r.quantity_ordered >= 0; }
      if (name === "menu_preparation") {
        r.quantity_prepared = toNum(r.quantity_prepared); ok = ok && r.quantity_prepared >= 0;
        const sold = toNum(r.quantity_sold), left = toNum(r.unsold_quantity);
        r.quantity_sold = sold; r.unsold_quantity = left >= 0 ? left : sold >= 0 ? Math.max(r.quantity_prepared - sold, 0) : null; // null = work it out from orders
      }
      if (!ok) badOther++;
      return ok;
    });
    const bad = badDate + badOther;
    if (bad > rows.length * 0.2) throw new Error(badDate >= badOther
      ? `Most or many dates in the ${name} file could not be read (for example "${safeText(sample) || "empty"}"). Please use a style like 2026-12-25.`
      : `Many rows in the ${name} file have an empty name or a wrong number (${bad.toLocaleString()} of ${rows.length.toLocaleString()}). Please check the file.`);
    if (bad) notes.push(`${bad.toLocaleString()} unreadable row${bad > 1 ? "s" : ""} in ${name} skipped.`);
    return good;
  });
  const days = new Set(clean[0].map(r => r.date));
  if (days.size < MIN_DAYS) throw new Error(`The orders file covers only ${days.size} day${days.size === 1 ? "" : "s"}. At least ${MIN_DAYS} days are needed, and a few months works much better.`);
  if (!clean[0].some(r => r.quantity_ordered === undefined || r.quantity_ordered > 0)) throw new Error("Every quantity in the orders file is zero.");
  const items = new Set(clean[0].map(r => r.menu_item)), prepItems = new Set(clean[1].map(r => r.menu_item));
  if (![...items].some(i => prepItems.has(i))) throw new Error("No menu item has the same name in the orders file and the menu_preparation file. The names must match exactly.");
  if (!clean[1].some(r => days.has(r.date))) throw new Error("The orders file and the menu_preparation file have no dates in common.");
  if (days.size < MIN_PROOF_DAYS) notes.push(`Only ${days.size} days of orders, so treat the predictions as rough.`);
  return { rows: clean, notes };
}

function buildData(ordersRows, prepRows, calRows) {
  const cal = {}, demand = {}, prep = {}, items = {}, prepTime = {}, channel = {}, slots = {}, periodSet = new Set();
  const on = v => v !== undefined && !["", "none", "0", "no", "false", "n", "na", "n/a", "-"].includes(String(v).toLowerCase());
  const dayName = d => new Date(d + "T12:00:00").toLocaleString("en", { weekday: "long" });
  // Calendar: works with one row per date OR one row per 15-minute slot (we keep one row per date)
  calRows.forEach(r => {
    if (cal[r.date]) return;
    const weekend = r.is_weekend ? on(r.is_weekend) : r.day_type ? r.day_type.toLowerCase() === "weekend" : ["Saturday", "Sunday"].includes(dayName(r.date));
    let promo = null;
    if (r.promotion_active !== undefined) promo = on(r.promotion_active) ? "ALL" : null;
    else if (on(r.promotion)) promo = r.promotion;
    cal[r.date] = {
      day_of_week: r.day_of_week || dayName(r.date), dayType: weekend ? "Weekend" : "Weekday",
      holiday: r.is_holiday !== undefined ? (on(r.is_holiday) ? "Holiday" : null) : (on(r.holiday) ? r.holiday : null),
      festival: on(r.festival) ? r.festival : null,
      local_event: on(r.local_event) ? (r.local_event === "1" ? "Local event" : r.local_event) : null,
      promotion: promo,
    };
  });
  ordersRows.forEach(r => {
    const q = Number(r.quantity_ordered ?? r.quantity ?? 1) || 0, p = r.time_period;
    const k = r.date + "|" + p + "|" + r.menu_item;
    demand[k] = (demand[k] || 0) + q;
    items[r.menu_item] = r.item_category || "Other"; periodSet.add(p);
    const ch = (channel[p] = channel[p] || {});
    if (r.order_channel) ch[r.order_channel] = (ch[r.order_channel] || 0) + q;
    if (/^\d{1,2}:\d{2}/.test(r.time || "")) { // busiest half-hour inside each period
      const [hh, mm] = r.time.split(":"), slot = hh.padStart(2, "0") + (Number(mm) < 30 ? ":00" : ":30");
      const sp = (slots[p] = slots[p] || {}); sp[slot] = (sp[slot] || 0) + q;
    }
  });
  prepRows.forEach(r => {
    const k = r.date + "|" + r.time_period + "|" + r.menu_item, made = +r.quantity_prepared;
    prep[k] = { prepared: made, unsold: r.unsold_quantity ?? Math.max(made - (demand[k] || 0), 0) };
    const pt = r.preparation_time_minutes ?? r.preparation_time_min;
    if (toNum(pt) > 0) prepTime[r.menu_item] = toNum(pt);
  });
  const orderDates = [...new Set(ordersRows.map(r => r.date))].sort();
  const periods = [...periodSet].filter(p => p && p !== "Closed")
    .sort((x, y) => (PERIOD_ORDER.indexOf(x) + 99) % 99 - (PERIOD_ORDER.indexOf(y) + 99) % 99);
  return { cal, demand, prep, items: Object.keys(items), cat: items, prepTime, channel, slots, periods, orderDates };
}

// Which special things are true for this date/item?
function flagsFor(date, item, cal) {
  const c = cal[date];
  if (!c) { // date not in calendar (e.g. the future): weekday/weekend from the date + built-in important dates
    const dow = new Date(date + "T12:00:00").getDay(), sp = specialDay(date);
    return { dayType: dow === 0 || dow === 6 ? "Weekend" : "Weekday",
      holiday: sp && (sp.type === "holiday" || sp.type === "festival") ? sp.name : null,
      festival: sp && sp.type === "festival" ? sp.name : null, local_event: null, promotion: null };
  }
  return {
    dayType: c.dayType, holiday: c.holiday, festival: c.festival, local_event: c.local_event,
    promotion: c.promotion === "ALL" ? "promotion running" : c.promotion && c.promotion === item ? "promotion on " + item : null,
  };
}
// ---------- Built-in calendar of important dates (used for dates after the calendar file ends) ----------
// Same rules as the sample data's calendar: Republic Day, Independence Day, Christmas = holiday; Diwali, Holi = holiday + festival.
const FIXED_DAYS = {
  "01-26": ["Republic Day", "holiday", "🇮🇳"], "08-15": ["Independence Day", "holiday", "🇮🇳"], "12-25": ["Christmas", "holiday", "🎄"],
  "01-01": ["New Year's Day", "info", "🎉"], "02-14": ["Valentine's Day", "info", "❤️"], "10-02": ["Gandhi Jayanti", "info", "🕊️"],
  "12-24": ["Christmas Eve", "info", "🎄"], "12-31": ["New Year's Eve", "info", "🎆"],
};
const MOVING_DAYS = { // these festivals follow the lunar calendar, so the date changes every year
  Diwali: ["2024-10-31", "2024-11-01", "2025-10-20", "2026-11-08", "2027-10-29", "2028-10-17", "2029-11-05", "2030-10-26"],
  Holi: ["2024-03-25", "2025-03-14", "2026-03-04", "2027-03-22", "2028-03-11", "2029-03-01", "2030-03-20"],
};
const EMOJI = { Diwali: "🪔", Holi: "🎨" };
function specialDay(date) {
  for (const name in MOVING_DAYS) if (MOVING_DAYS[name].includes(date)) return { name, type: "festival", emoji: EMOJI[name] };
  const f = FIXED_DAYS[date.slice(5)];
  return f ? { name: f[0], type: f[1], emoji: f[2] } : null;
}
// What is special about a date? (calendar file first, then the built-in list)
function describeDay(date) {
  const c = DATA?.cal[date], sp = specialDay(date), parts = [];
  if (c) {
    if (c.festival) parts.push((EMOJI[c.festival] || "🎉") + " " + c.festival + (c.holiday ? " (festival + holiday)" : " (festival)"));
    else if (c.holiday) parts.push(sp && sp.type === "holiday" ? sp.emoji + " " + sp.name : "🏖️ " + (c.holiday === "Holiday" ? "Public holiday" : c.holiday));
    if (c.local_event) parts.push("🏟️ " + (c.local_event === "Local event" ? "Local event in the area" : "Local event: " + c.local_event));
    if (c.promotion) parts.push("🏷️ Promotion running");
    if (!parts.length && sp && sp.type === "info") parts.push(sp.emoji + " " + sp.name + " (no boost added)");
  } else if (sp) {
    parts.push(sp.emoji + " " + sp.name + (sp.type === "festival" ? " (festival + holiday)" : sp.type === "holiday" ? " (public holiday)" : " (no boost added: use what-if if you expect a rush)"));
  }
  return parts.join(" · ");
}
const isPlain = f => !f.holiday && !f.festival && !f.local_event && !f.promotion;

// ---------- 2. Train: learn "normal" demand + boosters ----------
function stats(arr) {
  if (!arr.length) return { mean: 0, sd: 0, n: 0 };
  const s = [...arr].sort((a, b) => a - b), med = s[Math.floor(s.length / 2)];
  // ignore unusual one-off spikes/drops (far away from the typical value)
  const gap = Math.max(0.6 * med, 3 * Math.sqrt(med) + 2);
  const clean = arr.filter(v => Math.abs(v - med) <= gap);
  const use = clean.length ? clean : arr;
  const mean = use.reduce((a, b) => a + b, 0) / use.length;
  const sd = Math.sqrt(use.reduce((a, b) => a + (b - mean) ** 2, 0) / use.length);
  return { mean, sd, n: use.length };
}

function train(D, trainDates) {
  const base = {}, staffPlan = {}, ratios = {};
  // base[item|period|dayType] from ordinary days only
  const buckets = {}, planB = {};
  trainDates.forEach(date => PERIODS.forEach(p => D.items.forEach(it => {
    const k = date + "|" + p + "|" + it, f = flagsFor(date, it, D.cal), q = D.demand[k] || 0;
    const bk = it + "|" + p + "|" + f.dayType;
    if (isPlain(f)) (buckets[bk] = buckets[bk] || []).push(q);
    if (D.prep[k]) (planB[bk] = planB[bk] || []).push(D.prep[k].prepared);
  })));
  for (const k in buckets) base[k] = stats(buckets[k]);
  for (const k in planB) staffPlan[k] = planB[k].reduce((a, b) => a + b, 0) / planB[k].length;

  // boosters: how much higher is demand on special days compared to normal? (per time period)
  trainDates.forEach(date => PERIODS.forEach(p => D.items.forEach(it => {
    const f = flagsFor(date, it, D.cal), b = base[it + "|" + p + "|" + f.dayType];
    if (!b || b.mean < 1) return;
    const r = (D.demand[date + "|" + p + "|" + it] || 0) / b.mean;
    // days with 2+ special things together (e.g. Diwali = holiday + festival): learn the combination as one booster
    const act = FLAGS.filter(fl => f[fl]);
    if (act.length >= 2) ["combo:" + act.join("+") + "|" + p + "|" + D.cat[it], "combo:" + act.join("+") + "|" + p, "combo:" + act.join("+")]
      .forEach(key => (ratios[key] = ratios[key] || []).push(r));
    FLAGS.forEach(fl => {
      // only learn from days where this is the ONLY special thing, so effects don't mix
      if (f[fl] && FLAGS.every(o => o === fl || !f[o])) {
        const cat = D.cat[it];
        // learn at 3 levels: (type,period,category) -> (type,period) -> (type)
        [fl + "|" + p + "|" + cat, fl + "|" + p, fl].forEach(key => (ratios[key] = ratios[key] || []).push(r));
      }
    });
  })));
  const factor = {};
  for (const k in ratios) if (ratios[k].length >= 3) factor[k] = ratios[k].reduce((a, b) => a + b, 0) / ratios[k].length;

  // season: some months are busier/quieter than average (learned from ordinary days)
  const mAct = {}, mExp = {};
  trainDates.forEach(date => {
    const f = flagsFor(date, "", D.cal); if (!isPlain(f)) return;
    const mo = date.slice(5, 7);
    PERIODS.forEach(p => D.items.forEach(it => {
      mAct[mo] = (mAct[mo] || 0) + (D.demand[date + "|" + p + "|" + it] || 0);
      mExp[mo] = (mExp[mo] || 0) + (base[it + "|" + p + "|" + f.dayType]?.mean || 0);
    }));
  });
  const month = {};
  for (const mo in mAct) if (mExp[mo]) month[mo] = mAct[mo] / mExp[mo];

  // wastage history per item
  const waste = {};
  trainDates.forEach(date => PERIODS.forEach(p => D.items.forEach(it => {
    const pr = D.prep[date + "|" + p + "|" + it]; if (!pr) return;
    const w = (waste[it] = waste[it] || { prepared: 0, unsold: 0, byP: {} });
    w.prepared += pr.prepared; w.unsold += pr.unsold;
    const bp = (w.byP[p] = w.byP[p] || { prepared: 0, unsold: 0 }); bp.prepared += pr.prepared; bp.unsold += pr.unsold;
  })));

  // history of total orders per period (to decide low / normal / high)
  const totals = [];
  trainDates.forEach(date => PERIODS.forEach(p => {
    totals.push(D.items.reduce((s, it) => s + (D.demand[date + "|" + p + "|" + it] || 0), 0));
  }));
  totals.sort((a, b) => a - b);
  const pct = q => totals[Math.floor(q * (totals.length - 1))];
  // "most wasted" = the worst 25% of items by waste rate (relative, so it works for any restaurant)
  const rates = Object.values(waste).map(w => w.prepared ? w.unsold / w.prepared : 0).sort((a, b) => a - b);
  const wasteCut = rates.length ? rates[Math.floor(0.75 * (rates.length - 1))] : 1;
  const wasteAvg = rates.reduce((a, b) => a + b, 0) / (rates.length || 1);
  return { base, staffPlan, factor, month, waste, wasteCut, wasteAvg, lowCut: pct(0.33), highCut: pct(0.75) };
}

// ---------- 3. Predict one time period ----------
const normCdf = z => { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp(-z * z / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; };
const normPdf = z => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);

function wasteRate(M, it) { const w = M.waste[it]; return w && w.prepared ? w.unsold / w.prepared : 0; }

// Which boosters fit these special things? Uses the biggest combination seen in history, then the rest one by one.
function boostersFor(M, act, period, cat) {
  const look = key => M.factor[key + "|" + period + "|" + cat] ?? M.factor[key + "|" + period] ?? M.factor[key];
  const learned = Object.keys(M.factor).filter(k => k.startsWith("combo:") && !k.includes("|")).map(k => ({ key: k, flags: k.slice(6).split("+") }));
  const out = []; let left = [...act];
  learned.filter(c => c.flags.every(x => act.includes(x))).sort((a, b) => b.flags.length - a.flags.length).forEach(c => {
    if (!c.flags.every(x => left.includes(x))) return;
    out.push({ flags: c.flags, fac: look(c.key) }); left = left.filter(x => !c.flags.includes(x));
  });
  left.forEach(fl => {
    let fac = look(fl), from = "";
    if (fac === undefined) { // never seen alone (e.g. festivals that are always holidays too): use the smallest combination that has it
      const c = learned.filter(x => x.flags.includes(fl) && x.flags.every(y => y === fl || !act.includes(y))).sort((a, b) => a.flags.length - b.flags.length)[0];
      if (c) { fac = look(c.key); from = c.flags.map(x => FLAG_NAMES[x]).join(" + "); }
    }
    out.push({ flags: [fl], fac, from }); // fac undefined = nothing in history to learn from
  });
  return out;
}

function predict(M, D, date, period, W = {}) {
  // skip items that are never sold in this period (for example a lunch dish at breakfast)
  const dt = flagsFor(date, "", D.cal).dayType, sold = D.items.filter(it => M.base[it + "|" + period + "|" + dt]?.mean > 0);
  const rows = sold.map(it => {
    const f = flagsFor(date, it, D.cal);
    if (W.holiday && !f.holiday) f.holiday = "what-if";
    if (W.festival && !f.festival) f.festival = "what-if";
    if (W.event && !f.local_event) f.local_event = "what-if";
    if (W.promo === it || W.promo === "ALL") f.promotion = "what-if";
    const b = M.base[it + "|" + period + "|" + f.dayType] || { mean: 0, sd: 0 };
    let mult = 1; const why = [`usual ${f.dayType.toLowerCase()} ${period.toLowerCase()} ≈ ${Math.round(b.mean)}`];
    boostersFor(M, FLAGS.filter(fl => f[fl]), period, D.cat[it]).forEach(({ flags, fac, from }) => {
      const name = flags.map(x => FLAG_NAMES[x]).join(" + ") + (flags.length > 1 ? " together" : "");
      const src = [...new Set(flags.map(x => f[x]))].filter((v, i, a) => v !== "what-if" || a.length === 1).join(", ") + (from ? `, learned from ${from} days` : "");
      if (fac === undefined) { why.push(`${name}: no past days to learn from, so no change`); return; }
      mult *= fac;
      if (Math.abs(fac - 1) >= 0.03) why.push(`${fac > 1 ? "+" : ""}${Math.round((fac - 1) * 100)}% ${name} (${src})`);
    });
    const mf = M.month[date.slice(5, 7)] || 1;
    if (Math.abs(mf - 1) >= 0.04) { mult *= mf; why.push(`${mf > 1 ? "+" : ""}${Math.round((mf - 1) * 100)}% season (${new Date(date + "T12:00:00").toLocaleString("en", { month: "long" })})`); }
    if (W.extra) { mult *= 1 + W.extra / 100; why.push(`${W.extra > 0 ? "+" : ""}${W.extra}% what-if extra demand`); }
    const pred = b.mean * mult, sd = Math.max(b.sd * mult, 1 + 0.08 * pred);
    const wr = wasteRate(M, it), k = SAFETY;   // safety buffer (how many "standard deviations" extra)
    const prepQty = pred > 0 ? Math.ceil(pred + k * sd) : 0;
    const z = (prepQty - pred) / sd;
    const shortRisk = pred > 0 ? 1 - normCdf(z) : 0;                         // chance demand is more than we prepare
    const expWaste = pred > 0 ? (prepQty - pred) * normCdf(z) + sd * normPdf(z) : 0; // expected leftover units
    const staff = Math.round(M.staffPlan[it + "|" + period + "|" + f.dayType] || 0);
    return { item: it, pred, sd, base: b.mean, baseSd: b.sd, prepQty, shortRisk, expWaste, staff, ratio: b.mean ? mult : 1, why, wr };
  });
  const total = rows.reduce((s, r) => s + r.pred, 0);
  const usual = rows.reduce((s, r) => s + r.base, 0);
  const level = total >= M.highCut ? "HIGH" : total <= M.lowCut ? "LOW" : "NORMAL";
  const top = [...rows].sort((a, b) => b.pred - a.pred).slice(0, 3).map(r => r.item);
  // 🔥 = the 3 biggest sellers, or 25%+ above normal and at least an average seller (so 2 plates of Poha is not "high demand")
  rows.forEach(r => r.hot = top.includes(r.item) || (r.ratio >= 1.25 && r.pred >= total / rows.length));
  return { rows, total, usual, level };
}

const accuracy = (err, act) => act ? Math.max(0, 100 - err / act * 100).toFixed(0) + "%" : "-";

// ---------- 4. Show the prediction ----------
const fmt = n => Math.round(n).toLocaleString();
function showPrediction() {
  if (!DATA) return false;
  const D = DATA, date = el("date").value, period = el("period").value, lo = el("date").min, hi = el("date").max;
  el("calInfo").classList.remove("bad");
  if (!date || date < lo || date > hi) { // empty or impossible date: say so instead of showing wrong numbers
    el("calInfo").textContent = `Please choose a date from ${longDate(lo)} to ${longDate(hi)}.` + (CUR ? ` The page still shows ${longDate(CUR.date)}.` : "");
    el("calInfo").classList.add("bad"); el("status").textContent = ""; return false;
  }
  const xt = Math.min(500, Math.max(-90, +el("wExtra").value || 0)); el("wExtra").value = xt;
  const W = { holiday: el("wHol").checked, festival: el("wFes").checked, event: el("wEvt").checked,
              promo: el("wPromo").value, extra: xt };
  const hasActual = D.items.some(it => D.demand[date + "|" + period + "|" + it] !== undefined);
  const M = modelFor(date), inTest = M === MODEL_TEST;   // for test days use the model that never saw them
  const P = predict(M, D, date, period, W), c = D.cal[date];
  const f = flagsFor(date, "", D.cal);
  const desc = describeDay(date);
  el("specialDay").style.display = desc ? "block" : "none";
  el("specialDay").textContent = desc ? (c ? "From the calendar file: " : "From the built-in calendar: ") + desc : "";
  showUpcoming(date);
  el("calInfo").textContent = (c ? `${c.day_of_week} · ${f.dayType}` +
    ["holiday", "festival", "local_event"].map(k => f[k] ? ` · ${f[k]}` : "").join("") +
    (c.promotion ? ` · Promotion: ${c.promotion === "ALL" ? "running" : c.promotion}` : "")
    : `${new Date(date + "T12:00:00").toLocaleString("en", { weekday: "long" })} · ${f.dayType} · after the calendar file (built-in important dates used)`)
    + (peak(D, period) ? ` · usual peak time: ${peak(D, period)}` : "");

  const change = P.usual ? (P.total / P.usual - 1) * 100 : 0;
  el("kpis").innerHTML = `
    <div class="kpi"><div class="l">Expected items ordered</div><div class="v">${fmt(P.total)}</div></div>
    <div class="kpi"><div class="l">Demand level</div><div class="v"><span class="badge ${P.level}">${P.level}</span></div></div>
    <div class="kpi"><div class="l">vs a normal ${f.dayType.toLowerCase()} ${period.toLowerCase()}</div><div class="v">${change >= 0 ? "+" : ""}${change.toFixed(0)}%</div></div>
    <div class="kpi"><div class="l">High-demand items</div><div class="v">${P.rows.filter(r => r.hot).length}</div></div>
    <div class="kpi"><div class="l">Usual order channels (${period})</div><div style="font-size:14px;margin-top:6px">${chMix(D, period)}</div></div>`;
  el("reason").innerHTML = `<b>Why:</b> we start from the average of past ${f.dayType.toLowerCase()} ${period} periods, then apply boosters learned from history` +
    ` (${FLAGS.filter(k => M.factor[k]).map(k => `${FLAG_NAMES[k]} ×${M.factor[k].toFixed(2)} on average`).join(", ")}).` +
    ` HIGH = more than ${fmt(M.highCut)} items (busiest 25% of past periods), LOW = less than ${fmt(M.lowCut)}.`;

  // alerts
  const alerts = [];
  if (change >= 20) alerts.push(`<div class="alert">🚨 <b>Rush alert:</b> ${period} on ${shortDate(date)} is expected to be ${change.toFixed(0)}% busier than normal. Add staff and start prep early.</div>`);
  else if (P.level === "HIGH") alerts.push(`<div class="alert warn">⏰ <b>Busy period:</b> ${period} is a high-demand time. Be ready.</div>`);
  P.rows.filter(r => r.staff && Math.round(r.pred) > r.staff && r.prepQty > r.staff * 1.15).forEach(r =>
    alerts.push(`<div class="alert">⚠️ <b>Shortage risk: ${r.item}</b>. Staff usually prepare ${r.staff}, but we expect ${fmt(r.pred)} orders. Prepare <b>${r.prepQty}</b>.</div>`));
  P.rows.filter(r => r.staff && r.prepQty < r.staff * 0.85).forEach(r =>
    alerts.push(`<div class="alert warn">🗑️ <b>Wastage risk: ${r.item}</b>. Staff usually prepare ${r.staff}, but only about ${fmt(r.pred)} are expected. Prepare <b>${r.prepQty}</b>.</div>`));
  const slow = P.rows.filter(r => r.hot && (D.prepTime[r.item] || 0) >= 8);
  if ((P.level === "HIGH" || change >= 20) && slow.length) alerts.push(`<div class="alert warn">⏱️ <b>Start these first</b> (long preparation time): ${slow.map(r => `${r.item} (${D.prepTime[r.item]} min)`).join(", ")}.</div>`);
  if (Object.values(W).some(v => v)) alerts.unshift(`<div class="alert warn">🧪 What-if simulation is ON. These numbers are a scenario, not the real calendar.</div>`);
  const SHOW = 5, extra = alerts.length - SHOW;
  el("alerts").innerHTML = `<h2>🔔 Alerts <span class="why">(${alerts.length})</span></h2>` + (alerts.length
    ? alerts.slice(0, SHOW).join("") + (extra > 0 ? `<div id="moreAlerts" style="display:none">${alerts.slice(SHOW).join("")}</div>
       <button class="close" style="float:none;margin-top:6px" onclick="const m=el('moreAlerts');const o=m.style.display==='none';m.style.display=o?'block':'none';this.textContent=o?'Show fewer alerts':'Show ${extra} more alerts'">Show ${extra} more alerts</button>` : "")
    : `<div class="alert ok">✅ No spike or shortage expected. The normal preparation plan is fine.</div>`);

  // item table
  el("items").innerHTML = `<tr><th>Item</th><th>Expected orders</th><th>Prepare</th><th>Prep time</th><th>Staff usually make</th><th>Shortage risk</th><th>Expected leftover</th><th>Why</th></tr>` +
    [...P.rows].sort((a, b) => b.pred - a.pred).map(r => `<tr>
      <td><span role="button" tabindex="0" aria-label="Show history of ${r.item}">${r.hot ? "🔥 " : ""}<b>${r.item}</b></span>${r.wr >= M.wasteCut ? ' <span class="why" style="color:#ff6b78">(most wasted)</span>' : ""}</td>
      <td>${fmt(r.pred)}</td><td><b>${r.prepQty}</b></td><td>${mins(D, r.item)}</td><td>${r.staff || "-"}</td>
      <td class="${r.shortRisk > 0.3 ? "bad" : ""}">${(r.shortRisk * 100).toFixed(0)}%</td>
      <td>${r.expWaste.toFixed(1)}</td><td class="why">${r.why.join("; ")}</td></tr>`).join("");

  // prediction vs actual for a past date
  if (hasActual) {
    let act = 0; const t = { sw: 0, ss: 0, ow: 0, os: 0 }, wi = Object.values(W).some(v => v);
    const A = wi ? predict(M, D, date, period) : P;   // what-if is a pretend scenario, so it is never compared with reality
    const rowsH = A.rows.map(r => {
      const k = date + "|" + period + "|" + r.item, d = D.demand[k] || 0, pr = D.prep[k];
      act += d;
      if (!pr) return `<tr><td>${r.item}</td><td>${fmt(r.pred)}</td><td><b>${d}</b></td><td>not recorded</td><td>${r.prepQty}</td></tr>`;
      const sw = Math.max(pr.prepared - d, 0), ss = Math.max(d - pr.prepared, 0), ow = Math.max(r.prepQty - d, 0), os = Math.max(d - r.prepQty, 0);
      t.sw += sw; t.ss += ss; t.ow += ow; t.os += os;
      return `<tr><td>${r.item}</td><td>${fmt(r.pred)}</td><td><b>${d}</b></td><td>${pr.prepared} → wasted ${sw}, short ${ss}</td><td class="good">${r.prepQty} → wasted ${ow}, short ${os}</td></tr>`;
    }).join("");
    el("actualCard").style.display = "";
    el("actual").innerHTML = `<tr><th>Item</th><th>We predicted</th><th>Actual orders</th><th>Staff prepared</th><th>We recommended</th></tr>` + rowsH;
    el("actualSum").innerHTML = `Predicted <b>${fmt(A.total)}</b> vs actual <b>${fmt(act)}</b> items ordered (${accuracy(Math.abs(A.total - act), act)} accurate). ` +
      `Staff plan: <span class="bad">${t.sw} wasted + ${t.ss} short</span>. Our plan: <span class="good">${t.ow} wasted + ${t.os} short</span>. ` +
      `<span class="why">${inTest ? "This day is test data: the model never saw it while learning." : "Note: this day was part of the training data."}${wi ? " What-if switches are left out here." : ""}</span>`;
  } else el("actualCard").style.display = "none";

  // item chart: horizontal bars, sorted, clickable
  const sorted = [...P.rows].sort((a, b) => b.pred - a.pred);
  CUR = { P, date, period, M };
  drawChart("itemChart", "bar", sorted.map(r => (r.hot ? "🔥 " : "") + r.item), [
    { label: "Expected orders", data: sorted.map(r => +r.pred.toFixed(1)), backgroundColor: "#5b8cff", borderRadius: 6, categoryPercentage: .85, barPercentage: .95 },
    { label: "We recommend", data: sorted.map(r => r.prepQty), backgroundColor: "#34d399", borderRadius: 6, categoryPercentage: .85, barPercentage: .95 },
    { label: "Staff usually make", data: sorted.map(r => r.staff), backgroundColor: "#4b5480", borderRadius: 6, categoryPercentage: .85, barPercentage: .95 }],
    { indexAxis: "y", onClick: (e, els) => els.length && showItem(sorted[els[0].index].item),
      plugins: { tooltip: { callbacks: { afterBody: items => { const r = sorted[items[0].dataIndex];
        return [`Shortage risk: ${(r.shortRisk * 100).toFixed(0)}%`, `Expected leftover: ${r.expWaste.toFixed(1)}`, `Prep time: ${mins(D, r.item)}`]; } } } } });
  [...el("items").querySelectorAll("tr")].slice(1).forEach((tr, i) => {
    tr.dataset.item = sorted[i].item; tr.onclick = () => showItem(sorted[i].item);
    tr.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showItem(sorted[i].item); } };
  });

  // demand across the day (all periods for this date)
  const dayP = PERIODS.map(p => predict(M, D, date, p, W));
  const lvlColor = { HIGH: "#ff5d6c", NORMAL: "#ffb547", LOW: "#34d399" };
  drawChart("dayChart", "bar", PERIODS, [{ label: "Expected items", data: dayP.map(x => Math.round(x.total)),
    backgroundColor: dayP.map((x, i) => PERIODS[i] === period ? lvlColor[x.level] : lvlColor[x.level] + "99"),
    borderColor: dayP.map((x, i) => PERIODS[i] === period ? "#e8ecff" : "transparent"), borderWidth: 2, borderRadius: 10 }],
    { onClick: (e, els) => { if (els.length) { el("period").value = PERIODS[els[0].index]; showPrediction(); } },
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `${ctx.raw} items · ${dayP[ctx.dataIndex].level} demand` } } } });

  // rush inside the period (half-hour slots)
  const sp = D.slots[period] || {}, keys = Object.keys(sp).sort(), vals = Object.values(sp);
  const mx = Math.max(...vals), mn = Math.min(...vals), nDays = D.orderDates.length;
  el("slotNote").style.display = keys.length ? "none" : "";
  drawChart("slotChart", "bar", keys, [{ label: "Average items per day", data: keys.map(k => +(sp[k] / nDays).toFixed(1)),
    backgroundColor: keys.map(k => sp[k] === mx ? "#ff5d6c" : `rgba(139,108,255,${0.3 + 0.6 * (sp[k] - mn) / (mx - mn || 1)})`), borderRadius: 8 }],
    { scales: { y: { title: { display: true, text: "Items on an average day" } } }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `About ${ctx.raw} items a day (${(sp[keys[ctx.dataIndex]] / vals.reduce((a, b) => a + b, 0) * 100).toFixed(0)}% of ${period})` } } } });

  showOutlook(date, W);
  if (el("itemDetail").style.display === "block" && CUR_ITEM) showItem(CUR_ITEM, true);
  return true;
}

function addDays(date, n) { return new Date(Date.parse(date + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10); }
function longDate(date) { return new Date(date + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); }
const mins = (D, it) => D.prepTime[it] ? D.prepTime[it] + " min" : "-";
// days used for the test are always predicted by the model that never saw them
const modelFor = date => MODEL_TEST && date >= TEST_START && date <= DATA.orderDates.at(-1) ? MODEL_TEST : MODEL_ALL;
function shortDate(date) { return new Date(date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }); }

// next important dates after the chosen date (clickable chips)
function showUpcoming(date) {
  const out = [];
  for (let i = 1; i <= 400 && out.length < 6; i++) {
    const d = addDays(date, i), sp = specialDay(d), c = DATA.cal[d];
    if ((c && (c.holiday || c.festival)) || (!c && sp && sp.type !== "info")) out.push([d, describeDay(d)]);
  }
  el("upcoming").innerHTML = `<span class="why" style="font-weight:700">Coming up:</span>` +
    out.map(([d, t]) => `<button type="button" class="chip" data-d="${d}">${shortDate(d)} ${d.slice(0, 4)} · ${t.split(" (")[0]}</button>`).join("");
  el("upcoming").querySelectorAll(".chip").forEach(ch => ch.onclick = () => { el("date").value = ch.dataset.d; showPrediction(); });
}

// 14-day outlook: stacked bars per period, special days marked
function showOutlook(date, W) {
  const days = [...Array(14)].map((_, i) => addDays(date, i));
  const cols = ["#ffb547", "#5b8cff", "#2dd4bf", "#8b6cff", "#ff5d6c", "#34d399"];
  const per = PERIODS.map(p => days.map(d => Math.round(predict(modelFor(d), DATA, d, p, W).total)));
  const labels = days.map(d => { const t = describeDay(d); return shortDate(d) + (t ? " ★" : ""); });
  drawChart("outlookChart", "bar", labels, PERIODS.map((p, i) => ({ label: p, data: per[i], backgroundColor: cols[i % cols.length], borderRadius: 4, stack: "s" })),
    { scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, title: { display: true, text: "Expected items" } } },
      onClick: (e, els) => { if (els.length) { el("date").value = days[els[0].index]; showPrediction(); } },
      plugins: { tooltip: { callbacks: { footer: items => { const d = days[items[0].dataIndex], t = describeDay(d);
        const tot = per.reduce((s, arr) => s + arr[items[0].dataIndex], 0);
        return [`Total: ${tot} items`, ...(t ? [t] : []), "Click to plan this day"]; } } } } });
}

// one item's recent history (same period, same weekday/weekend type)
function showItem(item, quiet) {
  CUR_ITEM = item;
  const { date, period, M } = CUR, D = DATA, f = flagsFor(date, item, D.cal);
  const past = D.orderDates.filter(d => d < date && flagsFor(d, item, D.cal).dayType === f.dayType).slice(-16);
  const r = CUR.P.rows.find(x => x.item === item);
  if (!r) { CUR_ITEM = null; el("itemDetail").style.display = "none"; return; } // not sold in this period
  el("itemDetail").style.display = "block";
  el("itemTitle").textContent = `${item}: last ${past.length} ${f.dayType.toLowerCase()} ${period.toLowerCase()} periods`;
  el("itemSub").innerHTML = `Prediction for ${shortDate(date)}: <b>${r.pred.toFixed(1)}</b>, prepare <b>${r.prepQty}</b>. Why: ${r.why.join("; ")}. ` +
    `Wasted in history: <b>${(wasteRate(M, item) * 100).toFixed(0)}%</b>. Prep time: ${mins(D, item)}.`;
  drawChart("itemHist", "line", past.map(shortDate), [
    { label: "Actual orders", data: past.map(d => D.demand[d + "|" + period + "|" + item] || 0), borderColor: "#5b8cff", backgroundColor: "rgba(91,140,255,.15)", fill: true, tension: .35 },
    { label: "Staff prepared", data: past.map(d => D.prep[d + "|" + period + "|" + item]?.prepared ?? null), borderColor: "#ff5d6c", borderDash: [6, 4], tension: .35 },
    { label: "Our recommendation (this date)", data: past.map(() => r.prepQty), borderColor: "#34d399", pointRadius: 0, borderWidth: 2 }]);
  document.querySelectorAll("#items tr").forEach(tr => tr.classList.toggle("sel", tr.dataset.item === item));
  if (!quiet) el("itemDetail").scrollIntoView({ behavior: "smooth", block: "center" });
}

function showWaste(M, D) {
  const wr = D.items.map(it => ({ it, wr: wasteRate(M, it) })).sort((a, b) => b.wr - a.wr);
  drawChart("wasteChart", "bar", wr.map(x => x.it), [{ label: "% of prepared food wasted", data: wr.map(x => +(x.wr * 100).toFixed(1)),
    backgroundColor: wr.map(x => x.wr >= M.wasteCut ? "#ff5d6c" : "rgba(255,93,108,.35)"), borderRadius: 6 }],
    { indexAxis: "y", scales: { x: { max: 100, title: { display: true, text: "% wasted" } } },
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => `${ctx.raw}% wasted (${(M.waste[wr[ctx.dataIndex].it]?.unsold || 0).toLocaleString()} units)` } } } });
  el("waste").innerHTML = `<tr><td colspan="3" class="why">On average ${(M.wasteAvg * 100).toFixed(0)}% of what is prepared is thrown away. Red = the worst 25% of items.</td></tr>` +
    `<tr><th>Item</th><th>Wasted</th><th>Worst period</th></tr>` +
    D.items.map(it => ({ it, wr: wasteRate(M, it), w: M.waste[it] })).sort((a, b) => b.wr - a.wr).map(x => {
      const worst = Object.entries(x.w?.byP || {}).filter(e => e[1].prepared > 0).sort((a, b) => b[1].unsold / b[1].prepared - a[1].unsold / a[1].prepared)[0];
      return `<tr><td>${x.it}</td><td class="${x.wr >= M.wasteCut ? "bad" : ""}">${(x.wr * 100).toFixed(0)}% (${fmt(x.w?.unsold || 0)} units)</td>
        <td>${worst ? worst[0] + " (" + (worst[1].unsold / worst[1].prepared * 100).toFixed(0) + "%)" : "-"}</td></tr>`;
    }).join("");
}

// ---------- 5. Backtest: replay the test days ----------
function backtest(D) {
  const n = D.orderDates.length, enough = n >= MIN_PROOF_DAYS;
  el("proofBody").style.display = enough ? "" : "none";
  if (!enough) { // too little history: a score would be luck, so show none
    MODEL_TEST = null; TEST_START = null;
    ["hWaste", "hShort", "hAcc"].forEach(id => el(id).textContent = "-");
    el("hWasteT").textContent = el("hShortT").textContent = el("hAccT").textContent = `not tested: needs ${MIN_PROOF_DAYS}+ days of orders`;
    el("btInfo").textContent = `There are only ${n} days of orders. At least ${MIN_PROOF_DAYS} are needed to test the predictions fairly, so no score is shown.`;
    return;
  }
  const testDates = D.orderDates.slice(n - Math.min(TEST_DAYS, Math.floor(n / 4)));
  const M = train(D, D.orderDates.slice(0, n - testDates.length));
  MODEL_TEST = M; TEST_START = testDates[0];
  const sum = { sW: 0, sS: 0, oW: 0, oS: 0, err: 0, act: 0, periods: 0, unusual: 0, itemErr: 0, dem: 0, baseErr: 0 }, byDay = [], groups = {};
  const plans = [["Simple average, no boosters", null], ...[...el("safety").options].map(o => [o.text, +o.value])].map(([name, k]) => ({ name, k, w: 0, s: 0 }));
  testDates.forEach(date => {
    const day = { date, staff: 0, ours: 0, pred: 0, act: 0 };
    PERIODS.forEach(p => {
      const P = predict(M, D, date, p); let act = 0, has = false;
      const f = flagsFor(date, "", D.cal);
      const g = [f.dayType, f.holiday && "Holiday", f.festival && "Festival", f.local_event && "Local event",
                 D.cal[date]?.promotion && "Promotion"].filter(Boolean);
      P.rows.forEach(r => {
        const k = date + "|" + p + "|" + r.item, d = D.demand[k] || 0, pr = D.prep[k];
        act += d; if (!pr) return; has = true;
        const sW = Math.max(pr.prepared - d, 0), sS = Math.max(d - pr.prepared, 0);
        const oW = Math.max(r.prepQty - d, 0), oS = Math.max(d - r.prepQty, 0);
        sum.itemErr += Math.abs(r.pred - d); sum.dem += d;
        plans.forEach(pl => { // same test for every safety level, and for a plain average with the current buffer
          const q = pl.k === null ? Math.ceil(r.base + SAFETY * Math.max(r.baseSd, 1 + 0.08 * r.base)) : Math.ceil(r.pred + pl.k * r.sd);
          pl.w += Math.max(q - d, 0); pl.s += Math.max(d - q, 0); });
        sum.sW += sW; sum.sS += sS; sum.oW += oW; sum.oS += oS;
        day.staff += sW + sS; day.ours += oW + oS;
        g.forEach(name => { const G = (groups[name] = groups[name] || { periods: new Set(), sW: 0, sS: 0, oW: 0, oS: 0 });
          G.periods.add(date + p); G.sW += sW; G.sS += sS; G.oW += oW; G.oS += oS; });
      });
      if (!has) return;
      sum.periods++; sum.err += Math.abs(P.total - act); sum.baseErr += Math.abs(P.rows.reduce((t, r) => t + r.base, 0) - act); sum.act += act; day.pred += P.total; day.act += act;
      if (Math.abs(act - P.total) / P.total > 0.35) sum.unusual++;
    });
    byDay.push(day);
  });
  const pctLess = (a, b) => !b ? "-" : a <= b ? ((1 - a / b) * 100).toFixed(0) + "% less" : ((a / b - 1) * 100).toFixed(0) + "% more";
  el("btInfo").textContent = `Trained only on ${D.orderDates[0]} → ${D.orderDates[n - testDates.length - 1]}, then tested on ${testDates.length} unseen days (${testDates[0]} → ${testDates.at(-1)}), ${sum.periods} time periods, every item.`;
  const sT = sum.sW + sum.sS, oT = sum.oW + sum.oS;
  const share = v => sum.dem ? (v / sum.dem * 100).toFixed(0) + "%" : "-", days = testDates.length;
  const wasteCh = sum.sW ? Math.round((1 - sum.oW / sum.sW) * 100) : null;
  el("hWaste").textContent = wasteCh === null ? "-" : Math.abs(wasteCh) + "%";
  el("hWaste").closest(".stat").classList.toggle("hl", wasteCh >= 0);
  el("hWasteT").textContent = `${wasteCh < 0 ? "more" : "less"} food wasted than staff's own plan (${days}-day test)`;
  el("hShort").textContent = share(sum.oS);
  el("hShortT").textContent = `of ordered items ran short in the same test (staff's own plan: ${share(sum.sS)})`;
  el("hAcc").textContent = accuracy(sum.err, sum.act);
  el("hAccT").textContent = `accuracy on total orders (single items: ${accuracy(sum.itemErr, sum.dem)})`;
  const cls = (ours, staff) => ours <= staff ? "good" : "bad";
  const row = (name, w, sh, mark) => `<tr${mark ? ' class="sel"' : ""}><td>${mark ? "▶ " : ""}${name}</td><td>${fmt(w)}</td><td>${fmt(sh)} (${share(sh)} of demand)</td><td>${fmt(w + sh)}</td></tr>`;
  el("btGuess").textContent = `How well was the number of orders guessed? KitchenOracle: ${accuracy(sum.err, sum.act)}. Simple average: ${accuracy(sum.baseErr, sum.act)}.`;
  el("btPlans").innerHTML = `<tr><th>Plan</th><th>Units wasted</th><th>Units short</th><th>Total mistakes</th></tr>` +
    row("Staff's own plan", sum.sW, sum.sS) + plans.map(p => row(p.name, p.w, p.s, p.k === SAFETY)).join("");
  el("btKpis").innerHTML = `
    <div class="kpi"><div class="l"><b>Total mistakes</b> (units wasted + short)</div><div class="v">${fmt(sT)} → <span class="${cls(oT, sT)}">${fmt(oT)}</span></div><div class="l"><b>${pctLess(oT, sT)}</b></div></div>
    <div class="kpi"><div class="l">Wastage (units): staff → ours</div><div class="v">${fmt(sum.sW)} → <span class="${cls(sum.oW, sum.sW)}">${fmt(sum.oW)}</span></div><div class="l">${pctLess(sum.oW, sum.sW)}</div></div>
    <div class="kpi"><div class="l">Shortages (units): staff → ours</div><div class="v">${fmt(sum.sS)} → <span class="${cls(sum.oS, sum.sS)}">${fmt(sum.oS)}</span></div><div class="l">${pctLess(sum.oS, sum.sS)}</div></div>
    <div class="kpi"><div class="l">Prediction accuracy (total orders)</div><div class="v">${accuracy(sum.err, sum.act)}</div><div class="l">for one single item: ${accuracy(sum.itemErr, sum.dem)}</div></div>
    <div class="kpi"><div class="l">Unusual periods spotted</div><div class="v">${sum.unusual}</div><div class="l">actual differed from prediction by over 35%</div></div>`;
  el("btTable").innerHTML = `<tr><th>Period type</th><th>Periods tested</th><th>Staff waste / shortage</th><th>Our waste / shortage</th></tr>` +
    Object.entries(groups).map(([k, G]) => `<tr><td>${k}</td><td>${G.periods.size}</td><td>${fmt(G.sW)} / ${fmt(G.sS)}</td>
      <td>${fmt(G.oW)} / ${fmt(G.oS)}</td></tr>`).join("");
  const lab = byDay.map(d => shortDate(d.date) + (describeDay(d.date).includes("festival") || DATA.cal[d.date]?.holiday ? " ★" : ""));
  drawChart("btChart", "line", lab, [
    { label: "Staff's method", data: byDay.map(d => d.staff), borderColor: "#ff5d6c", backgroundColor: "#ff5d6c", fill: { target: "+1", above: "rgba(52,211,153,.18)", below: "rgba(255,93,108,.22)" }, tension: .3, pointRadius: 2 },
    { label: "KitchenOracle (green area = better, red area = worse)", data: byDay.map(d => d.ours), borderColor: "#34d399", backgroundColor: "#34d399", fill: false, tension: .3, pointRadius: 2 }],
    { plugins: { tooltip: { callbacks: { footer: it => { const d = byDay[it[0].dataIndex]; return [d.staff >= d.ours ? `${fmt(d.staff - d.ours)} fewer mistakes` : `${fmt(d.ours - d.staff)} more mistakes`, describeDay(d.date)].filter(Boolean); } } } } });
  drawChart("btOrders", "line", lab, [
    { label: "Actual orders", data: byDay.map(d => d.act), borderColor: "#e8ecff", backgroundColor: "#e8ecff", tension: .3 },
    { label: "KitchenOracle prediction", data: byDay.map(d => Math.round(d.pred)), borderColor: "#5b8cff", backgroundColor: "rgba(91,140,255,.12)", fill: true, borderDash: [5, 4], tension: .3 }],
    { plugins: { tooltip: { callbacks: { footer: it => { const d = byDay[it[0].dataIndex]; return [`Accuracy: ${accuracy(Math.abs(d.pred - d.act), d.act)}`, describeDay(d.date)].filter(Boolean); } } } } });
}

// ---------- helpers + start ----------
function chMix(D, period) {
  const ch = D.channel[period] || {}, tot = Object.values(ch).reduce((a, b) => a + b, 0) || 1;
  return Object.entries(ch).map(([k, v]) => `${k} ${(v / tot * 100).toFixed(0)}%`).join(" · ") || "-";
}
function peak(D, period) {
  const sp = D.slots[period]; if (!sp) return "";
  const [slot] = Object.entries(sp).sort((a, b) => b[1] - a[1])[0];
  const [h, m] = slot.split(":").map(Number), end = m === 30 ? `${String((h + 1) % 24).padStart(2, "0")}:00` : `${String(h).padStart(2, "0")}:30`;
  return `${slot}–${end}`;
}
function el(id) { return document.getElementById(id); }
function merge(a, b) { for (const k in b) a[k] = b[k] && typeof b[k] === "object" && !Array.isArray(b[k]) && typeof b[k] !== "function" ? merge(a[k] || {}, b[k]) : b[k]; return a; }
function drawChart(id, type, labels, datasets, extra = {}) {
  if (!window.Chart) { // the chart library did not load: say so, the tables still work
    const box = el(id).parentNode; if (!box.querySelector(".why")) box.insertAdjacentHTML("beforeend", '<p class="why">This chart could not load. Check your internet and refresh. The tables still work.</p>');
    return;
  }
  charts[id]?.destroy();
  const options = merge({ responsive: true, maintainAspectRatio: false, animation: { duration: 500 },
    interaction: { mode: "index", intersect: false },
    plugins: { legend: { position: "bottom", labels: { usePointStyle: true, padding: 16 } },
      tooltip: { backgroundColor: "rgba(10,14,32,.95)", borderColor: "rgba(139,108,255,.5)", borderWidth: 1, padding: 12, cornerRadius: 12, titleFont: { weight: "700" } } },
    scales: { x: { grid: { color: "rgba(255,255,255,.06)" } }, y: { grid: { color: "rgba(255,255,255,.06)" }, beginAtZero: true } },
    onHover: (e, els) => { e.native.target.style.cursor = els.length && extra.onClick ? "pointer" : "default"; } }, extra);
  // a click redraws the charts, so wait until the chart library has finished handling the click
  if (extra.onClick) options.onClick = (e, els) => setTimeout(() => extra.onClick(e, els), 0);
  charts[id] = new Chart(el(id), { type, data: { labels, datasets }, options });
}
if (window.Chart) { Chart.defaults.font.family = getComputedStyle(document.body).fontFamily; Chart.defaults.color = "#98a2c8"; Chart.defaults.borderColor = "rgba(255,255,255,.07)"; }
function start(ordersRows, prepRows, calRows, notes = []) {
  CUR = CUR_ITEM = null; el("itemDetail").style.display = "none";
  DATA = buildData(ordersRows, prepRows, calRows);
  if (DATA.periods.length) PERIODS = DATA.periods;
  const keep = el("period").value;
  el("period").innerHTML = PERIODS.map(p => `<option>${p}</option>`).join("");
  el("period").value = PERIODS.includes(keep) ? keep : PERIODS.includes("Lunch") ? "Lunch" : PERIODS[0];
  MODEL_ALL = train(DATA, DATA.orderDates);
  const last = DATA.orderDates.at(-1), first = addDays(last, 1);
  const calDates = Object.keys(DATA.cal).sort();
  const now = new Date(), today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  el("date").value = today > first && today <= "2030-12-31" ? today : first; // today, or the first day after the data
  el("date").min = calDates[0]; el("date").max = "2030-12-31";
  el("dataInfo").textContent = `Loaded ${ordersRows.length.toLocaleString()} order rows, ${prepRows.length.toLocaleString()} preparation rows, ${calDates.length} calendar days, ${DATA.items.length} menu items, periods: ${PERIODS.join(", ")}. Orders run ${DATA.orderDates[0]} → ${last}. ${notes.join(" ")}`;
  el("wPromo").innerHTML = `<option value="">(none)</option><option value="ALL">All items (general promotion)</option>` + DATA.items.map(i => `<option>${i}</option>`).join("");
  showWaste(MODEL_ALL, DATA); backtest(DATA); showPrediction();
  el("go").disabled = false; el("go").textContent = "Predict";
  if (el("hItems")) { el("hItems").textContent = DATA.items.length; el("hDays").textContent = DATA.orderDates.length.toLocaleString(); }
  el("dataPill").textContent = `📦 ${DATA.items.length} items · ${DATA.orderDates.length.toLocaleString()} days of orders · ${DATA.orderDates[0].slice(0, 4)}–${DATA.orderDates.at(-1).slice(0, 4)}`;
}
el("go").onclick = () => {
  if (!DATA) return alert("Data is still loading. Please wait a few seconds.");
  if (!showPrediction()) return;
  el("status").textContent = "✓ Updated at " + new Date().toLocaleTimeString();
  document.querySelectorAll(".card").forEach(c => { c.classList.remove("flash"); void c.offsetWidth; c.classList.add("flash"); });
  el("alerts").scrollIntoView({ behavior: "smooth", block: "start" });
};
el("safety").onchange = () => { SAFETY = +el("safety").value; if (!DATA) return; backtest(DATA); showPrediction(); };
el("period").onchange = showPrediction;
el("date").onchange = showPrediction;
["wHol", "wFes", "wEvt", "wPromo", "wExtra"].forEach(id => el(id).onchange = showPrediction);
el("closeItem").onclick = () => { el("itemDetail").style.display = "none"; CUR_ITEM = null; document.querySelectorAll("#items tr.sel").forEach(t => t.classList.remove("sel")); };
el("loadFiles").onclick = async () => {
  const fs = ["fOrders", "fPrep", "fCal"].map(id => el(id).files[0]);
  if (fs.some(f => !f)) return alert("Please choose all 3 CSV files.");
  const msg = el("uploadMsg"), show = (type, text) => { msg.className = "alert " + type; msg.textContent = text; msg.style.display = "block"; };
  el("loadFiles").disabled = true; show("warn", "Checking your files…");
  await new Promise(r => setTimeout(r, 30)); // let the message appear first
  let ok;
  try { ok = checkFiles(...(await Promise.all(fs.map(f => f.text()))).map(parseCSV)); }
  catch (e) { show("", "❌ " + e.message + " Nothing was changed."); el("loadFiles").disabled = false; return; }
  try {
    start(...ok.rows, ok.notes); ["sampleNotes", "sampleTag"].forEach(id => el(id).style.display = "none");
    show("ok", `✅ Your files are loaded: ${DATA.orderDates.length} days and ${DATA.items.length} items. ${ok.notes.join(" ")} The whole page now uses your data until you refresh.`);
  } catch (e) { console.error(e); show("", "❌ Something in these files could not be used. Please refresh the page and check the format guide."); }
  el("loadFiles").disabled = false;
};
el("dataInfo").textContent = "Loading data… (takes a few seconds)";
Promise.all(["orders", "menu_preparation", "calendar"].map(u => fetch(`sample_data/${u}.csv?v=27`).then(r => { if (!r.ok) throw new Error(u + " not found"); return r.text(); })))
  .then(t => { if (DATA) return; const ok = checkFiles(...t.map(parseCSV)); start(...ok.rows, ok.notes); }) // keep the user's files if they were quicker
  .catch(e => { console.error(e); if (DATA) return; el("dataInfo").textContent = "Could not load the sample data. You can still upload your own 3 CSV files."; el("go").textContent = "No data yet"; el("dataPill").textContent = "⚠️ No data loaded"; });
