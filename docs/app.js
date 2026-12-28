{
"use strict";
const $ = id => document.getElementById(id);
const main = $("main");
const SITE = !window.claude; // открыто как обычный сайт, а не внутри claude.ai

// ---------- мелкие помощники ----------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el && k !== "list" && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(9).filter(x => x !== null && x !== undefined && x !== false));
  return el;
}
const svg = markup => { const t = document.createElement("template"); t.innerHTML = markup; return t.content.firstElementChild; };
const clone = x => JSON.parse(JSON.stringify(x));
const pick = a => a[Math.floor(Math.random() * a.length)];
const uid = p => p + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const str = x => (typeof x === "string" ? x.trim() : x == null ? "" : String(x));
const arr = x => (Array.isArray(x) ? x.filter(Boolean) : []);
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const date = t => new Date(t).toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
const plural = (n, a, b, c) => { const d = n % 10, e = n % 100; return d === 1 && e !== 11 ? a : d > 1 && d < 5 && (e < 12 || e > 14) ? b : c; };
let toastT;
function toast(text) { $("toast").textContent = text; $("toast").classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => $("toast").classList.remove("on"), 3500); }
function ask(text, yes) {
  return new Promise(res => {
    const d = $("ask");
    $("ask-text").textContent = text; $("ask-yes").textContent = yes;
    let ok = false;
    $("ask-yes").onclick = () => { ok = true; d.close(); };
    $("ask-no").onclick = () => d.close();
    d.onclose = () => res(ok);
    d.showModal();
  });
}
const errText = e => ({
  not_granted: "Доступ к Claude не разрешён. Обнови страницу и разреши его, иначе клиент не сможет отвечать.",
  sampling_disabled: "Для этого аккаунта Claude сейчас недоступен.",
  rate_limited: e && e.reason === "usage_limit" ? "Закончился лимит твоей подписки Claude. Попробуй, когда он обновится: сессия сохранена." : "Слишком много запросов подряд. Подожди минуту и повтори.",
  session_expired: "Нужно заново войти в Claude. Обнови страницу.",
  refused: "ИИ не смог ответить на эту реплику. Попробуй сформулировать иначе.",
  bad_key: "Ключ доступа не подошёл. Проверь его в настройках доступа ниже на странице «Новая сессия».",
  forbidden: "ИИ не принял запрос: у ключа нет доступа или сервис недоступен в твоей стране.",
  region: "Google Gemini не работает в стране, из которой открыт сайт.",
  day_limit: "Бесплатный лимит на сегодня закончился. Сессия сохранена, её можно продолжить завтра.",
  overloaded: "ИИ сейчас перегружен. Подожди минуту и повтори.",
  no_model: "Для этого ключа нет подходящей модели Gemini.",
  no_money: "На счёте ключа закончились деньги или достигнут лимит. Сессия сохранена, её можно продолжить после пополнения.",
  no_key: "Сначала добавь ключ доступа.",
  offline: "Нет связи с ИИ. Проверь интернет и повтори.",
  invalid_json: "Ответ пришёл с ошибкой. Повтори ещё раз.",
  no_claude: "Клиент отвечает только внутри Claude. Открой страницу по ссылке claude.ai и войди в свой аккаунт.",
}[e && e.code] || "Связь прервалась. Повтори ещё раз.");

