(() => {
  "use strict";
  const { url, anonKey } = window.CONFIG;
  const DAY_NAMES = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
  const ORDINALS = ["الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع", "العاشر"];
  const STATES = [null, "done", "partial", "missed"];
  const STATE_LABEL = { done: "تم", partial: "جزئي", missed: "ما اتعملش" };
  const CHECK = '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5" fill="none" stroke="#1d7a4f" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const CROSS = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="#c2413a" stroke-width="3.4" stroke-linecap="round"/></svg>';

  const app = document.getElementById("app");
  const toastEl = document.getElementById("toast");
  const wide = window.matchMedia("(min-width: 900px)");
  let weeks = [];
  let current = null; // id of the week on screen
  let view = "week";

  // ---------- storage helpers (private mode can throw) ----------
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* not persisted */ } },
  };

  // ---------- link key ----------
  const hashKey = new URLSearchParams(location.hash.slice(1)).get("k");
  const boardKey = hashKey || store.get("board-key") || "";
  if (boardKey) {
    store.set("board-key", boardKey);
    if (!hashKey) history.replaceState(null, "", "#k=" + encodeURIComponent(boardKey));
  }

  // ---------- API ----------
  async function api(path, { method = "GET", body, prefer } = {}) {
    const headers = { apikey: anonKey, "x-board-key": boardKey };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (prefer) headers.Prefer = prefer;
    const res = await fetch(`${url}/rest/v1/${path}`, { method, headers, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status });
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  const byPos = (a, b) => a.position - b.position || (a.id < b.id ? -1 : 1);
  async function fetchWeeks() {
    const data = await api("weeks?select=id,title,start_date,days(id,date,plan,done,state,rate,reviews(id,position,plan,state,minutes,rate),goals(id,position,text,done))"
      + "&deleted_at=is.null&days.reviews.deleted_at=is.null&days.goals.deleted_at=is.null&order=start_date");
    for (const w of data) {
      w.days.sort((a, b) => (a.date < b.date ? -1 : 1));
      for (const d of w.days) { d.reviews.sort(byPos); d.goals.sort(byPos); }
    }
    return data;
  }

  // ---------- save queue: survives a dropped connection and a closed tab ----------
  let queue = JSON.parse(store.get("queue") || "[]");
  let flushing = false, timer = null, failed = false;
  const persist = () => { store.set("queue", JSON.stringify(queue)); showSync(); };

  function enqueue(op) {
    const last = queue.findLast((q) => q.id === op.id && q.table === op.table);
    if (last && !last.sending) Object.assign(last.body, op.body);
    else queue.push(op);
    persist();
    clearTimeout(timer);
    timer = setTimeout(flush, 500);
  }

  async function flush() {
    if (flushing) return;
    flushing = true;
    clearTimeout(timer);
    while (queue.length) {
      const op = queue[0];
      op.sending = true;
      try {
        if (op.insert) await api(op.table, { method: "POST", body: { id: op.id, ...op.body }, prefer: "return=minimal" });
        else await api(`${op.table}?id=eq.${op.id}`, { method: "PATCH", body: op.body, prefer: "return=minimal" });
      } catch (e) {
        const rejected = e.status >= 400 && e.status < 500 && ![401, 403, 408, 429].includes(e.status);
        if (!rejected) { // offline or server trouble: keep it and retry
          delete op.sending;
          failed = true;
          persist();
          timer = setTimeout(flush, 5000);
          flushing = false;
          return;
        }
        // 409 on an insert means an earlier attempt already got through
        if (!(op.insert && e.status === 409)) toast("تعديل ما اتقبلش، راجعه تاني");
      }
      failed = false;
      queue.shift();
      persist();
    }
    flushing = false;
  }

  function showSync() {
    const el = document.getElementById("sync");
    if (!el) return;
    el.className = failed && queue.length ? "bad" : "";
    el.textContent = !queue.length ? "محفوظ" : failed ? "مفيش اتصال، هيتحفظ أول ما يرجع" : "بيحفظ…";
  }

  const patch = (table, row, body) => { Object.assign(row, body); enqueue({ table, id: row.id, body }); };
  function newId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + x.toString(16).padStart(2, "0")).join("");
  }

  // ---------- refresh from the other person's edits ----------
  async function refresh() {
    if (document.hidden || queue.length || document.activeElement?.tagName === "TEXTAREA") return;
    try {
      const fresh = await fetchWeeks();
      // something may have been typed while the request was in flight
      if (queue.length || document.activeElement?.tagName === "TEXTAREA") return;
      if (JSON.stringify(fresh) !== JSON.stringify(weeks)) { weeks = fresh; render(); }
    } catch { /* next tick tries again */ }
  }

  // ---------- small DOM helpers ----------
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "html") el.innerHTML = v;
      else if (k in el && k !== "list") el[k] = v;
      else el.setAttribute(k, v);
    }
    el.append(...kids.flat().filter((x) => x != null));
    return el;
  }
  const isoToday = () => { const t = new Date(); return [t.getFullYear(), String(t.getMonth() + 1).padStart(2, "0"), String(t.getDate()).padStart(2, "0")].join("-"); };
  const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const dayName = (iso) => DAY_NAMES[new Date(iso + "T00:00:00Z").getUTCDay()];
  const fmt = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${d}/${m}/${y}`; };
  const dateEl = (iso) => h("span", { className: "num", textContent: fmt(iso) });
  const latinDigits = (s) => s.replace(/[٠-٩]/g, (c) => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/(\d)٫(\d)/g, "$1.$2");

  let toastTimer;
  function toast(text, undo) {
    toastEl.replaceChildren(h("span", { textContent: text }));
    if (undo) toastEl.append(h("button", { type: "button", textContent: "تراجع", onclick: () => { toastEl.className = ""; undo(); } }));
    toastEl.className = "on";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.className = ""; }, 7000);
  }

  function grow(t) {
    if (CSS.supports("field-sizing", "content")) return;
    t.style.height = "auto";
    t.style.height = t.scrollHeight + 2 + "px";
  }
  function field(table, row, key, label, { cls = "", placeholder = "", clean } = {}) {
    return h("textarea", {
      className: cls, rows: 1, value: row[key], placeholder, "aria-label": label, dir: cls.includes("rate") ? "ltr" : "rtl",
      oninput: (e) => { grow(e.target); patch(table, row, { [key]: e.target.value }); },
      onblur: (e) => {
        const v = latinDigits(e.target.value.trim());
        const out = clean ? clean(v) : v;
        if (out !== row[key]) patch(table, row, { [key]: out });
        e.target.value = out;
        grow(e.target);
      },
    });
  }
  const cleanRate = (v) => v.split("\n").map((l) => (/^\d+(\.\d+)?$/.test(l.trim()) ? l.trim() + "/10" : l.trim())).join("\n");
  const cleanTime = (v) => v.replace(/\s*(د|دقيقة|دقايق)$/, "");

  function stateBtn(table, row, label) {
    const btn = h("button", { type: "button" });
    const paint = () => {
      btn.className = "state" + (row.state ? "" : " none");
      btn.innerHTML = { done: CHECK, missed: CROSS, partial: "جزئي" }[row.state] || "";
      btn.setAttribute("aria-label", `${label}: ${STATE_LABEL[row.state] || "لسه"}`);
    };
    btn.onclick = () => { patch(table, row, { state: STATES[(STATES.indexOf(row.state) + 1) % STATES.length] }); paint(); };
    paint();
    return btn;
  }

  // ---------- rows ----------
  function addRow(table, list, day, extra) {
    const row = { id: newId(), position: list.length ? list[list.length - 1].position + 1 : 0, ...extra };
    list.push(row);
    const { id, ...body } = row;
    enqueue({ table, id, insert: true, body: { day_id: day.id, ...body } });
    render();
    app.querySelector(`[data-row="${id}"] textarea`)?.focus();
  }
  const addReview = (day) => addRow("reviews", day.reviews, day, { plan: "", state: null, minutes: "", rate: "" });
  const addGoal = (day) => addRow("goals", day.goals, day, { text: "", done: false });

  function removeRow(table, list, row, text) {
    const at = list.indexOf(row);
    list.splice(at, 1);
    enqueue({ table, id: row.id, body: { deleted_at: new Date().toISOString() } });
    render();
    toast(text, async () => {
      enqueue({ table, id: row.id, body: { deleted_at: null } });
      await flush();
      try { weeks = await fetchWeeks(); } catch { list.splice(at, 0, row); }
      render();
    });
  }

  function goalEl(day, g) {
    const el = h("div", { className: "goal" + (g.done ? " is-done" : ""), "data-row": g.id });
    const btn = h("button", { type: "button", className: "state" + (g.done ? "" : " none"), html: g.done ? CHECK : "", "aria-label": g.done ? "الهدف اتحقق" : "علّم إن الهدف اتحقق",
      onclick: () => { patch("goals", g, { done: !g.done }); render(); } });
    el.append(btn, field("goals", g, "text", "الهدف", { placeholder: "اكتب الهدف، مثلًا: من الخميس للجمعة…" }),
      h("button", { type: "button", className: "x", textContent: "×", "aria-label": "شيل الهدف", onclick: () => removeRow("goals", day.goals, g, "الهدف اتشال") }));
    return el;
  }
  const reviewX = (day, r) => h("button", { type: "button", className: "x", textContent: "×", "aria-label": "شيل الصف", onclick: () => removeRow("reviews", day.reviews, r, "الصف اتشال") });

  const newFields = (d) => ({
    plan: field("days", d, "plan", "الحفظ المطلوب"),
    done: field("days", d, "done", "المنجز", { placeholder: "من آية … لـ …" }),
    state: stateBtn("days", d, "الحفظ"),
    rate: field("days", d, "rate", "تقييم الحفظ", { cls: "short rate", placeholder: "/10", clean: cleanRate }),
  });
  const revFields = (r) => ({
    plan: field("reviews", r, "plan", "المراجعة المطلوبة"),
    state: stateBtn("reviews", r, "المراجعة"),
    minutes: field("reviews", r, "minutes", "الوقت بالدقايق", { cls: "short", placeholder: "د", clean: cleanTime }),
    rate: field("reviews", r, "rate", "تقييم المراجعة", { cls: "short rate", placeholder: "/10", clean: cleanRate }),
  });

  function tableView(week) {
    const cols = [104, null, 150, 48, 76, null, 48, 76, 76];
    const body = h("tbody");
    for (const d of week.days) {
      for (const g of d.goals) body.append(h("tr", {}, h("td", { className: "goalcell", colSpan: 9 }, goalEl(d, g))));
      const today = d.date === isoToday() ? "today" : "";
      const n = newFields(d);
      const span = Math.max(d.reviews.length, 1);
      const dayCells = [
        h("td", { className: "day", rowSpan: span }, h("b", { textContent: dayName(d.date) }), dateEl(d.date),
          h("div", {}, h("button", { type: "button", className: "add", textContent: "+ سورة", onclick: () => addReview(d) }),
            h("button", { type: "button", className: "add", textContent: "+ هدف", onclick: () => addGoal(d) }))),
        ...[n.plan, n.done, n.state, n.rate].map((c) => h("td", { rowSpan: span }, c)),
      ];
      if (!d.reviews.length) body.append(h("tr", { className: today }, dayCells, h("td", { className: "sep", colSpan: 4 })));
      d.reviews.forEach((r, i) => {
        const f = revFields(r);
        body.append(h("tr", { className: today, "data-row": r.id }, i ? null : dayCells,
          h("td", { className: "sep" }, h("div", { className: "revcell" }, f.plan, reviewX(d, r))),
          h("td", {}, f.state), h("td", {}, f.minutes), h("td", {}, f.rate)));
      });
    }
    const th = (t, p = {}) => h("th", { textContent: t, ...p });
    return h("table", {}, h("colgroup", {}, cols.map((w) => h("col", w ? { style: `width:${w}px` } : {}))),
      h("thead", {}, h("tr", {}, th("اليوم", { rowSpan: 2 }), th("الحفظ الجديد", { colSpan: 4 }), th("المراجعة", { colSpan: 4, className: "sep" })),
        h("tr", {}, th("المطلوب"), th("المنجز"), th("تم"), th("التقييم"), th("المطلوب", { className: "sep" }), th("تم"), th("الوقت"), th("التقييم"))), body);
  }

  function cardsView(week) {
    const labelled = (t, el) => h("div", { className: "f" }, h("label", { textContent: t }), el);
    return h("div", {}, week.days.map((d) => {
      const n = newFields(d);
      return h("section", { className: "card" + (d.date === isoToday() ? " today" : "") },
        h("div", { className: "top" }, h("span", {}, h("b", { textContent: dayName(d.date) + " " }), dateEl(d.date)),
          h("button", { type: "button", className: "add", textContent: "+ هدف", onclick: () => addGoal(d) })),
        d.goals.map((g) => goalEl(d, g)),
        h("h3", { textContent: "الحفظ الجديد" }),
        h("div", { className: "part" }, h("div", { className: "line" }, labelled("المطلوب", n.plan), n.state),
          h("div", { className: "line" }, labelled("المنجز", n.done), h("div", { className: "f", style: "flex:0 0 84px" }, h("label", { textContent: "التقييم" }), n.rate))),
        h("h3", { textContent: "المراجعة" }),
        h("div", { className: "part" }, d.reviews.map((r) => {
          const f = revFields(r);
          return h("div", { className: "rev", "data-row": r.id }, h("div", { className: "line" }, labelled("المطلوب", f.plan), f.state),
            h("div", { className: "line" }, labelled("الوقت (دقايق)", f.minutes), labelled("التقييم", f.rate), reviewX(d, r)));
        }), h("button", { type: "button", className: "add", textContent: "+ سورة", onclick: () => addReview(d) })));
    }));
  }

  function historyView() {
    return h("ul", { className: "weeks" }, [...weeks].reverse().map((w) => {
      const revs = w.days.flatMap((d) => d.reviews);
      const count = (rows) => `${rows.filter((r) => r.state === "done").length} من ${rows.filter((r) => r.plan.trim() && r.plan.trim() !== "—").length}`;
      return h("li", { className: w === weekOf(isoToday()) ? "cur" : "" },
        h("button", { type: "button", onclick: () => { current = w.id; view = "week"; render(); window.scrollTo(0, 0); } },
          h("b", { textContent: w.title }), h("small", {}, "من ", dateEl(w.start_date), " إلى ", dateEl(addDays(w.start_date, 6))),
          h("small", { textContent: `الحفظ: تم ${count(w.days)} · المراجعة: تم ${count(revs)}` })),
        h("button", { type: "button", className: "x", textContent: "×", "aria-label": `شيل ${w.title}`, onclick: () => removeRow("weeks", weeks, w, `${w.title} اتشال`) }));
    }));
  }

  // ---------- weeks ----------
  const weekOf = (iso) => weeks.find((w) => w.start_date <= iso && iso <= addDays(w.start_date, 6));
  async function newWeek(e) {
    e.target.disabled = true;
    const last = weeks[weeks.length - 1];
    const start = last ? addDays(last.start_date, 7) : isoToday();
    const title = "الأسبوع " + (ORDINALS[weeks.length] || weeks.length + 1);
    try {
      await flush();
      const id = await api("rpc/create_week", { method: "POST", body: { p_title: title, p_start: start } });
      weeks = await fetchWeeks();
      current = id;
      view = "week";
    } catch { toast("الأسبوع ما اتعملش، جرّب تاني"); }
    render();
  }

  function render() {
    const i = Math.max(weeks.findIndex((w) => w.id === current), 0);
    const week = weeks[i];
    current = week?.id ?? null;
    const go = (n) => () => { current = weeks[n].id; render(); };
    const showing = view === "week" && week;
    app.replaceChildren(
      h("header", {},
        h("h1", { textContent: "جدول الحفظ والمراجعة" }),
        showing ? h("div", { className: "nav" },
          h("button", { type: "button", className: "btn", textContent: "السابق", disabled: i === 0, onclick: go(i - 1) }),
          h("b", {}, week.title, h("small", {}, "من ", dateEl(week.start_date), " إلى ", dateEl(addDays(week.start_date, 6)))),
          h("button", { type: "button", className: "btn", textContent: "التالي", disabled: i === weeks.length - 1, onclick: go(i + 1) })) : null,
        h("div", { className: "tools" },
          h("button", { type: "button", className: "btn", textContent: showing ? "كل الأسابيع" : "رجوع للجدول", disabled: !week, onclick: () => { view = showing ? "history" : "week"; render(); } }),
          h("button", { type: "button", className: "btn", textContent: "+ أسبوع جديد", onclick: newWeek }),
          h("span", { id: "sync" }))),
      !week ? h("p", { className: "msg", textContent: "مفيش أسابيع لسه. دوس «+ أسبوع جديد» وابدأ." })
        : showing ? (wide.matches ? tableView(week) : cardsView(week)) : historyView(),
      h("div", { className: "foot" }, h("span", { textContent: "التقييم من 10" }), h("span", { textContent: "المراجعة قبل الحفظ لو اليوم ضيق" })),
    );
    app.querySelectorAll("textarea").forEach(grow);
    showSync();
  }

  async function start() {
    const stop = (t) => app.replaceChildren(h("p", { className: "msg", textContent: t }));
    if (!url) return stop("الموقع لسه ما اتوصلش بقاعدة البيانات.");
    if (!boardKey) return stop("افتح الموقع من اللينك الكامل اللي معاك.");
    try {
      if (!(await api("rpc/has_board_key", { method: "POST", body: {} }))) return stop("اللينك ده مش مظبوط. افتح الموقع من اللينك الكامل اللي معاك.");
      await flush();
      weeks = await fetchWeeks();
    } catch {
      stop("مش عارف أوصل للبيانات. اتأكد من النت.");
      app.append(h("p", { className: "msg" }, h("button", { type: "button", className: "btn", textContent: "جرّب تاني", onclick: start })));
      return;
    }
    current = (weekOf(isoToday()) || weeks[weeks.length - 1])?.id;
    render();
    if (!wide.matches) app.querySelector(".card.today")?.scrollIntoView();
    wide.addEventListener("change", render);
    setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", flush);
  }
  start();
})();
