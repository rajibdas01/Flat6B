// Flat 6B — Cloudflare Worker API on D1 (SQLite). Same protocol the app already speaks.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };
const MANAGER_ACTIONS = ["startNewMonth", "updateMeal", "addDeposit", "updateDeposit", "deleteDeposit", "addMember", "deleteMember", "toggleBazarStatus", "deleteBazar"];
const OK = { status: "ok" }, BAD = { status: "bad_request" };

const reply = (o) => new Response(JSON.stringify(o), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS } });
const clean = (v, max = 200) => String(v == null ? "" : v).replace(/[<>"'`]/g, (c) => ({ "<": "‹", ">": "›", '"': "”", "'": "’", "`": "’" }[c])).trim().slice(0, max);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const money = (v) => Math.round(num(v) * 100) / 100;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && new Date(s + "T12:00:00Z").toISOString().slice(0, 10) === s;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api")) return env.ASSETS ? env.ASSETS.fetch(req) : new Response("Not found", { status: 404 });
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    try {
      return reply(req.method === "POST" ? await handlePost(req, env) : await handleGet(url, env));
    } catch (e) {
      return reply({ status: "error", message: String(e && e.message || e) });
    }
  },
};

async function getActiveMonth(db, tz) {
  const q = () => db.prepare("SELECT value FROM settings WHERE key='active_month'").first();
  let row = await q();
  if (row) return row.value;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const m = parts.find((p) => p.type === "year").value + "-" + parts.find((p) => p.type === "month").value;
  await db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('active_month', ?)").bind(m).run();
  return (await q()).value;
}

async function readState(db, month) {
  const [mem, ml, dp, tr, it, ar] = await db.batch([
    db.prepare("SELECT email, name, role, fixed_cost FROM members ORDER BY rowid"),
    db.prepare("SELECT date, member, count FROM meals WHERE month = ? ORDER BY date").bind(month),
    db.prepare("SELECT id, date, member, amount, method, notes FROM deposits WHERE month = ? ORDER BY date DESC, rowid DESC").bind(month),
    db.prepare("SELECT id, date, shopper, status, memo FROM bazar_trips WHERE month = ? ORDER BY date DESC, rowid DESC").bind(month),
    db.prepare("SELECT i.trip_id, i.name, i.price FROM bazar_items i JOIN bazar_trips t ON t.id = i.trip_id WHERE t.month = ? ORDER BY i.id").bind(month),
    db.prepare("SELECT month, data FROM archives"),
  ]);
  const members = [], fixedCosts = {}, users = {};
  mem.results.forEach((r) => {
    members.push(r.name); fixedCosts[r.name] = r.fixed_cost;
    users[r.email] = { name: r.name, role: r.role, avatar: r.name.charAt(0).toUpperCase() };
  });
  const byDate = {};
  ml.results.forEach((r) => { (byDate[r.date] = byDate[r.date] || {})[r.member] = r.count; });
  const dailyMeals = Object.keys(byDate).sort().map((d) => {
    const meals = {}; members.forEach((n) => { meals[n] = byDate[d][n] || 0; });
    return { date: d, meals };
  });
  const tripMap = {};
  const bazarTrips = tr.results.map((t) => (tripMap[t.id] = { id: t.id, date: t.date, shopper: t.shopper, status: t.status, memo: t.memo, items: [] }));
  it.results.forEach((i) => { if (tripMap[i.trip_id]) tripMap[i.trip_id].items.push({ name: i.name, price: i.price }); });
  const monthlyArchives = {};
  ar.results.forEach((r) => { try { monthlyArchives[r.month] = JSON.parse(r.data); } catch (e) {} });
  return { activeMonth: month, monthlyArchives, members, fixedCosts, dailyMeals, deposits: dp.results, bazarTrips, users };
}

async function handleGet(url, env) {
  const db = env.DB, action = url.searchParams.get("action");
  if (action === "roster") {
    const { results } = await db.prepare("SELECT email, name, role FROM members").all();
    const users = {}; results.forEach((r) => { users[r.email] = { name: r.name, role: r.role, avatar: r.name.charAt(0).toUpperCase() }; });
    return { status: "ok", users };
  }
  const me = await db.prepare("SELECT 1 FROM members WHERE email = ?").bind(String(url.searchParams.get("email") || "").toLowerCase()).first();
  if (!me) return { status: "unauthorized" };
  return { status: "ok", data: await readState(db, await getActiveMonth(db, env.TIMEZONE || "Asia/Dhaka")) };
}

async function handlePost(req, env) {
  const db = env.DB, S = (sql, ...a) => db.prepare(sql).bind(...a), has = (sql, ...a) => S(sql, ...a).first();
  let p; try { p = JSON.parse(await req.text()); } catch (e) { return BAD; }
  const me = await has("SELECT * FROM members WHERE email = ?", String(p.userEmail || "").toLowerCase());
  if (!me) return { status: "unauthorized" };
  const a = p.action, isMgr = me.role === "manager";
  if (MANAGER_ACTIONS.includes(a) && !isMgr) return { status: "forbidden" };
  const active = await getActiveMonth(db, env.TIMEZONE || "Asia/Dhaka");
  if ((a === "startNewMonth" ? p.fromMonth : p.month) !== active) return { status: "month_mismatch", activeMonth: active };
  if (p.opId && (await has("SELECT 1 FROM ops WHERE op_id = ?", p.opId))) return { status: "ok", duplicate: true };

  const st = [];
  const memberExists = async (n) => !!(await has("SELECT 1 FROM members WHERE name = ?", n));

  if (a === "addBazar") {
    const t = p.trip || {}, id = clean(t.id, 60);
    const items = (Array.isArray(t.items) ? t.items : []).slice(0, 60).map((i) => ({ name: clean(i.name), price: money(i.price) })).filter((i) => i.name && i.price > 0);
    if (!id || !isDate(t.date) || !items.length) return BAD;
    if (await has("SELECT 1 FROM bazar_trips WHERE id = ?", id)) return OK;
    let shopper = isMgr ? clean(t.shopper, 80) : me.name;
    if (!(await memberExists(shopper))) shopper = me.name;
    const status = isMgr && t.status === "Deposited" ? "Deposited" : "Not Deposited";
    st.push(S("INSERT INTO bazar_trips (id, month, date, shopper, status, memo) VALUES (?, ?, ?, ?, ?, ?)", id, active, t.date, shopper, status, clean(t.memo)));
    items.forEach((i) => st.push(S("INSERT INTO bazar_items (trip_id, name, price) VALUES (?, ?, ?)", id, i.name, i.price)));
  } else if (a === "updateBazar") {
    const t = p.trip || {}, id = clean(t.id, 60);
    const items = (Array.isArray(t.items) ? t.items : []).slice(0, 60).map((i) => ({ name: clean(i.name), price: money(i.price) })).filter((i) => i.name && i.price > 0);
    if (!id || !isDate(t.date) || !items.length) return BAD;
    const cur = await has("SELECT shopper, status FROM bazar_trips WHERE id = ? AND month = ?", id, active);
    if (!cur) return BAD;
    if (!isMgr && cur.shopper !== me.name) return { status: "forbidden" };
    let shopper = cur.shopper, status = cur.status;
    if (isMgr) {
      const s = clean(t.shopper, 80);
      if (await memberExists(s)) shopper = s;
      status = t.status === "Deposited" ? "Deposited" : "Not Deposited";
    }
    st.push(S("UPDATE bazar_trips SET date = ?, shopper = ?, status = ?, memo = ? WHERE id = ? AND month = ?", t.date, shopper, status, clean(t.memo), id, active));
    st.push(S("DELETE FROM bazar_items WHERE trip_id = ?", id));
    items.forEach((i) => st.push(S("INSERT INTO bazar_items (trip_id, name, price) VALUES (?, ?, ?)", id, i.name, i.price)));
  } else if (a === "toggleBazarStatus") {
    st.push(S("UPDATE bazar_trips SET status = ? WHERE id = ? AND month = ?", p.status === "Deposited" ? "Deposited" : "Not Deposited", String(p.tripId), active));
  } else if (a === "deleteBazar") {
    st.push(S("DELETE FROM bazar_items WHERE trip_id = ?", String(p.tripId)));
    st.push(S("DELETE FROM bazar_trips WHERE id = ? AND month = ?", String(p.tripId), active));
  } else if (a === "updateMeal") {
    const member = clean(p.member, 80);
    if (!isDate(p.date) || !p.date.startsWith(active) || !(await memberExists(member))) return BAD;
    st.push(S("INSERT INTO meals (month, date, member, count) VALUES (?, ?, ?, ?) ON CONFLICT(date, member) DO UPDATE SET count = excluded.count", active, p.date, member, Math.max(0, Math.min(10, num(p.meals)))));
  } else if (a === "addDeposit") {
    const d = p.deposit || {}, id = clean(d.id, 60), member = clean(d.member, 80), amt = money(d.amount);
    if (!id || !isDate(d.date) || amt <= 0 || !(await memberExists(member))) return BAD;
    st.push(S("INSERT OR IGNORE INTO deposits (id, month, date, member, amount, method, notes) VALUES (?, ?, ?, ?, ?, ?, ?)", id, active, d.date, member, amt, clean(d.method, 40) || "Cash", clean(d.notes)));
  } else if (a === "updateDeposit") {
    const d = p.deposit || {}, member = clean(d.member, 80), amt = money(d.amount);
    if (!d.id || !isDate(d.date) || amt <= 0 || !(await memberExists(member))) return BAD;
    st.push(S("UPDATE deposits SET date = ?, member = ?, amount = ?, method = ?, notes = ? WHERE id = ? AND month = ?", d.date, member, amt, clean(d.method, 40) || "Cash", clean(d.notes), String(d.id), active));
  } else if (a === "deleteDeposit") {
    st.push(S("DELETE FROM deposits WHERE id = ? AND month = ?", String(p.depositId), active));
  } else if (a === "addMember") {
    const name = clean(p.member, 80), email = String(p.email || "").trim().toLowerCase();
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return BAD;
    const clash = (await S("SELECT email, name FROM members WHERE email = ? OR name = ?", email, name).all()).results;
    if (clash.length > 1 || (clash.length === 1 && (clash[0].email !== email || clash[0].name !== name))) return BAD;
    if (!clash.length) st.push(S("INSERT INTO members (email, name, role, fixed_cost) VALUES (?, ?, ?, ?)", email, name, p.role === "manager" ? "manager" : "member", Math.max(0, money(p.fixedCost))));
    const d = p.initialDeposit;
    if (d && d.id && money(d.amount) > 0 && isDate(d.date)) st.push(S("INSERT OR IGNORE INTO deposits (id, month, date, member, amount, method, notes) VALUES (?, ?, ?, ?, ?, ?, ?)", clean(d.id, 60), active, d.date, name, money(d.amount), clean(d.method, 40) || "Cash", clean(d.notes)));
  } else if (a === "deleteMember") {
    const target = clean(p.member, 80), row = await has("SELECT email FROM members WHERE name = ?", target);
    if (!row) return OK;
    if (row.email === me.email) return BAD;
    st.push(S("DELETE FROM meals WHERE member = ?", target));
    if (p.removeDeposits) st.push(S("DELETE FROM deposits WHERE member = ? AND month = ?", target, active));
    st.push(S("DELETE FROM members WHERE name = ?", target));
  } else if (a === "startNewMonth") {
    const to = String(p.toMonth || "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(to) || to === active) return BAD;
    const cur = await readState(db, active);
    if (p.expect && (cur.bazarTrips.length !== p.expect.b || cur.deposits.length !== p.expect.d)) return { status: "stale" };
    const snap = { ...(p.archiveSnapshot || {}), month: active, members: cur.members, fixedCosts: cur.fixedCosts, bazarTrips: cur.bazarTrips, dailyMeals: cur.dailyMeals, deposits: cur.deposits };
    const json = JSON.stringify(snap);
    if (json.length > 1500000) return BAD;
    st.push(S("INSERT OR REPLACE INTO archives (month, data) VALUES (?, ?)", active, json));
    st.push(S("UPDATE members SET fixed_cost = 0"));
    st.push(S("UPDATE settings SET value = ? WHERE key = 'active_month'", to));
  } else {
    return BAD;
  }

  if (!st.length) return OK;
  if (p.opId) st.unshift(S("INSERT INTO ops (op_id) VALUES (?)", String(p.opId).slice(0, 80)));
  try { await db.batch(st); } catch (e) { if (/ops\.op_id/i.test(String(e.message || e))) return { status: "ok", duplicate: true }; throw e; }
  return OK;
}