// ---------- хранение: личные записи в базе, при её отсутствии в браузере ----------
const LS = {
  get(k) { try { return JSON.parse(localStorage.getItem("gt1:" + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem("gt1:" + k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem("gt1:" + k); } catch {} },
  items() { try { return Object.keys(localStorage).filter(k => k.startsWith("gt1:item:")).map(k => LS.get(k.slice(4))).filter(x => x && x.item); } catch { return []; } },
};
const cap = name => (window.claude && window.claude.use ? window.claude.use(name).catch(() => null) : Promise.resolve(null));
const store = {
  items: new Map(), col: null, loaded: false, slow: false, where: "wait", chains: new Map(),
  all(kind) { return [...this.items.values()].filter(x => x.kind === kind); },
  client(id) { return this.items.get(id); },
  sessions(cid) { return this.all("session").filter(s => s.clientId === cid).sort((a, b) => a.started - b.started); },
  prior(cid, before) { return this.sessions(cid).filter(s => s.report && s.started < before).map(s => str(s.report.memory)).filter(Boolean).slice(-6); },
  save(item) {
    item.updated = Date.now();
    this.items.set(item.id, item);
    if (!LS.set("item:" + item.id, { synced: false, item }) && this.where === "local") toast("Память браузера заполнена, сессия не сохраняется");
    this.push(item.id);
  },
  push(id) {
    // записи одного документа идут строго по очереди, всегда со свежим состоянием
    const run = async () => {
      await this.ready;
      const item = this.items.get(id);
      if (!this.col) return;
      try {
        if (!item) { await this.col.doc(id).delete(); return; }
        const stamp = item.updated;
        await this.col.doc(id).set(clone(item));
        if (this.where !== "db") { this.where = "db"; }
        const now = this.items.get(id);
        if (now && now.updated === stamp) {
          if (now.kind === "session" && now.report) LS.del("item:" + id);
          else LS.set("item:" + id, { synced: true, item: now });
        }
      } catch { this.where = "local"; }
    };
    this.chains.set(id, (this.chains.get(id) || Promise.resolve()).then(run, run));
  },
  remove(id) { this.items.delete(id); LS.del("item:" + id); this.push(id); },
  init() {
    for (const { item } of LS.items()) this.items.set(item.id, item);
    const timer = setTimeout(() => { this.slow = true; refreshLists(); }, 10000);
    this.ready = (async () => {
      const [db, user] = await Promise.all([cap("db"), cap("user")]);
      const me = db && user ? await user.id().catch(() => null) : null;
      if (!db || !me) { this.where = "local"; return; }
      const col = db.collection("data/users/" + me);
      try {
        const snap = await col.get();
        const seen = new Set();
        for (const d of snap.docs) {
          const x = clone(d.data()); seen.add(d.id);
          const mine = this.items.get(d.id);
          if (x.kind && (!mine || mine.updated < x.updated)) { this.items.set(d.id, x); if (mine) LS.set("item:" + d.id, { synced: true, item: x }); }
        }
        if (!(snap.metadata && snap.metadata.fromCache))
          for (const w of LS.items()) if (w.synced && !seen.has(w.item.id)) { this.items.delete(w.item.id); LS.del("item:" + w.item.id); }
        this.col = col; this.where = "db";
      } catch { this.where = "local"; }
    })().catch(() => { this.where = "local"; }).then(() => { clearTimeout(timer); this.loaded = true; this.slow = false; setTimeout(refreshLists); });
  },
};
function refreshLists() { if (ui.view === "history" || (ui.view === "setup" && !creating)) render(); }

// ---------- состояние ----------
const defaults = { mode: "random", gender: "any", age: "any", topic: TOPICS[0], own: "", clientId: "", level: "easy", params: { ...LEVELS.easy.p }, ints: ["deflection"], minutes: 20, hints: true, tune: false };
const ui = { view: "setup", sid: null, draft: "", cfg: clone(defaults), at: 0, ...(LS.get("ui") || {}) };
ui.cfg = { ...clone(defaults), ...ui.cfg };
if (Date.now() - ui.at > 30 * 60e3) ui.view = "setup";
const keep = () => { ui.at = Date.now(); LS.set("ui", ui); };
let creating = null, setupErr = "", busy = null, live = "", chatErr = "", hint = null, hintCtl = null;
const reporting = new Set(), reportErr = {};
const cur = () => store.items.get(ui.sid);

// На сайте ключ хранится только в этом браузере. Его можно получить в личной ссылке: адрес#key=...
const getKey = () => LS.get("key") || "";
const KEY_RE = /^(AIza|AQ\.|sk-ant-)[\w.-]{20,}$/; // бесплатный ключ Gemini или платный Claude
function keyFromLink() {
  const m = location.hash.match(/^#key=(.+)$/); if (!m) return;
  const k = decodeURIComponent(m[1]).trim();
  if (KEY_RE.test(k)) { LS.set("key", k); toast("Доступ открыт, можно начинать"); }
  history.replaceState(null, "", location.pathname + location.search);
}
let editKey = false;
function keyBox() {
  const has = !!getKey();
  if (has && !editKey) return h("div", { class: "row" }, h("small", null, "Ключ доступа сохранён в этом браузере."),
    h("button", { class: "quiet", id: "key-link", onclick: async () => {
      if (!await ask("Ссылка содержит ключ: любой, у кого она окажется, сможет расходовать твой лимит. Отправляй её только лично.", "Скопировать")) return;
      try { await navigator.clipboard.writeText(location.origin + location.pathname + "#key=" + getKey()); toast("Личная ссылка скопирована"); } catch { toast("Не удалось скопировать ссылку"); }
    } }, "Скопировать личную ссылку"),
    h("button", { class: "quiet", id: "key-edit", onclick: () => { editKey = true; render(); $("key").focus(); } }, "Сменить ключ"));
  const save = () => {
    const k = $("key").value.trim();
    if (!KEY_RE.test(k)) return toast("Это не похоже на ключ. Скопируй его целиком из Google AI Studio");
    LS.set("key", k); editKey = false; setupErr = ""; render(); toast("Ключ сохранён");
  };
  return h("div", { class: "resume keybox" }, h("div", null, h("h3", null, "Ключ доступа"), h("p", { class: "small" }, "Клиента и супервизора играет ИИ. Открой личную ссылку, которую тебе прислали, или вставь бесплатный ключ Google Gemini из aistudio.google.com. Он останется только в этом браузере.")),
    h("div", { class: "row" }, h("input", { type: "password", id: "key", autocomplete: "off", "aria-label": "Ключ доступа", placeholder: "Вставь ключ", onkeydown: e => { if (e.key === "Enter") save(); } }),
      h("button", { class: "main", id: "key-save", onclick: save }, "Сохранить"), has && h("button", { class: "quiet", onclick: () => { editKey = false; render(); } }, "Отмена")));
}

async function claude(input, opts, json) {
  if (SITE) {
    if (!getKey()) throw { code: "no_key" };
    const api = await import(getKey().startsWith("sk-ant-") ? "./claude.js" : "./gemini.js").catch(() => { throw { code: "offline" }; });
    return api.ask(getKey(), input, opts, json);
  }
  const sample = await cap("sample");
  if (!sample) throw { code: "no_claude" };
  return json ? sample.json(input, { cache: false, ...opts }) : sample(input, { cache: false, ...opts });
}

function go(view, sid) {
  if (busy && view !== "session") busy.abort();
  if (creating && view !== "setup") creating.abort();
  voice.stop();
  ui.view = view;
  if (sid !== undefined && sid !== ui.sid) { ui.sid = sid; ui.draft = ""; }
  hint = null; if (hintCtl) hintCtl.abort();
  chatErr = "";
  keep(); render(); main.scrollTop = 0;
}

function render() {
  const f = document.activeElement, fid = f && main.contains(f) ? f.id : "", top = main.scrollTop;
  if ((ui.view === "session" || ui.view === "report") && !cur()) ui.view = "setup";
  for (const b of document.querySelectorAll("nav button")) b.dataset.go === ui.view ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current");
  main.replaceChildren(...[{ setup: viewSetup, session: viewSession, report: viewReport, history: viewHistory }[ui.view]()].flat());
  main.scrollTop = top;
  if (ui.view === "session") afterSession();
  if (fid && $(fid)) $(fid).focus({ preventScroll: true });
}

// ---------- подготовка ----------
const HERO = `<svg viewBox="0 0 1200 330" preserveAspectRatio="xMidYMax slice" role="img" aria-label="Два кресла друг напротив друга в вечернем кабинете">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a3a5c"/><stop offset="1" stop-color="#c97a72"/></linearGradient>
<radialGradient id="glow"><stop offset="0" stop-color="#ffd2b0" stop-opacity=".5"/><stop offset="1" stop-color="#ffd2b0" stop-opacity="0"/></radialGradient>
<g id="ch"><path d="M20 128h14l-6 40h-8zM150 128h14v40h-8z" fill="#120c12"/><path d="M8 24Q10 0 40 2h26q24 0 26 26l8 62H22z" fill="var(--a)"/><path d="M8 24Q10 0 40 2h8Q26 4 28 30l10 60H22z" fill="#0003"/><path d="M34 82h118q14 0 14 14v8H34z" fill="var(--b)"/><path d="M14 66q0-14 16-14 14 0 16 14l4 22h92q22 0 24 18v26q0 6-8 6H26q-8 0-9-8z" fill="var(--a)"/><path d="M50 88h92q22 0 24 18v5q-4-13-22-13H52z" fill="#fff2"/></g></defs>
<rect width="1200" height="330" fill="#2a1d2b"/><rect y="262" width="1200" height="68" fill="#1b121c"/>
<rect x="506" y="28" width="188" height="150" rx="4" fill="#170f18"/><rect x="514" y="36" width="172" height="134" fill="url(#sky)"/>
<path d="M514 138q36-26 74-10t98-14v56H514z" fill="#33263d"/><circle cx="642" cy="70" r="12" fill="#ffe3cf"/><path d="M597 36h6v134h-6z" fill="#170f18"/>
<circle cx="835" cy="112" r="190" fill="url(#glow)"/>
<ellipse cx="600" cy="296" rx="330" ry="26" fill="#4a2a34"/><ellipse cx="600" cy="295" rx="286" ry="20" fill="#573540"/>
<path d="M832 118h6v160h-6z" fill="#0f0a10"/><path d="M808 278q27-10 54 0z" fill="#0f0a10"/><path d="M812 78h46l18 46h-82z" fill="#ffd9bd"/><path d="M812 78h14l-10 46h-22z" fill="#e8b195"/>
<ellipse cx="430" cy="294" rx="92" ry="8" fill="#0005"/><ellipse cx="770" cy="294" rx="92" ry="8" fill="#0005"/>
<g transform="translate(340 126)" style="--a:#d9705f;--b:#f0917f"><use href="#ch"/></g><g transform="translate(860 126) scale(-1 1)" style="--a:#5f9790;--b:#93c4bd"><use href="#ch"/></g>
<path d="M562 236h76v7h-76z" fill="#8d6257"/><path d="M572 243h6l-4 48h-6zM622 243h6l4 48h-6z" fill="#5c3d39"/><path d="M590 220h20l-3 16h-14z" fill="#f4eaec"/>
<path d="M330 262q-44-8-52-70 34 10 46 44-4-52 22-84 18 44-4 86z" transform="translate(-60 0)" fill="#3f5f4d"/><path d="M252 252h48l-7 40h-34z" fill="#9a5a50"/>
</svg>`;

function opt(type, name, value, label, tip, on, change, disabled) {
  return h("label", { class: "opt" },
    h("input", { type, name, id: `${name}-${value}`, checked: on, disabled, onchange: e => change(e.target.checked) }),
    h("span", null, h("b", null, label), tip && h("small", null, tip)));
}
const field = (legend, ...kids) => h("fieldset", null, h("legend", null, legend), kids);

function viewSetup() {
  const c = ui.cfg, set = patch => { Object.assign(c, patch); keep(); render(); };
  const clients = store.all("client").filter(x => store.sessions(x.id).length).sort((a, b) => b.updated - a.updated);
  if (c.mode === "return" && !clients.length && store.loaded) c.mode = "random";
  if (c.mode === "return" && !clients.some(x => x.id === c.clientId)) c.clientId = clients[0] ? clients[0].id : "";
  const open = store.all("session").filter(s => s.status === "active").sort((a, b) => b.updated - a.updated)[0];
  const openCl = open && store.client(open.clientId);
  const allInts = c.ints.length === INTS.length;

  return [
    h("div", { class: "hero" }, svg(HERO)),
    h("div", { class: "wrap" },
      h("h1", null, "Тренировка интервенций"),
      SITE && !getKey() && keyBox(),
      openCl && h("div", { class: "resume" }, h("p", null, `Есть незаконченная сессия: ${openCl.name}, ${date(open.started)}`), h("button", { id: "resume", onclick: () => go("session", open.id) }, "Вернуться к ней")),
      field("Клиент",
        h("div", { class: "opts" },
          opt("radio", "mode", "random", "Случайный", "Имя, история и запрос каждый раз новые", c.mode === "random", () => set({ mode: "random" })),
          opt("radio", "mode", "custom", "Настроить", "Выбрать пол, возраст и тему", c.mode === "custom", () => set({ mode: "custom" })),
          opt("radio", "mode", "return", "Прежний клиент", clients.length ? "Следующая встреча, он помнит прошлые" : store.loaded || store.slow ? "Появится после первой сессии" : "Загружаю твоих клиентов…", c.mode === "return", () => set({ mode: "return" }), !clients.length)),
        c.mode === "custom" && h("div", { class: "sub" },
          h("div", null, h("small", null, "Пол"), h("div", { class: "chips" }, [["any", "Любой"], ["f", "Женщина"], ["m", "Мужчина"]].map(([v, n]) => opt("radio", "gender", v, n, "", c.gender === v, () => set({ gender: v }))))),
          h("div", null, h("small", null, "Возраст"), h("div", { class: "chips" }, AGES.map(([v, n]) => opt("radio", "age", v, n, "", c.age === v, () => set({ age: v }))))),
          h("div", null, h("small", null, "Тема"), h("div", { class: "chips" }, TOPICS.map((t, i) => opt("radio", "topic", String(i), t, "", c.topic === t, () => set({ topic: t }))), opt("radio", "topic", "own", "Своя тема", "", c.topic === "own", () => set({ topic: "own" })))),
          c.topic === "own" && h("input", { type: "text", id: "own", maxlength: "200", "aria-label": "Своя тема", placeholder: "Например: переезд в другую страну", value: c.own, oninput: e => { c.own = e.target.value; keep(); } })),
        c.mode === "return" && h("div", { class: "opts" }, clients.map(x => {
          const n = store.sessions(x.id).length;
          return opt("radio", "client", x.id, `${x.name}, ${x.age}`, `${n} ${plural(n, "встреча", "встречи", "встреч")}. ${x.request}`, c.clientId === x.id, () => set({ clientId: x.id }));
        })),
        c.mode === "return" && h("p", { class: "small" }, "Сложность и прерывания остаются такими, какими были у этого клиента.")),
      c.mode !== "return" && field("Уровень сложности",
        h("div", { class: "opts" }, Object.entries(LEVELS).map(([id, l]) => opt("radio", "level", id, l.name, l.tip, c.level === id, () => set({ level: id, params: { ...l.p } })))),
        h("details", { open: c.tune, ontoggle: e => { c.tune = e.target.open; keep(); } }, h("summary", { id: "tune" }, "Подстроить точнее"),
          h("div", { class: "sliders" }, PARAMS.map(p => h("label", null, h("span", null, p.name),
            h("input", { type: "range", id: "p-" + p.id, min: "1", max: "5", step: "1", value: String(c.params[p.id]), oninput: e => { c.params[p.id] = +e.target.value; keep(); } }),
            h("span", { class: "small" }, h("span", null, p.lo), h("span", null, p.hi))))))),
      c.mode !== "return" && field("Основные прерывания клиента",
        h("p", { class: "small" }, "Можно выбрать одно, несколько или все."),
        h("div", { class: "chips" }, opt("checkbox", "int", "all", "Все прерывания", "", allInts, on => set({ ints: on ? INTS.map(i => i.id) : [] }))),
        h("div", { class: "opts" }, INTS.map(i => opt("checkbox", "int", i.id, i.name, i.tip, c.ints.includes(i.id), on => set({ ints: on ? [...c.ints, i.id] : c.ints.filter(x => x !== i.id) }))))),
      field("Супервизор во время сессии",
        h("div", { class: "opts" },
          opt("radio", "sup", "on", "С подсказками", "По кнопке, в три шага: намёк, прерывание, примеры интервенций", c.hints, () => set({ hints: true })),
          opt("radio", "sup", "off", "Без подсказок", "Только ты и клиент. Разбор будет в конце", !c.hints, () => set({ hints: false })))),
      field("Длительность",
        h("div", { class: "chips" }, [0, 10, 20, 30, 50].map(m => opt("radio", "min", String(m), m ? `${m} минут` : "Без таймера", "", c.minutes === m, () => set({ minutes: m })))),
        h("p", { class: "small" }, "Пока клиент думает над ответом, таймер стоит.")),
      h("div", { class: "start" },
        h("button", { class: "main", id: "start", disabled: !!creating, onclick: startSession }, creating ? "Клиент уже идёт…" : "Начать сессию"),
        creating && h("button", { class: "quiet", id: "cancel-start", onclick: () => creating.abort() }, "Отменить"),
        setupErr && h("p", { class: "err", role: "alert" }, setupErr),
        h("small", null, (SITE ? "Клиента и супервизора играет ИИ Google Gemini. Реплики отправляются в Google и могут использоваться для улучшения его продуктов, поэтому не вводи данные настоящих клиентов." : "Клиента и супервизора играет Claude на твоём аккаунте и расходует его лимиты.") + " Тренажёр не заменяет живую супервизию."),
        SITE && getKey() && keyBox())),
  ];
}

async function startSession() {
  if (creating) return;
  const c = ui.cfg; setupErr = "";
  if (SITE && !getKey()) { main.scrollTop = 0; render(); $("key").focus(); return toast(errText({ code: "no_key" })); }
  if (c.mode !== "return" && !c.ints.length) { setupErr = "Выбери хотя бы одно прерывание."; return render(); }
  if (c.mode === "custom" && c.topic === "own" && !c.own.trim()) { setupErr = "Напиши свою тему клиента."; return render(); }
  const session = clientId => ({ id: uid("s"), kind: "session", clientId, status: "active", started: Date.now(), elapsed: 0, hints: 0, msgs: [], report: null, config: { minutes: c.minutes, hints: c.hints } });
  if (c.mode === "return") {
    const s = session(c.clientId);
    store.save(s); go("session", s.id); reply(); return;
  }
  const custom = c.mode === "custom";
  const gender = custom && c.gender !== "any" ? c.gender : pick(["f", "m"]);
  const age = AGES.find(a => a[0] === (custom ? c.age : "any"));
  const used = store.all("client").map(x => x.name), free = NAMES[gender].filter(n => !used.includes(n));
  const base = { name: pick(free.length ? free : NAMES[gender]), age: age[2] + Math.floor(Math.random() * (age[3] - age[2] + 1)), gender, level: c.level, params: { ...c.params }, ints: [...c.ints] };
  const topic = custom ? (c.topic === "own" ? c.own.trim() : c.topic) : pick(TOPICS);
  const ctl = creating = new AbortController();
  render();
  try {
    const r = await claude(promptCreate({ ...base, topic }), { signal: ctl.signal, ...(SITE && { effort: "strong" }) }, true);
    if (!r || !str(r.opening) || !str(r.process)) throw { code: "invalid_json" };
    if (ctl.signal.aborted) throw { code: "cancelled" };
    const cl = { id: uid("c"), kind: "client", ...base, topic, job: str(r.job), request: str(r.request), hidden: { story: str(r.story), process: str(r.process), figure: str(r.figure), body: str(r.body), speech: str(r.speech) } };
    store.save(cl);
    const s = session(cl.id); s.msgs.push({ r: "c", text: str(r.opening) });
    store.save(s); creating = null; go("session", s.id);
  } catch (e) {
    creating = null;
    if (!e || e.code !== "cancelled") setupErr = errText(e);
    if (ui.view === "setup") { render(); }
  }
}

// ---------- сессия ----------
const MIC = `<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><rect x="6.2" y="1.5" width="5.6" height="9" rx="2.8"/><path d="M3.3 8.5a5.7 5.7 0 0 0 11.4 0M9 14.2v2.3"/></svg>`;

function bubble(m) {
  const el = h("div", { class: "msg " + m.r });
  if (m.r === "t") el.textContent = m.text;
  else for (const part of m.text.split(/(\([^()]*\)?)/)) if (part) el.append(part[0] === "(" ? h("i", null, part) : part);
  return el;
}

function viewSession() {
  const s = cur(), c = store.client(s.clientId) || { name: "Клиент", level: "easy" };
  return h("div", { class: "session" },
    h("div", { class: "shead" },
      h("div", null, h("h2", null, `${c.name}, ${c.age}`), h("small", null, `${LEVELS[c.level].name} уровень`)),
      h("span", { class: "clock", id: "clock", role: "timer" }),
      h("button", { id: "finish", onclick: finish }, "Завершить")),
    h("div", { class: "chat", id: "chat", role: "log", "aria-label": "Разговор с клиентом" }),
    h("div", { class: "hint", id: "hint", hidden: true }),
    h("div", { class: "comp" },
      h("textarea", { id: "say", rows: "2", "aria-label": "Твоя реплика", placeholder: "Твоя интервенция", oninput: e => { ui.draft = e.target.value; grow(); keep(); buttons(); }, onkeydown: e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } } }),
      h("div", { class: "row" },
        h("button", { class: "mic", id: "mic", onclick: () => voice.toggle() }, svg(MIC), h("span", { id: "mic-label" }, "Говорить")),
        s.config.hints && h("button", { class: "sage", id: "get-hint", onclick: getHint }, "Подсказка"),
        h("button", { class: "quiet", id: "undo", title: "Убрать последнюю реплику и попробовать иначе", onclick: undo }, "Сказать иначе"),
        h("button", { class: "main", id: "send", onclick: send }, "Отправить")),
      h("div", { class: "note", id: "mic-note", role: "status", hidden: true })));
}
function afterSession() { $("say").value = ui.draft; grow(); drawChat(); drawHint(); clock(); voice.paint(); }
function grow() { const t = $("say"); if (t) { t.style.height = "auto"; t.style.height = t.scrollHeight + 2 + "px"; } }

function drawChat() {
  const box = $("chat"), s = cur(); if (!box || !s) return;
  const last = s.msgs[s.msgs.length - 1], waiting = !last || last.r === "t";
  box.replaceChildren(...s.msgs.map(bubble),
    ...(busy ? [live ? Object.assign(bubble({ r: "c", text: live }), { id: "live" }) : h("div", { class: "wait", id: "live" }, "Клиент молчит, собирается с ответом…")]
      : waiting ? [h("div", { class: "row" }, h("span", { class: "err", role: "alert" }, chatErr || "Ответа клиента ещё нет."), h("button", { id: "retry", onclick: reply }, "Повторить"))] : []));
  box.scrollTop = box.scrollHeight;
  buttons();
}
function buttons() {
  const s = cur(); if (!$("send") || !s) return;
  const last = s.msgs[s.msgs.length - 1], turn = last && last.r === "c" && !busy;
  $("send").disabled = !turn || !ui.draft.trim();
  $("undo").disabled = !!busy || !s.msgs.some(m => m.r === "t");
  if ($("get-hint")) $("get-hint").disabled = !turn || !!hint;
}

async function send() {
  await voice.stop();
  const s = cur(), text = ui.draft.trim();
  if (!s || !text || busy || !s.msgs.length || s.msgs[s.msgs.length - 1].r !== "c") return;
  s.msgs.push({ r: "t", text, at: s.elapsed });
  ui.draft = ""; $("say").value = ""; grow(); keep(); closeHint();
  store.save(s); reply();
}

async function reply() {
  const s = cur(); if (busy || !s) return;
  const c = store.client(s.clientId), prior = store.prior(c.id, s.started);
  const left = s.config.minutes ? s.config.minutes * 60 - s.elapsed : null;
  const turns = [{ role: "user", content: rulesClient(c, prior) + "\n\n" + (store.sessions(c.id)[0] !== s ? promptReturn() : "[Ведущий: начинается первая встреча. Клиент входит и начинает.]") },
    ...s.msgs.map(m => ({ role: m.r === "t" ? "user" : "assistant", content: m.text }))];
  if (s.msgs.length) turns[turns.length - 1].content += noteClient(left);
  const ctl = busy = new AbortController();
  const clean = t => { const x = t.trim(), p = [c.name + ":", "Клиент:", "Клиентка:", "КЛИЕНТ:"].find(p => x.startsWith(p)); return p ? x.slice(p.length).trim() : x; };
  live = ""; chatErr = ""; drawChat();
  try {
    const { text } = await claude(turns, {
      signal: ctl.signal,
      onText: ({ text }) => {
        live = clean(text); const el = $("live"), box = $("chat");
        if (!el || ui.sid !== s.id || !live) return;
        const near = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
        const b = bubble({ r: "c", text: live }); b.id = "live"; el.replaceWith(b);
        if (near) box.scrollTop = box.scrollHeight;
      },
    });
    if (ctl.signal.aborted) throw { code: "cancelled" };
    s.msgs.push({ r: "c", text: clean(text) || "(молчит)" });
    store.save(s);
  } catch (e) { chatErr = e && e.code === "cancelled" ? "" : errText(e); }
  if (busy === ctl) busy = null;
  live = "";
  if (ui.view === "session" && ui.sid === s.id) { drawChat(); clock(); }
}

function undo() {
  const s = cur(); if (!s || busy) return;
  const i = s.msgs.map(m => m.r).lastIndexOf("t"); if (i < 0) return;
  ui.draft = s.msgs[i].text; s.msgs.splice(i);
  $("say").value = ui.draft; grow(); keep(); closeHint(); chatErr = ""; store.save(s); drawChat(); $("say").focus();
}

async function finish() {
  const s = cur(); if (!s) return;
  if (!s.msgs.some(m => m.r === "t")) {
    if (!await ask("В этой сессии ещё нет твоих реплик, разбирать нечего. Удалить её?", "Удалить")) return;
    dropSession(s); return go("setup", null);
  }
  if (!await ask("Завершить сессию и перейти к разбору супервизора? Вернуться к разговору будет нельзя.", "Завершить")) return;
  if (busy) busy.abort();
  s.status = "ended"; s.ended = Date.now(); store.save(s);
  go("report", s.id); makeReport(s);
}
function dropSession(s) {
  store.remove(s.id);
  if (!store.sessions(s.clientId).length) store.remove(s.clientId);
}

function clock() {
  const el = $("clock"), s = cur(); if (!el || !s) return;
  const lim = s.config.minutes * 60, left = lim - s.elapsed;
  el.textContent = !lim ? mmss(s.elapsed) : left > 0 ? mmss(left) : "Время вышло";
  el.classList.toggle("late", !!lim && left <= 150);
}
setInterval(() => {
  const s = cur();
  if (ui.view !== "session" || !s || busy || document.hidden || $("ask").open) return;
  s.elapsed++; clock();
  const lim = s.config.minutes * 60;
  if (lim && s.elapsed === lim) { store.save(s); toast("Время вышло. Скажи завершающую реплику и нажми «Завершить»."); }
  if (s.elapsed % 60 === 0) store.save(s);
}, 1000);

// ---------- подсказка в три шага ----------
function closeHint() { hint = null; if (hintCtl) hintCtl.abort(); hintCtl = null; drawHint(); }
async function getHint() {
  const s = cur(); if (!s || busy || hint) return;
  const c = store.client(s.clientId), ctl = hintCtl = new AbortController();
  hint = { step: 0 }; drawHint();
  try {
    const r = await claude(promptHint(c, s.msgs, store.prior(c.id, s.started)), { signal: ctl.signal, ...(SITE && { effort: "medium" }) }, true);
    if (ctl.signal.aborted) return;
    if (!r || !str(r.hint)) throw { code: "invalid_json" };
    hint = { step: 1, r }; s.hints++; store.save(s);
  } catch (e) { if (ctl.signal.aborted) return; hint = { step: -1, err: errText(e) }; }
  drawHint();
}
function drawHint() {
  const box = $("hint"); if (!box) return;
  box.hidden = !hint; buttons(); if (!hint) return;
  const r = hint.r, next = n => () => { hint.step = n; drawHint(); box.scrollTop = box.scrollHeight; };
  box.replaceChildren(...[
    h("header", null, h("h3", null, "Супервизор"), h("button", { class: "quiet", id: "hint-close", onclick: closeHint }, "Закрыть")),
    hint.step === 0 && h("p", { class: "wait" }, "Смотрит, что происходит в контакте…"),
    hint.step === -1 && h("p", { class: "err", role: "alert" }, hint.err),
    r && h("p", null, str(r.hint)),
    hint.step === 1 && h("div", null, h("button", { class: "sage", id: "hint-2", onclick: next(2) }, "Какое здесь прерывание?")),
    hint.step >= 2 && h("p", null, h("b", null, str(r.interruption)), ". ", str(r.explain)),
    hint.step === 2 && h("div", null, h("button", { class: "sage", id: "hint-3", onclick: next(3) }, "Показать примеры интервенций")),
    hint.step >= 3 && h("ol", null, arr(r.interventions).map(i => h("li", null, str(i.text), h("small", null, str(i.why))))),
  ].filter(Boolean));
  if ($("chat")) $("chat").scrollTop = $("chat").scrollHeight;
}

// ---------- голос в текст ----------
const voice = {
  d: null, on: false, base: "", rec: null, dead: false,
  SR: window.SpeechRecognition || window.webkitSpeechRecognition,
  async init() {
    this.d = await cap("dictation");
    if (this.d) {
      this.d.onPartial(({ text }) => { if (this.on) this.put(this.base + text); });
      this.d.onFinal(({ text }) => { if (this.on) { this.base += text.trim() + " "; this.put(this.base); } });
      this.d.onState(({ state }) => { if (state === "idle") this.end(); });
    }
    this.paint();
  },
  put(t) { ui.draft = t.replace(/\s+/g, " ").trimStart(); const el = $("say"); if (el) { el.value = ui.draft; grow(); el.scrollTop = el.scrollHeight; } keep(); buttons(); },
  begin() { this.on = true; this.base = ui.draft.trim() ? ui.draft.trim() + " " : ""; this.paint(); },
  end() { if (!this.on) return; this.on = false; this.paint(); buttons(); },
  fail(msg) { this.end(); this.note = msg; this.paint(); },
  toggle() {
    if (this.on) return this.stop();
    this.note = "";
    const kb = "Здесь диктовка со страницы недоступна. Нажми на поле ввода и включи микрофон на клавиатуре телефона или открой страницу в Chrome или Safari.";
    if (this.d) {
      const p = this.d.start(); this.begin();
      p.catch(e => { if (e && e.code === "not_granted") this.dead = true; this.fail(e && e.code === "dismissed" ? "Чтобы говорить голосом, разреши доступ к микрофону." : kb); });
      return;
    }
    if (!this.SR) { this.dead = true; return this.fail(kb); }
    const r = this.rec = new this.SR(); r.lang = "ru-RU"; r.interimResults = true; r.continuous = !/Android/i.test(navigator.userAgent);
    r.onresult = e => {
      let fin = "", part = "";
      for (const x of e.results) {
        const t = x[0].transcript.trim();
        if (x.isFinal) fin = t.startsWith(fin.trim()) ? t + " " : fin + t + " "; else part += t + " ";
      }
      this.put(this.base + fin + part);
    };
    r.onerror = e => { if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture") { this.dead = true; this.fail(kb); } else if (e.error !== "no-speech" && e.error !== "aborted") this.fail("Не удалось распознать речь. Попробуй ещё раз."); };
    r.onend = () => { this.end(); if (this.done) { this.done(); this.done = null; } };
    this.begin();
    try { r.start(); } catch { this.fail(kb); }
  },
  async stop() {
    if (!this.on) return;
    if (this.d) { await this.d.stop().catch(() => {}); this.end(); }
    else if (this.rec) { await new Promise(res => { this.done = res; this.rec.stop(); setTimeout(res, 1500); }); this.end(); }
  },
  paint() {
    const b = $("mic"); if (!b) return;
    b.classList.toggle("on", this.on); b.hidden = this.dead; $("say").readOnly = this.on;
    $("mic-label").textContent = this.on ? "Готово" : "Говорить";
    const n = $("mic-note"), t = this.on ? "Слушаю. Нажми «Готово», проверь текст и отправь." : this.note || "";
    n.hidden = !t; n.textContent = t;
  },
};

// ---------- разбор ----------
async function makeReport(s) {
  if (reporting.has(s.id)) return;
  reporting.add(s.id); delete reportErr[s.id];
  const show = () => { if (ui.view === "report" && ui.sid === s.id) render(); };
  show();
  try {
    const c = store.client(s.clientId);
    const r = await claude(promptReport(c, s, store.prior(c.id, s.started)), SITE ? { effort: "strong" } : { modelTier: "complex" }, true);
    if (!r || !str(r.process) || !str(r.figure) || !r.scores) throw { code: "invalid_json" };
    if (store.items.has(s.id)) { s.report = clone(r); store.save(s); }
  } catch (e) { reportErr[s.id] = errText(e); }
  reporting.delete(s.id); show();
}
const score = (r, id) => { const v = r && r.scores && r.scores[id]; const n = Math.round(Number(v && typeof v === "object" ? v.v : v)); return n >= 1 && n <= 10 ? n : null; };
const quote = (s, n) => { const m = s.msgs[Number(n) - 1]; return m && m.r === "t" ? m.text : ""; };
const STATE = { done: "Пройден", partial: "Частично", broken: "Контакт прервался здесь", none: "Не дошли" };

function cycleView(r) {
  const st = STAGES.map(x => { const g = arr(r.cycle).find(y => y.id === x.id) || {}; return { ...x, state: STATE[g.state] ? g.state : "none", text: str(g.text) }; });
  const d = "M0 142C40 142 70 140 100 134C170 120 240 105 300 75C360 45 430 18 500 18C580 18 640 85 700 112C740 130 770 138 800 140";
  const y = [134, 75, 18, 112];
  const pic = `<svg viewBox="0 0 800 156" aria-hidden="true"><defs>${st.map((_, i) => `<clipPath id="k${i}"><rect x="${i * 200}" width="200" height="156"/></clipPath><clipPath id="b${i}"><rect x="${i * 200}" width="${100}" height="156"/></clipPath>`).join("")}</defs>
  <path d="${d}" fill="none" stroke="#4d3c4e" stroke-width="3"/>
  ${st.map((x, i) => x.state === "none" ? "" : `<path d="${d}" clip-path="url(#${x.state === "broken" ? "b" : "k"}${i})" fill="none" stroke="${x.state === "broken" ? "#f0917f" : "#93c4bd"}" stroke-width="5" ${x.state === "partial" ? 'stroke-dasharray="12 9"' : ""}/>`).join("")}
  ${st.map((x, i) => x.state === "broken" ? `<circle cx="${i * 200 + 100}" cy="${y[i]}" r="11" fill="#f0917f" stroke="#150f16" stroke-width="4"/>` : "").join("")}</svg>`;
  return h("div", { class: "cycle" }, svg(pic), st.map(x => h("div", null, h("b", null, x.name), h("small", null, x.tip), h("p", null, h("span", { class: "st" }, STATE[x.state] + ". "), x.text))));
}

function reportText(s, c) {
  const r = s.report, L = [`Разбор сессии: ${c.name}, ${c.age}. ${date(s.started)}, ${LEVELS[c.level].name.toLowerCase()} уровень`, "", str(r.summary), "", "ЧТО ПОЛУЧИЛОСЬ ХОРОШО"];
  for (const g of arr(r.good)) L.push(`— ${quote(s, g.n) ? `«${quote(s, g.n)}» ` : ""}${str(g.text)}`);
  L.push("", "ЧТО МОЖНО УЛУЧШИТЬ");
  for (const g of arr(r.improve)) L.push(`— ${quote(s, g.n) ? `«${quote(s, g.n)}» ` : ""}${str(g.text)}${g.better ? ` Можно иначе: «${str(g.better)}»` : ""}`);
  L.push("", "ОСНОВНОЙ ПРОЦЕСС КЛИЕНТА", str(r.process), "", "ФИГУРА", str(r.figure), "", "ПРЕРЫВАНИЯ");
  for (const i of arr(r.interruptions)) L.push(`— ${str(i.name)}: ${str(i.shown)} ${str(i.work)}`);
  L.push("", "ЦИКЛ КОНТАКТА");
  for (const x of STAGES) { const g = arr(r.cycle).find(y => y.id === x.id) || {}; L.push(`— ${x.name}: ${STATE[g.state] || STATE.none}. ${str(g.text)}`); }
  L.push("", "НАВЫКИ");
  for (const k of SKILLS) L.push(`— ${k.name}: ${score(r, k.id) ?? "нет оценки"} из 10. ${str(r.scores[k.id] && r.scores[k.id].why)}`);
  if (str(r.safety)) L.push("", "БЕЗОПАСНОСТЬ", str(r.safety));
  L.push("", "В СЛЕДУЮЩИЙ РАЗ", str(r.next));
  return L.join("\n");
}

function viewReport() {
  const s = cur(), c = store.client(s.clientId), r = s.report;
  const mins = Math.max(1, Math.round(s.elapsed / 60));
  const head = h("div", null, h("h1", null, `Разбор: ${c.name}, ${c.age}`), h("small", null, `${date(s.started)}, ${LEVELS[c.level].name.toLowerCase()} уровень, ${mins} мин., подсказок: ${s.hints}`));
  const log = h("details", null, h("summary", { id: "log" }, "Запись сессии"), h("div", { class: "log" }, s.msgs.map(bubble)));
  if (!r) return h("div", { class: "wrap report" }, head,
    reporting.has(s.id) ? h("p", { class: "wait", role: "status" }, "Супервизор перечитывает запись и готовит разбор. Обычно это занимает одну-две минуты.")
      : h("div", { class: "start" }, h("p", { class: "err", role: "alert" }, reportErr[s.id] || "Разбор ещё не готов."), h("button", { class: "main", id: "again", onclick: () => makeReport(s) }, "Получить разбор")), log);
  const item = (g, better) => h("div", { class: "item" }, quote(s, g.n) && h("blockquote", null, quote(s, g.n)), h("p", null, str(g.text)), better && str(g.better) && h("div", { class: "better" }, h("small", null, "Можно иначе"), str(g.better)));
  return h("div", { class: "wrap report" }, head,
    h("p", { class: "lead" }, str(r.summary)),
    str(r.safety) && h("div", { class: "safety" }, h("h3", null, "Безопасность клиента"), h("p", null, str(r.safety))),
    h("section", null, h("h2", null, "Что получилось хорошо"), h("div", { class: "items" }, arr(r.good).map(g => item(g)))),
    h("section", null, h("h2", null, "Что можно улучшить"), h("div", { class: "items" }, arr(r.improve).map(g => item(g, true)))),
    h("section", { class: "two" }, h("div", null, h("h2", null, "Основной процесс клиента"), h("p", null, str(r.process))), h("div", null, h("h2", null, "Фигура"), h("p", null, str(r.figure)))),
    h("section", null, h("h2", null, "Цикл контакта"), cycleView(r)),
    arr(r.interruptions).length > 0 && h("section", null, h("h2", null, "Прерывания и работа с ними"), h("div", { class: "two" }, arr(r.interruptions).map(i => h("div", null, h("h3", null, str(i.name)), h("p", null, str(i.shown)), h("p", null, str(i.work)))))),
    h("section", null, h("h2", null, "Навыки"), h("div", { class: "scores" }, SKILLS.map(k => {
      const v = score(r, k.id);
      return h("div", { class: "score" }, h("span", null, k.name), h("b", null, v ? `${v} из 10` : "нет оценки"), h("div", { class: "bar" }, h("i", { style: `width:${(v || 0) * 10}%` })), h("small", null, str(r.scores[k.id] && r.scores[k.id].why)));
    }))),
    h("section", null, h("h2", null, "В следующий раз"), h("p", null, str(r.next))),
    h("div", { class: "row" },
      h("button", { class: "main", id: "next-meet", onclick: () => { Object.assign(ui.cfg, { mode: "return", clientId: c.id }); go("setup"); } }, "Следующая встреча с этим клиентом"),
      h("button", { id: "copy", onclick: async () => { try { await navigator.clipboard.writeText(reportText(s, c)); toast("Разбор скопирован"); } catch { toast("Не удалось скопировать. Выдели текст вручную."); } } }, "Скопировать разбор")),
    log);
}

// ---------- история и прогресс ----------
function viewHistory() {
  const done = store.all("session").filter(s => s.report).sort((a, b) => a.started - b.started);
  const clients = store.all("client").filter(c => store.sessions(c.id).length).sort((a, b) => b.updated - a.updated);
  const note = store.slow && !store.loaded ? "Хранилище долго не отвечает. Показаны сессии, сохранённые в этом браузере." : !store.loaded ? "Загружаю сессии…" : store.where === "local" ? "Сессии хранятся только в этом браузере. На другом устройстве их не будет видно, поэтому важные разборы лучше копировать." : "";
  return h("div", { class: "wrap" },
    h("div", null, h("h1", null, "Мои сессии"), note && h("p", { class: "small", role: "status" }, note)),
    !clients.length && store.loaded && h("div", { class: "start" }, h("p", null, "Здесь появятся твои клиенты, разборы и рост навыков от сессии к сессии."), h("button", { class: "main", id: "first", onclick: () => go("setup") }, "Начать первую сессию")),
    done.length > 0 && h("section", null, h("h2", null, "Навыки от сессии к сессии"), h("p", { class: "small", style: "margin:6px 0 20px" }, "Оценка супервизора по шкале до 10. Нажми на столбец, чтобы открыть разбор."),
      h("div", { class: "prog" }, SKILLS.map(k => {
        const pts = done.map(s => ({ s, v: score(s.report, k.id) })).filter(p => p.v).slice(-20);
        if (!pts.length) return null;
        const end = pts[pts.length - 1], rest = `Последняя: ${date(end.s.started)}`, info = h("small", null, rest);
        return h("figure", null, h("figcaption", null, h("span", null, k.name), h("b", null, String(end.v))),
          h("div", { class: "cols" }, pts.map(p => {
            const c = store.client(p.s.clientId), t = `${date(p.s.started)}, ${c ? c.name : ""}: ${p.v} из 10`, show = () => { info.textContent = t; }, hide = () => { info.textContent = rest; };
            return h("button", { "aria-label": t, onclick: () => go("report", p.s.id), onmouseenter: show, onfocus: show, onmouseleave: hide, onblur: hide }, h("i", { style: `height:${p.v * 10}%` }));
          })), info);
      }))),
    SITE && h("div", { class: "row" },
      clients.length > 0 && h("button", { id: "backup", onclick: saveCopy }, "Сохранить копию в файл"),
      h("label", { class: "filebtn" }, "Загрузить из файла", h("input", { type: "file", id: "restore", accept: ".json,application/json", onchange: loadCopy }))),
    clients.length > 0 && h("section", null, h("h2", { style: "margin-bottom:16px" }, "Клиенты"), clients.map(c => h("div", { class: "cl" },
      h("div", { class: "top" }, h("div", null, h("h3", null, `${c.name}, ${c.age}`), h("small", null, `${LEVELS[c.level].name} уровень. ${c.ints.length === INTS.length ? "Все прерывания" : INTS.filter(i => c.ints.includes(i.id)).map(i => i.name).join(", ")}`), h("p", null, c.request)),
        h("div", { class: "row" }, h("button", { id: "again-" + c.id, onclick: () => { Object.assign(ui.cfg, { mode: "return", clientId: c.id }); go("setup"); } }, "Новая встреча"),
          h("button", { class: "quiet", onclick: async () => { if (await ask(`Удалить клиента «${c.name}» и все встречи с ним? Восстановить их будет нельзя.`, "Удалить")) { store.sessions(c.id).forEach(s => store.remove(s.id)); store.remove(c.id); render(); } } }, "Удалить"))),
      store.sessions(c.id).map((s, i) => h("div", { class: "ses" }, h("span", null, `Встреча ${i + 1}, ${date(s.started)}`),
        h("button", { class: "quiet", onclick: () => go(s.status === "active" ? "session" : "report", s.id) }, s.status === "active" ? "Продолжить" : s.report ? "Разбор" : "Получить разбор"),
        h("button", { class: "quiet", "aria-label": `Удалить встречу ${i + 1}`, onclick: async () => { if (await ask("Удалить эту встречу? Клиент её забудет, восстановить запись будет нельзя.", "Удалить")) { dropSession(s); render(); } } }, "Удалить")))))));
}

function saveCopy() {
  const a = h("a", { href: URL.createObjectURL(new Blob([JSON.stringify({ app: "geshtalt", items: [...store.items.values()] })], { type: "application/json" })), download: `geshtalt-${new Date().toLocaleDateString("sv")}.json` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function loadCopy(e) {
  try {
    const d = JSON.parse(await e.target.files[0].text());
    if (d.app !== "geshtalt") throw 0;
    const ok = arr(d.items).filter(x => typeof x.id === "string" && (x.kind === "client" ? x.name && LEVELS[x.level] && Array.isArray(x.ints) && x.params && x.hidden : x.kind === "session" && Array.isArray(x.msgs) && x.config));
    const ids = new Set([...store.items.keys(), ...ok.map(x => x.id)]);
    let n = 0;
    for (const x of ok) if (!store.items.has(x.id) && (x.kind === "client" || ids.has(x.clientId))) { store.save(x); n += x.kind === "session"; }
    render(); toast(n ? `Загружено встреч: ${n}` : "Новых встреч в файле нет");
  } catch { toast("Не удалось прочитать файл"); }
}

// ---------- запуск ----------
if (SITE) { keyFromLink(); addEventListener("hashchange", () => { keyFromLink(); render(); }); }
for (const b of document.querySelectorAll("nav button")) b.onclick = () => go(b.dataset.go);
document.addEventListener("visibilitychange", () => { const s = cur(); if (document.hidden && ui.view === "session" && s) store.save(s); });
store.init(); voice.init(); render();
}
