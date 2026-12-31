(function(){
  const pad = n => String(n).padStart(2,"0");
  const ymd = d => d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());
  const parseYmd = s => { const [y,m,d] = s.split("-").map(Number); return new Date(y,m-1,d); };
  const $ = id => document.getElementById(id);
  const statusEl = $("status");
  const setStatus = (t, err) => { statusEl.textContent = t; statusEl.classList.toggle("err", !!err); };

  // ---- Build grid: 24 rows (Hour 1..24) x 4 quarter-hour cells ----
  const grid = $("grid"); const areas = {};
  for (let h = 0; h < 24; h++){
    const tr = document.createElement("tr"); tr.dataset.h = h;
    const th = document.createElement("td"); th.className = "hr";
    th.innerHTML = (h+1) + "<small>" + pad(h) + ":00</small>";
    tr.appendChild(th);
    for (let q = 0; q < 4; q++){
      const td = document.createElement("td"); td.className = q % 2 ? "c odd" : "c half"; if (!(q % 2)) td.colSpan = 2;
      const ta = document.createElement("textarea");
      const key = h + "-" + q; ta.dataset.k = key; ta.readOnly = true; ta.rows = 1; ta.autocomplete = "off"; ta.setAttribute("autocomplete", "off");
      ta.setAttribute("aria-label", "Hour " + (h+1) + ", " + pad(h) + ":" + pad(q*15));
      ta.placeholder = " ";
      const tags = document.createElement("div"); tags.className = "tags";
      td.appendChild(tags); td.appendChild(ta); tr.appendChild(td); areas[key] = ta;
    }
    grid.appendChild(tr);
  }
  const grow = ta => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; };

  // keep sticky table header under the page header
  const syncHdr = () => document.documentElement.style.setProperty("--hdr", $("hdr").offsetHeight + "px");
  window.addEventListener("resize", syncHdr); syncHdr();

  // ---- State ----
  let curDate = ymd(new Date());
  let cells = {};            // key -> text for curDate
  let dirty = new Set();     // keys edited locally, not yet saved
  let backend = null;        // {load(date, cb) -> unsub, save(date, cells) -> Promise}
  let unsub = null, saveTimer = null, saving = null, loadTimer = null;
  let tab = "stay";
  // Stay Hard and Market show 30-minute slots. Each slot covers two stored quarter-hours (h-0 + h-1, h-2 + h-3),
  // so days recorded in 15-minute blocks keep their exact values and reports stay correct.
  const cellVal = k => String(cells[k] || "").trim();
  const slotOf = k => { const [h, q] = k.split("-").map(Number), a = q - q % 2; return [h + "-" + a, h + "-" + (a+1)]; };
  const slotVals = k => [...new Set(slotOf(k).map(cellVal).filter(Boolean))];   // two values only on old 15-minute days
  function show(k){
    const [a, b] = slotOf(k), t = slotVals(k).join(" / ");
    if (areas[a].value !== t) areas[a].value = t;
    areas[b].value = ""; grow(areas[a]); tint(a);
  }
  const docId = d => tab === "ms" ? "ms-" + d : d;

  function fill(){
    for (const k in areas){
      if (slotOf(k)[0] !== k) continue;
      if (tab !== "stay" && (document.activeElement === areas[k] || dirty.has(k))) continue;   // don't disturb typing
      show(k);
    }
  }
  let editable = false;
  function setEditable(on){ editable = on; for (const k in areas) areas[k].readOnly = !on || tab === "stay"; }

  // ---- Current-time highlight ----
  function paintNow(scroll){
    const now = new Date(); const isToday = curDate === ymd(now);
    const isPastDay = curDate < ymd(now);
    const H = now.getHours(), Q = Math.floor(now.getMinutes()/30)*2;
    grid.querySelectorAll("tr").forEach(tr => {
      const h = +tr.dataset.h;
      tr.classList.toggle("nowrow", isToday && h === H);
      tr.querySelectorAll("td.c").forEach((td, q) => {
        td.classList.toggle("now", isToday && h === H && q === Q);
        td.classList.toggle("past", isPastDay || (isToday && (h < H || (h === H && q < Q))));
      });
    });
    if (scroll && isToday){
      const row = grid.children[H];
      const y = row.getBoundingClientRect().top + window.scrollY - $("hdr").offsetHeight - 50;
      window.scrollTo({top: Math.max(0,y), behavior: "smooth"});
    }
  }
  setInterval(() => { paintNow(false); runSleep(); autoWaste(); }, 20000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden){ paintNow(false); autoWaste(); } });

  // ---- Stay Hard: default "Sleep" 23:00–05:00, filled at 21:00 the evening before ----
  const SLEEP = "Sleep", SLEEP_AT = 21, NIGHT_A = ["23-0","23-1","23-2","23-3"], NIGHT_B = [];
  for (let h = 0; h < 5; h++) for (let q = 0; q < 4; q++) NIGHT_B.push(h + "-" + q);
  let sleepReady = false, sleepBusy = false, sleepState = null;   // {since, done:[nights]}
  async function fillBlank(date, keys){
    if (tab === "stay" && date === curDate && loaded){
      let n = 0; keys.forEach(k => { if (!cellVal(k)){ setValue(k, SLEEP); n++; } }); return n;
    }
    const c = Object.assign({}, await backend.getCells(date)); let n = 0;
    keys.forEach(k => { if (!(typeof c[k] === "string" && c[k].trim())){ c[k] = SLEEP; n++; } });
    if (n) await backend.save(date, c);
    return n;
  }
  async function runSleep(){
    if (!backend || sleepBusy) return;
    sleepBusy = true;
    try {
      const now = new Date(), today = ymd(now);
      if (!sleepState){
        const d = await backend.getDoc("_sleep");
        sleepState = d && typeof d.since === "string" ? {since: d.since, done: Array.isArray(d.done) ? d.done : []} : {since: today, done: [], fresh: true};
      }
      const due = [];
      for (let D = addDays(today, -14); D <= today; D = addDays(D, 1)){
        if (D < sleepState.since || sleepState.done.includes(D)) continue;
        const b = parseYmd(D); if (now >= new Date(b.getFullYear(), b.getMonth(), b.getDate(), SLEEP_AT)) due.push(D);
      }
      if (due.length || sleepState.fresh){
        const d = await backend.getDoc("_sleep");   // another device may have done it already
        if (d && Array.isArray(d.done)) sleepState.done = [...new Set(sleepState.done.concat(d.done))];
        let n = 0;
        for (const D of due){
          if (sleepState.done.includes(D)) continue;
          n += await fillBlank(D, NIGHT_A); n += await fillBlank(addDays(D, 1), NIGHT_B);
          sleepState.done.push(D);
        }
        if (n) addOpt(SLEEP);
        sleepState.done = sleepState.done.sort().slice(-60); delete sleepState.fresh;
        await backend.setDoc("_sleep", {since: sleepState.since, done: sleepState.done, updated: Date.now()});
      }
    } catch(e){ /* retry on the next tick */ }
    finally { sleepBusy = false; if (!sleepReady){ sleepReady = true; autoWaste(); } }
  }

  // ---- Stay Hard: blank blocks whose time has passed become "Wasted" ----
  const WASTED = "Wasted"; let loaded = false;
  const WASTE_H = 23, WASTE_M = 58;
  const wasteAt = date => { const b = parseYmd(date); return new Date(b.getFullYear(), b.getMonth(), b.getDate(), WASTE_H, WASTE_M).getTime(); };
  function autoWaste(){
    if (tab !== "stay" || !backend || !loaded || !sleepReady) return;
    if (Date.now() < wasteAt(curDate)) return;   // a day's blanks become Wasted at 23:58 that day
    let n = 0;
    for (let h = 0; h < 24; h++) for (let q = 0; q < 4; q++){
      const k = h + "-" + q;
      if ((pkKey && slotOf(pkKey).includes(k)) || cellVal(k)) continue;
      setValue(k, WASTED); n++;
    }
    if (n) addOpt(WASTED);
  }

  // ---- Saving (debounced, one write at a time) ----
  function scheduleSave(){ clearTimeout(saveTimer); setStatus("Unsaved…"); saveTimer = setTimeout(flush, 700); }
  async function flush(){
    clearTimeout(saveTimer);
    while (saving) { try { await saving; } catch(e){} }
    if (!backend || !dirty.size) return;
    const id = docId(curDate); const sent = new Set(dirty);
    const body = {}; for (const k in cells) if (cells[k]) body[k] = cells[k];
    setStatus("Saving…");
    saving = backend.save(id, body);
    try {
      await saving;
      if (id === docId(curDate)) sent.forEach(k => { if ((cells[k] || "") === (body[k] || "")) dirty.delete(k); });
      setStatus(dirty.size ? "Unsaved…" : backend.label);
      if (dirty.size) saveTimer = setTimeout(flush, 700);
    } catch(e){
      setStatus("Save failed – " + (e && e.code === "quota_exceeded" ? "storage full" : "check connection"), true);
    } finally { saving = null; }
  }

  grid.addEventListener("click", e => {
    const td = e.target.closest("td.c"); if (!td) return;
    const ta = td.querySelector("textarea");
    if (tab === "stay"){ if (editable) openStayPicker(ta.dataset.k, td); return; }
    if (e.target !== ta) ta.focus();
  });
  grid.addEventListener("keydown", e => {
    if (tab !== "stay" || e.target.tagName !== "TEXTAREA") return;
    if (e.key === "Enter" || e.key === " "){ e.preventDefault(); if (editable) openStayPicker(e.target.dataset.k, e.target.parentNode); }
    else if ((e.key === "Delete" || e.key === "Backspace") && editable){ e.preventDefault(); setSlot(e.target.dataset.k, ""); }
  });
  grid.addEventListener("input", e => {
    const ta = e.target; if (ta.tagName !== "TEXTAREA") return;
    slotOf(ta.dataset.k).forEach(k => { cells[k] = ta.value; dirty.add(k); }); grow(ta); scheduleSave();
  });
  grid.addEventListener("focusout", e => { if (e.target.tagName === "TEXTAREA" && dirty.size) flush(); });
  window.addEventListener("pagehide", () => { if (dirty.size) flush(); });

  // ---- Date navigation ----
  function label(){
    const d = parseYmd(curDate);
    const t = d.toLocaleDateString(undefined, {weekday:"long", day:"numeric", month:"long", year:"numeric"});
    const today = ymd(new Date());
    $("dayLabel").textContent = t + (curDate === today ? " · Today" : curDate < today ? " · Past" : " · Upcoming");
  }
  async function openDate(date){
    if (dirty.size) await flush();
    curDate = date; cells = {}; dirty.clear(); const id = docId(date); loaded = false;
    paintSessions();
    $("date").value = date; label();
    for (const k in areas){ areas[k].value = ""; grow(areas[k]); }
    paintNow(true);
    if (!backend) return;
    if (unsub){ unsub(); unsub = null; }
    clearTimeout(loadTimer);
    setEditable(false); setStatus("Loading…");
    let got = false;
    loadTimer = setTimeout(() => { if (!got){ setEditable(true); setStatus("Can't reach saved data yet – edits will retry", true); } }, 10000);
    unsub = backend.load(id, (data, final) => {
      if (id !== docId(curDate)) return;
      const mine = cells; cells = Object.assign({}, data || {});
      dirty.forEach(k => { cells[k] = mine[k] || ""; });
      fill();
      if (!got){ got = true; setEditable(true); }
      if (final){ loaded = true; autoWaste(); clearTimeout(loadTimer); if (!saving && !dirty.size) setStatus(backend.label); }
    }, err => { clearTimeout(loadTimer); setEditable(true); setStatus("Sync stopped – reload to retry", true); });
  }
  const shift = n => { const d = parseYmd(curDate); d.setDate(d.getDate()+n); openDate(ymd(d)); };
  $("prev").onclick = () => shift(-1);
  $("next").onclick = () => shift(1);
  $("today").onclick = () => openDate(ymd(new Date()));
  $("date").addEventListener("change", e => { if (e.target.value) openDate(e.target.value); });

  // ---- Market sessions (forex convention, DST-aware, shown in this device's time) ----
  const SESS = [
    {k:"asia", name:"Asia",   tz:"Asia/Tokyo",       start:9, end:18},
    {k:"lon",  name:"London", tz:"Europe/London",    start:8, end:17},
    {k:"us",   name:"US",     tz:"America/New_York", start:8, end:17},
  ];
  function tzOffset(ms, tz){
    const p = {}; new Intl.DateTimeFormat("en-US",{timeZone:tz,hourCycle:"h23",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"})
      .formatToParts(new Date(ms)).forEach(x => p[x.type] = x.value);
    return Date.UTC(+p.year, +p.month-1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms/1000)*1000;
  }
  function zoned(y,m,d,h,tz){ const g = Date.UTC(y,m,d,h); let t = g - tzOffset(g,tz); return g - tzOffset(t,tz); }
  function sessionWindows(date){   // [{s, a, b}] intervals overlapping the selected local day, Mon–Fri market days
    const base = parseYmd(date), out = [];
    for (const S of SESS) for (let o = -1; o <= 1; o++){
      const d = new Date(base); d.setDate(d.getDate()+o);
      const wd = d.getDay(); if (wd === 0 || wd === 6) continue;
      out.push({s:S, a: zoned(d.getFullYear(), d.getMonth(), d.getDate(), S.start, S.tz), b: zoned(d.getFullYear(), d.getMonth(), d.getDate(), S.end, S.tz)});
    }
    const day0 = base.getTime(), day1 = new Date(base.getFullYear(), base.getMonth(), base.getDate()+1).getTime();
    return out.filter(w => w.a < day1 && w.b > day0);
  }
  const hm = ms => { const d = new Date(ms); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
  function paintSessions(){
    const on = tab === "ms"; const wins = on ? sessionWindows(curDate) : [];
    const base = parseYmd(curDate);
    for (let h = 0; h < 24; h++) for (let q = 0; q < 4; q += 2){
      const ta = areas[h+"-"+q], td = ta.parentNode, tags = td.firstChild;
      const s = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, q*15).getTime(), e = s + 30*60000;
      const hit = []; for (const w of wins) if (s < w.b && e > w.a && !hit.includes(w.s)) hit.push(w.s);
      tags.textContent = "";
      hit.forEach(S => { const p = document.createElement("span"); p.className = "pill p-"+S.k; p.textContent = S.name; tags.appendChild(p); });
      if (!on){ td.style.background = ""; tint(h+"-"+q); continue; }
      td.style.background = !hit.length ? "" : hit.length === 1 ? "var(--"+hit[0].k+")"
        : "linear-gradient(90deg," + hit.map((S,i) => "var(--"+S.k+") "+(i*100/hit.length)+"% "+((i+1)*100/hit.length)+"%").join(",") + ")";
      grow(ta);
    }
    const lg = $("legend"); lg.textContent = "";
    if (!on){ syncHdr(); return; }
    if (!wins.length){ lg.textContent = "Weekend – forex sessions closed"; syncHdr(); return; }
    SESS.forEach(S => {
      const ws = wins.filter(w => w.s === S); if (!ws.length) return;
      const span = document.createElement("span"); const p = document.createElement("span");
      p.className = "pill p-"+S.k; p.textContent = S.name; span.appendChild(p);
      span.appendChild(document.createTextNode(" " + ws.map(w => hm(w.a) + "–" + hm(w.b)).join(", ")));
      lg.appendChild(span);
    });
    const note = document.createElement("span"); note.textContent = "(your local time)"; lg.appendChild(note);
    syncHdr();
  }


  // ---- Hrs: live countdown to each session's end (or next open) ----
  const HCOL = {asia:"#d97706", lon:"#2563eb", us:"#db2777"}, HNAME = {asia:"Asia", lon:"London", us:"NY"};
  function zDate(ms, tz){
    const p = {}; new Intl.DateTimeFormat("en-US", {timeZone: tz, year:"numeric", month:"2-digit", day:"2-digit"})
      .formatToParts(new Date(ms)).forEach(x => p[x.type] = x.value);
    return {y: +p.year, m: +p.month - 1, d: +p.day};
  }
  function sessWindow(S, now){   // current or next Mon–Fri window in the session's own zone
    const b0 = zDate(now, S.tz);
    for (let o = -1; o <= 7; o++){
      const day = new Date(Date.UTC(b0.y, b0.m, b0.d + o)), wd = day.getUTCDay(); if (wd === 0 || wd === 6) continue;
      const a = zoned(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), S.start, S.tz);
      const b = zoned(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), S.end, S.tz);
      if (now < b) return {a, b, open: now >= a};
    }
  }
  const hms = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return pad(Math.floor(s / 3600)) + ":" + pad(Math.floor(s % 3600 / 60)) + ":" + pad(s % 60); };
  const hEls = {};
  SESS.forEach(S => {
    const r = document.createElement("div"); r.className = "hrow"; r.style.setProperty("--hc", HCOL[S.k]);
    r.innerHTML = '<div class="nm"><h2>' + HNAME[S.k] + '<span class="hst"></span></h2><small></small></div><div class="t"><div class="lbl"></div><div class="v"></div></div>';
    $("hList").appendChild(r);
    hEls[S.k] = {r, st: r.querySelector(".hst"), sm: r.querySelector("small"), lbl: r.querySelector(".lbl"), v: r.querySelector(".v")};
  });
  function hrsTick(){
    if (tab !== "hrs") return;
    const now = Date.now();
    $("hNow").textContent = new Date(now).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit", second:"2-digit"});
    SESS.forEach(S => {
      const w = sessWindow(S, now), e = hEls[S.k];
      e.r.className = "hrow " + (w.open ? "open" : "closed");
      e.st.textContent = w.open ? "OPEN" : "CLOSED";
      const sameDay = new Date(now).toDateString() === new Date(w.a).toDateString();
      e.sm.textContent = (sameDay ? "" : new Date(w.a).toLocaleDateString([], {weekday:"short"}) + " ") + hm(w.a) + " – " + hm(w.b) + " your time";
      e.lbl.textContent = w.open ? "Ends in" : "Opens in";
      e.v.textContent = hms((w.open ? w.b : w.a) - now);
    });
  }
  setInterval(hrsTick, 1000);

  // ---- Hrs: study session counter (per-day actual + target, stored per month) ----
  const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const dLabel = d => { const x = parseYmd(d); return pad(x.getDate()) + "-" + MON[x.getMonth()] + "-" + String(x.getFullYear()).slice(2); };
  const mLabel = ym => MON[+ym.slice(5, 7) - 1] + "-" + ym.slice(2, 4);
  let study = {}, sGoal = 20000, sMode = "month", sMonth = ymd(new Date()).slice(0, 7), sFrom = null, sTo = null, sLoaded = false, sRefs = null;
  const sTimers = {}, sChains = {};
  const sGet = d => (study[d.slice(0, 7)] || {})[d] || {};
  function sMsg(t, err){ const e = $("sMsg"); e.textContent = t; e.style.color = err ? "#dc2626" : ""; }
  function sSet(d, k, v){
    const ym = d.slice(0, 7), m = study[ym] = study[ym] || {}, e = m[d] = Object.assign({}, m[d]);
    if (v) e[k] = v; else delete e[k];
    if (!e.a && !e.t) delete m[d];
    sSave(ym);
  }
  function sSave(ym){
    clearTimeout(sTimers[ym]); sMsg("Saving…");
    const id = sTimers[ym] = setTimeout(() => {
      const body = {days: Object.assign({}, study[ym] || {}), updated: Date.now()};
      sChains[ym] = (sChains[ym] || Promise.resolve()).then(() => backend.setDoc("study-" + ym, body))
        .then(() => { if (sTimers[ym] === id) delete sTimers[ym]; if (!Object.keys(sTimers).length) sMsg(backend.label); })
        .catch(() => sMsg("Save failed – check connection", true));
    }, 500);
  }
  function sRange(){
    if (sMode === "month"){ const [y, m] = sMonth.split("-").map(Number); return [sMonth + "-01", ymd(new Date(y, m, 0))]; }
    let f = sFrom || ymd(new Date()), t = sTo || f; if (f > t) [f, t] = [t, f]; return [f, t];
  }
  async function loadStudy(){
    if (!backend) return;
    renderStudy(); sMsg("Loading…");
    try {
      const docs = await backend.listAll(), s = {};
      docs.forEach(d => {
        if (/^study-\d{4}-\d{2}$/.test(d.id) && d.data && d.data.days) s[d.id.slice(6)] = Object.assign({}, d.data.days);
        if (d.id === "_study" && d.data && +d.data.goal > 0) sGoal = +d.data.goal;
      });
      Object.keys(sTimers).forEach(k => { if (study[k]) s[k] = study[k]; });   // keep unsent local edits
      study = s; sLoaded = true; renderStudy(); sMsg(backend.label);
    } catch(e){ sMsg("Couldn't load – reopen the tab to retry", true); }
  }
  function renderStudy(){
    $("sGoal").value = sGoal; $("sGoal").disabled = !sLoaded; $("sMonth").value = sMonth;
    const [from, to] = sRange(); $("sFrom").value = from; $("sTo").value = to;
    $("sMonthW").hidden = sMode !== "month"; $("sRangeW").hidden = sMode !== "range";
    document.querySelectorAll("#sMode button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.m === sMode)));
    const B = $("sBody"), today = ymd(new Date()); B.textContent = ""; sRefs = {months: {}, from, to};
    const row = cls => { const tr = document.createElement("tr"); if (cls) tr.className = cls; B.appendChild(tr); return tr; };
    const cell = (tr, txt, cls) => { const c = document.createElement("td"); if (cls) c.className = cls; if (txt != null) c.textContent = txt; tr.appendChild(c); return c; };
    let n = 0;
    for (let d = from; d <= to && n < 400; d = addDays(d, 1), n++){
      const ym = d.slice(0, 7), tr = row(d === today ? "today" : "");
      cell(tr, dLabel(d), "sd");
      const c = cell(tr, null, "num"), box = document.createElement("div"); box.className = "ctr";
      const minus = document.createElement("button"); minus.type = "button"; minus.textContent = "−"; minus.setAttribute("aria-label", "Decrease " + dLabel(d));
      const val = document.createElement("span"); val.className = "cv";
      const plus = document.createElement("button"); plus.type = "button"; plus.textContent = "+"; plus.setAttribute("aria-label", "Increase " + dLabel(d));
      box.append(minus, val, plus); c.appendChild(box);
      const tc = cell(tr, null, "num"), inp = document.createElement("input");
      inp.type = "number"; inp.min = "0"; inp.step = "1"; inp.inputMode = "numeric"; inp.className = "tin"; inp.setAttribute("aria-label", "Target for " + dLabel(d));
      tc.appendChild(inp);
      const e = sGet(d); val.textContent = e.a || 0; inp.value = e.t || "";
      minus.disabled = plus.disabled = inp.disabled = !sLoaded;
      minus.onclick = () => { const v = Math.max(0, (sGet(d).a || 0) - 1); sSet(d, "a", v); val.textContent = v; sTotals(); };
      plus.onclick = () => { const v = (sGet(d).a || 0) + 1; sSet(d, "a", v); val.textContent = v; sTotals(); };
      inp.addEventListener("change", () => { const v = Math.max(0, Math.floor(+inp.value || 0)); inp.value = v || ""; sSet(d, "t", v); sTotals(); });
      const next = addDays(d, 1);
      if (next.slice(0, 7) !== ym || next > to){ const mr = row("sub"); cell(mr, mLabel(ym)); sRefs.months[ym] = {a: cell(mr, "", "num"), t: cell(mr, "", "num")}; }
    }
    const tr = row("tot"); cell(tr, "Total"); sRefs.total = {a: cell(tr, "", "num"), t: cell(tr, "", "num")};
    sTotals();
  }
  function sTotals(){
    if (!sRefs) return;
    const mt = {}; let A = 0, T = 0;
    for (let d = sRefs.from; d <= sRefs.to; d = addDays(d, 1)){
      const e = sGet(d), m = mt[d.slice(0, 7)] = mt[d.slice(0, 7)] || {a: 0, t: 0};
      m.a += e.a || 0; m.t += e.t || 0; A += e.a || 0; T += e.t || 0;
    }
    const put = (ref, a, t) => { ref.a.textContent = a.toLocaleString() + (t ? " (" + Math.round(a * 100 / t) + "%)" : ""); ref.t.textContent = t.toLocaleString(); };
    for (const ym in sRefs.months) put(sRefs.months[ym], mt[ym].a, mt[ym].t);
    put(sRefs.total, A, T);
    let all = 0; for (const ym in study) for (const d in study[ym]) all += study[ym][d].a || 0;
    $("sDone").textContent = all.toLocaleString();
    $("sLeft").textContent = Math.max(0, sGoal - all).toLocaleString();
    $("sPct").textContent = (sGoal ? all * 100 / sGoal : 0).toFixed(1) + "%";
    $("sBar").style.width = Math.min(100, sGoal ? all * 100 / sGoal : 0) + "%";
  }
  document.querySelectorAll("#sMode button").forEach(b => b.onclick = () => {
    if (b.dataset.m === "range" && sMode === "month"){ const [f, t] = sRange(); sFrom = f; sTo = t; }
    sMode = b.dataset.m; renderStudy();
  });
  const sShift = n => { const [y, m] = sMonth.split("-").map(Number); sMonth = ymd(new Date(y, m - 1 + n, 1)).slice(0, 7); renderStudy(); };
  $("sPrev").onclick = () => sShift(-1); $("sNext").onclick = () => sShift(1);
  $("sThis").onclick = () => { sMonth = ymd(new Date()).slice(0, 7); renderStudy(); };
  $("sMonth").addEventListener("change", e => { if (/^\d{4}-\d{2}$/.test(e.target.value)){ sMonth = e.target.value; renderStudy(); } });
  $("sFrom").addEventListener("change", e => { if (e.target.value){ sFrom = e.target.value; renderStudy(); } });
  $("sTo").addEventListener("change", e => { if (e.target.value){ sTo = e.target.value; renderStudy(); } });
  $("sGoal").addEventListener("change", e => {
    const v = Math.max(1, Math.floor(+e.target.value || 0)); sGoal = v; e.target.value = v; sTotals();
    if (backend) backend.setDoc("_study", {goal: v, updated: Date.now()}).catch(() => sMsg("Couldn't save the goal – check connection", true));
  });

  // ---- Stay Hard: dropdown picker with a saved, editable list of values ----
  let opts = [], optsChain = Promise.resolve(), pkKey = null, pkCell = null;
  const lc = x => x.toLowerCase();
  const hue = v => { let h = 2166136261; for (const c of lc(v.trim())) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return Math.round(((h % 1000) / 1000) * 24) * 15 % 360; };
  const colorOf = v => lc(v.trim()) === "wasted" ? "hsl(0 80% var(--chipL))" : "hsl(" + hue(v) + " 70% var(--chipL))";
  function tint(k){
    if (tab !== "stay") return; const v = slotVals(k);
    areas[k].parentNode.style.background = !v.length ? "" : v.length === 1 ? colorOf(v[0])
      : "linear-gradient(90deg," + colorOf(v[0]) + " 50%," + colorOf(v[1]) + " 50%)";
  }
  function setValue(k, v){   // one stored quarter-hour
    if ((cells[k] || "") === v) return;
    cells[k] = v; dirty.add(k); show(k); scheduleSave();
  }
  function setSlot(k, v){ slotOf(k).forEach(x => setValue(x, v)); }   // a whole 30-minute slot
  function saveOpts(){
    const list = opts.slice();
    optsChain = optsChain.then(() => backend.saveOpts(list)).catch(() => setStatus("Couldn't save the list – check connection", true));
  }
  function addOpt(v){ if (!opts.some(o => lc(o) === lc(v))){ opts = opts.concat(v).sort((a,b) => a.localeCompare(b, undefined, {sensitivity:"base"})); saveOpts(); } }
  function delOpt(v){ opts = opts.filter(o => o !== v); saveOpts(); }
  let pk = null;   // active picker config
  function renderPicker(){
    if (!pk) return;
    const L = $("pkL"), q = $("pkQ").value.trim(), cur = pk.cur(), base = pk.list();
    L.textContent = "";
    const row = (label, cls, onPick, delVal) => {
      const r = document.createElement("div"); r.className = "pk-r";
      const b = document.createElement("button"); b.className = "opt " + (cls || ""); b.type = "button";
      if (cls !== "add"){ const d = document.createElement("span"); d.className = "dot"; d.style.background = pk.color(label); b.appendChild(d); }
      b.appendChild(document.createTextNode(cls === "add" ? "+ Add “" + label + "”" : label));
      if (cls === "cur") b.appendChild(document.createTextNode("  ✓"));
      b.onclick = onPick; r.appendChild(b);
      if (delVal != null){
        const x = document.createElement("button"); x.className = "del"; x.type = "button"; x.textContent = "✕"; x.title = "Remove from list";
        x.onclick = ev => { ev.stopPropagation(); if (x.classList.contains("arm")){ pk.del(delVal); renderPicker(); } else { x.classList.add("arm"); x.textContent = "Remove"; setTimeout(() => { x.classList.remove("arm"); x.textContent = "✕"; }, 2500); } };
        r.appendChild(x);
      }
      L.appendChild(r);
    };
    let list = base.slice();
    if (cur && !list.some(o => lc(o) === lc(cur))) list.unshift(cur);
    if (q) list = list.filter(o => lc(o).includes(lc(q)));
    list.forEach(o => row(o, lc(o) === lc(cur) ? "cur" : "", () => choose(o), base.includes(o) ? o : null));
    if (q && !base.some(o => lc(o) === lc(q))) row(q, "add", () => choose(q));
    if (!L.children.length){
      const e = document.createElement("div"); e.className = "pk-e";
      e.textContent = base.length ? "No match – type a new value above" : "Your list is empty – type a value above to add it";
      L.appendChild(e);
    }
  }
  function choose(v){ const c = pk; if (!c) return; c.pick(v); closePicker(); if (c.focusEl) c.focusEl.focus({preventScroll:true}); }
  function openPicker(cfg, td){
    pk = cfg;
    $("pkT").textContent = cfg.title;
    $("pkQ").value = ""; $("pk").hidden = false; $("pkB").hidden = false; renderPicker();
    if (window.innerWidth > 600){
      const P = $("pk"), r = td.getBoundingClientRect(), w = P.offsetWidth, ht = P.offsetHeight;
      P.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + "px";
      P.style.top = (r.bottom + ht + 8 < window.innerHeight ? r.bottom + 4 : Math.max(8, r.top - ht - 4)) + "px";
    }
    if (!matchMedia("(pointer:coarse)").matches) $("pkQ").focus();
  }
  function openStayPicker(k, td){
    pkKey = k;
    const [h, q] = k.split("-").map(Number);
    openPicker({
      title: "Hour " + (h+1) + " · " + pad(h) + ":" + pad(q*15) + "–" + (q === 2 ? pad((h+1)%24) + ":00" : pad(h) + ":30"),
      list: () => opts, cur: () => { const [a, b] = slotOf(k).map(cellVal); return a === b ? a : ""; }, color: colorOf,
      pick: v => { addOpt(v); setSlot(k, v); }, del: v => delOpt(v), clear: () => setSlot(k, ""), focusEl: areas[k]
    }, td);
  }
  function closePicker(){ const was = pkKey; pk = null; pkKey = null; $("pk").hidden = true; $("pkB").hidden = true; if (was) autoWaste(); else setTimeout(cxAutoFill, 0); }
  $("pkQ").addEventListener("input", renderPicker);
  $("pkQ").addEventListener("keydown", e => {
    if (e.key === "Escape"){ closePicker(); return; }
    if (e.key !== "Enter" || !pk) return; e.preventDefault();
    const q = $("pkQ").value.trim(); if (!q) return;
    choose(pk.list().find(o => lc(o) === lc(q)) || q);
  });
  $("pkX").onclick = closePicker; $("pkB").onclick = closePicker;
  $("pkClr").onclick = () => { if (pk){ const c = pk; c.clear(); closePicker(); if (c.focusEl) c.focusEl.focus({preventScroll:true}); } };
  document.addEventListener("keydown", e => { if (e.key === "Escape" && pk) closePicker(); });
  window.addEventListener("resize", () => { if (pk && window.innerWidth > 600) closePicker(); });

  // ---- Tabs ----
  function showTab(t){
    tab = t;
    document.body.classList.toggle("ms", t === "ms"); document.body.classList.toggle("rep", t === "rep"); document.body.classList.toggle("cx", t === "cx"); document.body.classList.toggle("hrs", t === "hrs");
    document.querySelectorAll(".tab").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === t)));
    $("title").textContent = t === "ms" ? "Sessions" : t === "rep" ? "Report" : t === "cx" ? "Compounding effect" : t === "hrs" ? "Hrs" : "Stay Hard";
    if (t === "hrs") hrsTick();
    closePicker(); setEditable(editable);
    syncHdr();
  }
  const HASH = {stay:"stay-hard", ms:"market-sessions", rep:"report", cx:"compounding-effect", hrs:"hrs"};
  const tabFromHash = () => { const h = location.hash.slice(1); const t = Object.keys(HASH).find(k => HASH[k] === h); return t && !$("tab-" + t).hidden ? t : "cx"; };
  async function switchTab(t){
    if (t === tab) return;
    if (dirty.size) await flush();
    showTab(t);
    try { history.replaceState(null, "", "#" + HASH[t]); } catch(e){ location.hash = HASH[t]; }
    if (t === "rep") runReport(); else if (t === "cx") loadCx(); else if (t === "hrs"){ hrsTick(); loadStudy(); } else openDate(curDate);
  }
  document.querySelectorAll(".tab").forEach(b => b.onclick = () => switchTab(b.dataset.tab));
  window.addEventListener("hashchange", () => switchTab(tabFromHash()));

  // ---- Report: time spent per unique Stay Hard value (1 block = 30 min) ----
  let rPer = "day", rAnchor = ymd(new Date()), rFrom = null, rTo = null, rSeq = 0;
  const fmtDur = blocks => { const m = blocks * 15, h = Math.floor(m / 60), mm = m % 60; return h ? h + "h" + (mm ? " " + mm + "m" : "") : mm + "m"; };
  function rRange(){
    const a = parseYmd(rAnchor);
    if (rPer === "day") return [rAnchor, rAnchor];
    if (rPer === "week"){ const s = new Date(a); s.setDate(a.getDate() - ((a.getDay() + 6) % 7)); const e = new Date(s); e.setDate(s.getDate() + 6); return [ymd(s), ymd(e)]; }
    if (rPer === "month") return [ymd(new Date(a.getFullYear(), a.getMonth(), 1)), ymd(new Date(a.getFullYear(), a.getMonth() + 1, 0))];
    let f = rFrom || rAnchor, t = rTo || rAnchor; if (f > t) [f, t] = [t, f]; return [f, t];
  }
  function rStep(n){
    const a = parseYmd(rAnchor);
    if (rPer === "day") a.setDate(a.getDate() + n);
    else if (rPer === "week") a.setDate(a.getDate() + 7*n);
    else if (rPer === "month") a.setMonth(a.getMonth() + n, 1);
    rAnchor = ymd(a); runReport();
  }
  const fmtD = (d, o) => parseYmd(d).toLocaleDateString(undefined, o || {day:"numeric", month:"short", year:"numeric"});
  async function runReport(){
    if (!backend) return;
    const seq = ++rSeq;
    const [from, to] = rRange();
    $("rDate").value = rAnchor; $("rFrom").value = from; $("rTo").value = to;
    $("rNav").hidden = rPer === "custom"; $("rCustom").hidden = rPer !== "custom";
    document.querySelectorAll("#rPer button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.p === rPer)));
    $("rLabel").textContent = rPer === "day" ? fmtD(from, {weekday:"long", day:"numeric", month:"long", year:"numeric"})
      : rPer === "month" ? fmtD(from, {month:"long", year:"numeric"}) : fmtD(from) + " – " + fmtD(to);
    $("rBody").innerHTML = '<tr><td colspan="5" class="rnote">Loading…</td></tr>'; $("rTiles").textContent = ""; $("rNote").textContent = "";
    $("rcHead").textContent = ""; $("rcBody").textContent = ""; $("rcNote").textContent = "";
    let docs;
    try { if (dirty.size) await flush(); docs = await backend.listAll(); }
    catch(e){ if (seq === rSeq) $("rBody").innerHTML = '<tr><td colspan="5" class="rnote">Couldn\'t load data – check connection and press Refresh.</td></tr>'; return; }
    if (seq !== rSeq) return;
    const now = Date.now(), counts = new Map(); let days = 0, total = 0, filledByRule = 0;
    let nDays = 0; for (let d = parseYmd(from); ymd(d) <= to; d.setDate(d.getDate() + 1)) nDays++;
    for (const {id, cells: c} of docs){
      if (!/^\d{4}-\d{2}-\d{2}$/.test(id) || id < from || id > to) continue;
      const vals = Object.values(c || {}).filter(v => typeof v === "string" && v.trim());
      if (!vals.length) continue;
      days++; const base = parseYmd(id);
      for (let h = 0; h < 24; h++) for (let q = 0; q < 4; q++){
        let v = (c[h+"-"+q] || "").trim();
        if (!v){
          if (now < wasteAt(id)) continue;
          v = "Wasted"; filledByRule++;
        }
        const key = lc(v), cur = counts.get(key) || {name: v, n: 0}; cur.n++; counts.set(key, cur); total++;
      }
    }
    const rows = [...counts.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
    const tiles = [["Tracked time", fmtDur(total)], ["Days with entries", days + " of " + nDays], ["Unique values", String(rows.length)]];
    if (rows.length) tiles.push(["Top value", rows[0].name + " · " + fmtDur(rows[0].n)]);
    const w = rows.find(r => lc(r.name) === "wasted"); tiles.push(["Wasted", w ? fmtDur(w.n) + " (" + Math.round(w.n*100/total) + "%)" : "0m"]);
    const T = $("rTiles"); T.textContent = "";
    tiles.forEach(([k, v]) => { const d = document.createElement("div"); d.className = "tile"; const a = document.createElement("div"); a.className = "k"; a.textContent = k; const b = document.createElement("div"); b.className = "v"; b.textContent = v; b.title = v; d.append(a, b); T.appendChild(d); });
    const B = $("rBody"); B.textContent = "";
    if (!rows.length){ B.innerHTML = '<tr><td colspan="5" class="rnote">No Stay Hard entries in this period.</td></tr>'; }
    const max = rows.length ? rows[0].n : 1;
    rows.forEach(r => {
      const tr = document.createElement("tr");
      const td0 = document.createElement("td"); const nm = document.createElement("div"); nm.className = "nm";
      const dot = document.createElement("span"); dot.className = "dot"; dot.style.background = colorOf(r.name);
      const t = document.createElement("span"); t.textContent = r.name; nm.append(dot, t); td0.appendChild(nm);
      const mk = (txt, cls) => { const td = document.createElement("td"); td.className = cls; td.textContent = txt; return td; };
      const bc = document.createElement("td"); bc.className = "barc"; const o = document.createElement("div"); o.className = "bar-o"; const i = document.createElement("div"); i.className = "bar-i"; i.style.width = (r.n*100/max) + "%"; o.appendChild(i); bc.appendChild(o);
      tr.append(td0, mk(String(r.n/2), "num"), mk(fmtDur(r.n), "num"), mk((r.n*100/total).toFixed(1) + "%", "num"), bc);
      B.appendChild(tr);
    });
    renderTaskReport(docs, from, to);
    $("rNote").textContent = "1 block = 30 minutes. Only days with at least one entry are counted. Blank blocks count as Wasted once that day reaches 23:58" + (filledByRule ? " (" + fmtDur(filledByRule) + " in this period)." : ".") + " Before 23:58 today, blank blocks are not counted.";
  }
  document.querySelectorAll("#rPer button").forEach(b => b.onclick = () => {
    if (rPer === "custom" && b.dataset.p !== "custom") rAnchor = $("rTo").value || rAnchor;
    if (b.dataset.p === "custom"){ const [f, t] = rRange(); rFrom = f; rTo = t; }
    rPer = b.dataset.p; runReport();
  });
  $("rPrev").onclick = () => rStep(-1); $("rNext").onclick = () => rStep(1);
  $("rNow").onclick = () => { rAnchor = ymd(new Date()); runReport(); };
  $("rDate").addEventListener("change", e => { if (e.target.value){ rAnchor = e.target.value; runReport(); } });
  $("rFrom").addEventListener("change", e => { if (e.target.value){ rFrom = e.target.value; runReport(); } });
  $("rTo").addEventListener("change", e => { if (e.target.value){ rTo = e.target.value; runReport(); } });
  $("rRefresh").onclick = runReport;

  // ---- Compounding effect: tasks x dates grid with status dropdowns ----
  const DEF_STATUS = ["Done", "Not done", "NA"];
  let tasks = [], statuses = DEF_STATUS.slice(), cxMarks = {}, cxFrom = null, cxTo = null, cxSeq = 0;
  const cxSave = {}, cxTimers = {}; let tasksChain = Promise.resolve(), statChain = Promise.resolve();
  const statusColor = v => { const x = lc(v.trim()); return x === "done" ? "hsl(140 60% var(--chipL))" : x === "not done" ? "hsl(0 80% var(--chipL))" : x === "na" ? "hsl(220 12% var(--chipL))" : colorOf(v); };
  const addDays = (d, n) => { const x = parseYmd(d); x.setDate(x.getDate() + n); return ymd(x); };
  function cxDefault(){ cxTo = ymd(new Date()); cxFrom = addDays(cxTo, -30); }
  function cxDates(){ let f = cxFrom, t = cxTo; if (f > t) [f, t] = [t, f]; const out = []; for (let d = t; d >= f && out.length < 366; d = addDays(d, -1)) out.push(d); return out; }
  function saveTasks(){ const list = tasks.map(t => ({id: t.id, name: t.name, created: t.created || null})); tasksChain = tasksChain.then(() => backend.setDoc("_tasks", {items: list, updated: Date.now()})).catch(() => cxMsg("Couldn't save tasks – check connection", true)); }
  function saveStatuses(){ const list = statuses.slice(); statChain = statChain.then(() => backend.setDoc("_cstatus", {items: list, updated: Date.now()})).catch(() => cxMsg("Couldn't save the list – check connection", true)); }
  function cxMsg(t, err){ const e = $("cxStatus"); e.textContent = t; e.style.color = err ? "#dc2626" : ""; }
  function saveMarks(date){
    clearTimeout(cxTimers[date]);
    cxTimers[date] = setTimeout(() => {
      const body = Object.assign({}, cxMarks[date] || {}); cxMsg("Saving…");
      cxSave[date] = (cxSave[date] || Promise.resolve()).then(() => backend.setDoc("cx-" + date, {marks: body, updated: Date.now()}))
        .then(() => cxMsg(backend.label)).catch(() => cxMsg("Save failed – check connection", true));
    }, 400);
  }
  function setMark(date, tid, v){
    const m = cxMarks[date] = cxMarks[date] || {};
    if (v) m[tid] = v; else delete m[tid];
    saveMarks(date);
  }
  async function loadCx(){
    if (!backend) return;
    if (!cxFrom) cxDefault();
    $("cxFrom").value = cxFrom; $("cxTo").value = cxTo;
    const seq = ++cxSeq; renderCx(); cxMsg("Loading…");
    try {
      const docs = await backend.listAll(); if (seq !== cxSeq) return;
      const m = {}; docs.forEach(d => { if (/^cx-\d{4}-\d{2}-\d{2}$/.test(d.id) && d.data && d.data.marks) m[d.id.slice(3)] = Object.assign({}, d.data.marks); });
      Object.keys(cxTimers).forEach(k => { if (cxMarks[k]) m[k] = cxMarks[k]; });   // keep unsent local edits
      cxMarks = m; cxLoaded = true; renderCx(); cxMsg(backend.label); cxAutoFill();
    } catch(e){ if (seq === cxSeq) cxMsg("Couldn't load – press Refresh", true); }
  }
  function growTk(ta){ ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; }
  window.addEventListener("resize", () => { if (tab === "cx") document.querySelectorAll("#cxT .tkc textarea").forEach(growTk); });
  function renderCx(){
    if (!cxFrom) cxDefault();
    const T = $("cxT"); T.textContent = "";
    const dates = cxDates(), today = ymd(new Date());
    const thead = document.createElement("thead"), hr = document.createElement("tr");
    const th0 = document.createElement("th"); th0.className = "tk"; th0.textContent = "Task"; hr.appendChild(th0);
    dates.forEach(d => {
      const th = document.createElement("th"); const dt = parseYmd(d);
      th.className = d === today ? "today" : d > today ? "future" : "";
      th.textContent = dt.toLocaleDateString(undefined, {day:"numeric", month:"short"});
      const sm = document.createElement("small"); sm.textContent = d === today ? "Today" : dt.toLocaleDateString(undefined, {weekday:"short"}); th.appendChild(sm);
      hr.appendChild(th);
    });
    thead.appendChild(hr); T.appendChild(thead);
    const tb = document.createElement("tbody");
    if (!tasks.length){ const tr = document.createElement("tr"); const td = document.createElement("td"); td.colSpan = dates.length + 1; td.className = "cxempty"; td.textContent = "No tasks yet – add your first task above."; tr.appendChild(td); tb.appendChild(tr); }
    tasks.forEach(t => {
      const tr = document.createElement("tr");
      const th = document.createElement("th"); th.className = "tk"; const wrap = document.createElement("div"); wrap.className = "tkc";
      const hd = document.createElement("span"); hd.className = "grip"; hd.textContent = "⠿"; hd.title = "Drag to reorder"; hd.setAttribute("aria-label", "Drag to reorder " + t.name);
      hd.tabIndex = 0; tr.dataset.id = t.id; dragify(hd, tr);
      hd.addEventListener("keydown", e => { if (e.key === "ArrowUp" || e.key === "ArrowDown"){ e.preventDefault(); moveTask(t.id, e.key === "ArrowUp" ? -1 : 1); const g = document.querySelector('#cxT tr[data-id="' + t.id + '"] .grip'); if (g) g.focus(); } });
      const inp = document.createElement("textarea"); inp.rows = 1; inp.setAttribute("autocomplete", "off"); inp.value = t.name; inp.setAttribute("aria-label", "Task name");
      inp.addEventListener("change", () => { const v = inp.value.trim(); if (!v){ inp.value = t.name; return; } if (v !== t.name){ t.name = v; saveTasks(); } });
      inp.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); inp.blur(); } if (e.key === "Escape"){ inp.value = t.name; growTk(inp); inp.blur(); } });
      inp.addEventListener("input", () => { if (/\n/.test(inp.value)) inp.value = inp.value.replace(/\s*\n\s*/g, " "); growTk(inp); });
      const del = document.createElement("button"); del.className = "del"; del.type = "button"; del.textContent = "✕"; del.title = "Delete task";
      del.onclick = () => { if (del.classList.contains("arm")){ tasks = tasks.filter(x => x.id !== t.id); saveTasks(); renderCx(); } else { del.classList.add("arm"); del.textContent = "Delete"; setTimeout(() => { del.classList.remove("arm"); del.textContent = "✕"; }, 2500); } };
      wrap.append(hd, inp, del); th.appendChild(wrap); tr.appendChild(th);
      dates.forEach(d => {
        const td = document.createElement("td"); const b = document.createElement("button"); b.className = "st"; b.type = "button";
        const v = (cxMarks[d] || {})[t.id] || ""; b.textContent = v; td.style.background = v ? statusColor(v) : "";
        b.setAttribute("aria-label", t.name + ", " + d + (v ? ", " + v : ""));
        b.onclick = () => openPicker({
          title: t.name + " · " + parseYmd(d).toLocaleDateString(undefined, {weekday:"short", day:"numeric", month:"short"}),
          list: () => statuses, cur: () => (cxMarks[d] || {})[t.id] || "", color: statusColor,
          pick: val => { if (!statuses.some(o => lc(o) === lc(val))){ statuses = statuses.concat(val); saveStatuses(); } setMark(d, t.id, val); b.textContent = val; td.style.background = statusColor(val); },
          del: val => { statuses = statuses.filter(o => o !== val); saveStatuses(); },
          clear: () => { setMark(d, t.id, ""); b.textContent = ""; td.style.background = ""; }, focusEl: b
        }, td);
        td.appendChild(b); tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    T.appendChild(tb);
    T.querySelectorAll(".tkc textarea").forEach(growTk);
  }
  $("cxAddF").addEventListener("submit", e => {
    e.preventDefault(); const v = $("cxAdd").value.trim(); if (!v) return;
    tasks.push({id: "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: v, created: ymd(new Date())}); saveTasks();
    $("cxAdd").value = ""; renderCx();
  });
  $("cxFrom").addEventListener("change", e => { if (e.target.value){ cxFrom = e.target.value; renderCx(); cxAutoFill(); } });
  $("cxTo").addEventListener("change", e => { if (e.target.value){ cxTo = e.target.value; renderCx(); cxAutoFill(); } });
  $("cxReset").onclick = () => { cxDefault(); $("cxFrom").value = cxFrom; $("cxTo").value = cxTo; renderCx(); cxAutoFill(); };
  $("cxRefresh").onclick = loadCx;
  document.addEventListener("visibilitychange", () => { if (!document.hidden && tab === "cx" && !Object.keys(cxTimers).length) loadCx(); });

  // drag to reorder (pointer events: works with mouse and touch)
  function moveTask(id, delta){
    const i = tasks.findIndex(t => t.id === id), j = i + delta; if (i < 0 || j < 0 || j >= tasks.length) return;
    const [t] = tasks.splice(i, 1); tasks.splice(j, 0, t); saveTasks(); renderCx();
  }
  function dragify(handle, tr){
    let active = false, target = -1, scrollT = null, lastY = 0;
    const rows = () => [...tr.parentNode.querySelectorAll("tr[data-id]")];
    const mark = y => {
      const rs = rows(); target = rs.length;
      for (let i = 0; i < rs.length; i++){ const b = rs[i].getBoundingClientRect(); if (y < b.top + b.height/2){ target = i; break; } }
      rs.forEach((r, i) => { r.classList.toggle("drop-before", i === target); r.classList.toggle("drop-after", target === rs.length && i === rs.length - 1); });
    };
    const edge = () => { if (!active) return; const m = 60; if (lastY < m) window.scrollBy(0, -12); else if (lastY > window.innerHeight - m) window.scrollBy(0, 12); mark(lastY); scrollT = requestAnimationFrame(edge); };
    handle.addEventListener("pointerdown", e => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault(); active = true; lastY = e.clientY; handle.setPointerCapture(e.pointerId);
      tr.classList.add("dragging"); document.body.classList.add("dragmode"); mark(e.clientY); scrollT = requestAnimationFrame(edge);
    });
    handle.addEventListener("pointermove", e => { if (active){ lastY = e.clientY; mark(e.clientY); } });
    const end = commit => {
      if (!active) return; active = false; cancelAnimationFrame(scrollT);
      const rs = rows(); rs.forEach(r => r.classList.remove("drop-before", "drop-after", "dragging")); document.body.classList.remove("dragmode");
      if (!commit) return;
      const from = rs.indexOf(tr); let to = target; if (to > from) to--;
      if (to !== from && from >= 0){ const [t] = tasks.splice(from, 1); tasks.splice(to, 0, t); saveTasks(); renderCx(); }
    };
    handle.addEventListener("pointerup", () => end(true));
    handle.addEventListener("pointercancel", () => end(false));
  }

  // past days with no status become "Not done" (from the day each task was added)
  const NOT_DONE = "Not done";
  function taskStart(t, marksByDate){
    if (t.created) return t.created;
    let first = null; for (const d in marksByDate) if ((marksByDate[d] || {})[t.id] && (!first || d < first)) first = d;
    return first || ymd(new Date());
  }
  let cxLoaded = false;
  function cxAutoFill(){
    if (!backend || !cxLoaded || tab !== "cx" || pk) return;
    const today = ymd(new Date()); let fixed = false, n = 0;
    tasks.forEach(t => { if (!t.created){ t.created = taskStart(t, cxMarks); fixed = true; } });
    if (fixed) saveTasks();
    const dates = cxDates().filter(d => d < today);
    for (const d of dates) for (const t of tasks){
      if (d < t.created || (cxMarks[d] || {})[t.id]) continue;
      (cxMarks[d] = cxMarks[d] || {})[t.id] = NOT_DONE; n++; saveMarks(d);
    }
    if (n){
      if (!statuses.some(o => lc(o) === lc(NOT_DONE))){ statuses = statuses.concat(NOT_DONE); saveStatuses(); }
      if (!(document.activeElement && document.activeElement.closest && document.activeElement.closest("#cxT"))) renderCx();
    }
  }
  setInterval(cxAutoFill, 20000);

  function renderTaskReport(docs, from, to){
    const today = ymd(new Date()), cols = statuses.slice(), all = {};
    for (const d of docs) if (/^cx-\d{4}-\d{2}-\d{2}$/.test(d.id) && d.data && d.data.marks) all[d.id.slice(3)] = d.data.marks;
    if (!cols.some(c => lc(c) === lc(NOT_DONE))) cols.push(NOT_DONE);
    const per = new Map(), H = $("rcHead"), B = $("rcBody"); H.textContent = ""; B.textContent = "";
    let auto = 0;
    tasks.forEach(t => {
      const o = {}, start = taskStart(t, all);
      for (let d = from; d <= to; d = addDays(d, 1)){
        let v = (all[d] || {})[t.id];
        if (typeof v !== "string" || !v.trim()){ if (d < today && d >= start){ v = NOT_DONE; auto++; } else continue; }
        let key = cols.find(c => lc(c) === lc(v)); if (!key){ key = v; cols.push(v); }
        o[key] = (o[key] || 0) + 1;
      }
      per.set(t.id, o);
    });
    const hr = document.createElement("tr"); ["Task", ...cols, "Total days"].forEach((c, i) => { const th = document.createElement("th"); th.textContent = c; if (i) th.className = "num"; hr.appendChild(th); }); H.appendChild(hr);
    if (!tasks.length){ B.innerHTML = '<tr><td class="rnote" colspan="9">No tasks yet – add them in the Compounding effect tab.</td></tr>'; return; }
    tasks.forEach(t => {
      const o = per.get(t.id), total = cols.reduce((a, c) => a + (o[c] || 0), 0);
      const tr = document.createElement("tr"); const td0 = document.createElement("td"); td0.textContent = t.name; td0.style.fontWeight = "650"; tr.appendChild(td0);
      cols.forEach(c => {
        const td = document.createElement("td"); td.className = "num"; const n = o[c] || 0; td.textContent = String(n);
        const sm = document.createElement("small"); sm.textContent = total ? "(" + Math.round(n*100/total) + "%)" : "(–)"; td.appendChild(sm);
        if (n) td.style.background = statusColor(c); tr.appendChild(td);
      });
      const tdm = document.createElement("td"); tdm.className = "num"; tdm.textContent = String(total); tr.appendChild(tdm);
      B.appendChild(tr);
    });
    $("rcNote").textContent = "Each cell is one day. Percentages are out of the task's total days in this period. Past days with no status count as Not done, starting from the day the task was added. Today counts once it is marked.";
  }


  // ---- Backends: synced (Firebase, private per user) or local fallback ----
  function localBackend(){
    const K = "planner:";
    return {
      label: "Saved on this device only (not synced)",
      load(date, cb){ let d = {}; try { d = JSON.parse(localStorage.getItem(K+date) || "{}"); } catch(e){} cb(d && d.cells && typeof d.cells === "object" ? d.cells : d, true); return () => {}; },
      async save(date, body){ localStorage.setItem(K+date, JSON.stringify(body)); },
      loadOpts(cb){ let d = []; try { d = JSON.parse(localStorage.getItem(K+"_options") || "[]"); } catch(e){} cb(Array.isArray(d) ? d : []); },
      async saveOpts(list){ localStorage.setItem(K+"_options", JSON.stringify(list)); },
      async listAll(){ const out = []; for (let i = 0; i < localStorage.length; i++){ const k = localStorage.key(i); if (k && k.startsWith(K)) { try { const v = JSON.parse(localStorage.getItem(k)); out.push({id: k.slice(K.length), cells: v, data: v}); } catch(e){} } } return out; },
      async setDoc(id, body){ localStorage.setItem(K+id, JSON.stringify(body)); },
      async getDoc(id){ try { return JSON.parse(localStorage.getItem(K+id) || "null"); } catch(e){ return null; } },
      async getCells(date){ const d = await this.getDoc(date); return (d && d.cells && typeof d.cells === "object") ? d.cells : (d || {}); },
      watch(id, cb){ let d = null; try { d = JSON.parse(localStorage.getItem(K+id) || "null"); } catch(e){} cb(d); }
    };
  }
  async function init(){
    showTab(tabFromHash());
    $("date").value = curDate; label(); paintNow(true); paintSessions();
    let db = null, uid = null;
    try {
      if (window.claude && claude.use){
        db = await claude.use("db");
        const user = await claude.use("user");
        uid = user ? await user.id() : null;
      }
    } catch(e){ db = null; }
    if (db && uid){
      const col = db.collection("data/users/" + uid);
      backend = {
        label: "Synced ✓",
        load(date, cb, onErr){
          return col.doc(date).onSnapshot(s => {
            if (s.metadata.hasPendingWrites) return;
            const d = s.exists ? s.data() : null;
            cb(d && d.cells ? d.cells : {}, !s.metadata.fromCache);
          }, onErr);
        },
        save(date, body){ return col.doc(date).set({cells: body, updated: Date.now()}); },
        loadOpts(cb){ col.doc("_options").onSnapshot(s => {
          if (s.metadata.hasPendingWrites) return;
          const d = s.exists ? s.data() : null;
          cb(d && Array.isArray(d.items) ? d.items.filter(x => typeof x === "string") : []);
        }, () => {}); },
        saveOpts(list){ return col.doc("_options").set({items: list, updated: Date.now()}); },
        async listAll(){ const snap = await col.get(); return snap.docs.map(d => { const x = d.data() || {}; return {id: d.id, cells: x.cells || {}, data: x}; }); },
        setDoc(id, body){ return col.doc(id).set(body); },
        async getDoc(id){ const s = await col.doc(id).get(); return s.exists ? s.data() : null; },
        async getCells(date){ const d = await this.getDoc(date); return (d && d.cells) || {}; },
        watch(id, cb){ col.doc(id).onSnapshot(s => { if (s.metadata.hasPendingWrites) return; cb(s.exists ? s.data() : null); }, () => {}); }
      };
    } else {
      backend = localBackend();
    }
    backend.loadOpts(list => { opts = list; renderPicker(); });
    backend.watch("_tasks", d => {
      if (!d || !Array.isArray(d.items)) { if (d === null && !tasks.length) return; }
      tasks = (d && Array.isArray(d.items) ? d.items : []).filter(t => t && typeof t.id === "string" && typeof t.name === "string").map(t => ({id: t.id, name: t.name, created: typeof t.created === "string" ? t.created : null}));
      if (tab === "cx" && !(document.activeElement && document.activeElement.closest && document.activeElement.closest("#cxT"))) renderCx();
    });
    runSleep();
    backend.watch("_cstatus", d => { statuses = d && Array.isArray(d.items) && d.items.length ? d.items.filter(x => typeof x === "string") : DEF_STATUS.slice(); renderPicker(); });
    openDate(curDate);
    if (tab === "rep") runReport();
    if (tab === "cx") loadCx();
    if (tab === "hrs") loadStudy();
  }
  init();
})();
