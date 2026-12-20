import { getShowMerch } from "./common.js";
import { supabase } from "./supabase-client.js";

const MAX_QTY = 10;
const TXN_RE = /^\d{12}$/; // UPI reference numbers are 12 digits

let SCRIPT_URL = "", UPI_ACCOUNTS = [], CATEGORIES = [], ITEMS = [], COMBOS = [];

const root = document.getElementById("merch-root");
const inr = (n) => "₹" + n.toLocaleString("en-IN");
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  kids.flat().forEach((k) => n.append(k));
  return n;
};

const state = { name: "", roll: "", email: "", txn: "", paid: false, qty: {}, sizes: {}, submitting: false };

function tryCombo(c, pool) {
  const left = pool.slice(), taken = [];
  const rules = [...c.rules].sort((a, b) => (b.item_id ? 1 : 0) - (a.item_id ? 1 : 0)); // specific items first
  for (const r of rules) {
    let need = r.qty;
    for (let i = 0; i < left.length && need > 0; ) {
      const u = left[i];
      if (r.item_id ? u.id === r.item_id : u.category === r.category) { taken.push(u); left.splice(i, 1); need--; }
      else i++;
    }
    if (need > 0) return null;
  }
  return taken;
}

function totals() {
  const units = [];
  ITEMS.forEach((i) => { for (let n = 0; n < state.qty[i.id]; n++) units.push({ id: i.id, category: i.category, price: i.price }); });
  const sum = (a) => a.reduce((x, u) => x + u.price, 0);
  const subtotal = sum(units);

  let pool = units.sort((a, b) => a.price - b.price);
  const applied = {}; // combo id -> {name, count, discount}
  let discount = 0;
  for (;;) {
    let best = null;
    for (const c of COMBOS) {
      const taken = tryCombo(c, pool);
      if (!taken) continue;
      const d = sum(taken) - c.price;
      if (d > 0 && (!best || d > best.d)) best = { c, taken, d };
    }
    if (!best) break;
    discount += best.d;
    const a = (applied[best.c.id] ||= { name: best.c.name, count: 0, discount: 0 });
    a.count++; a.discount += best.d;
    pool = pool.filter((u) => !best.taken.includes(u));
  }
  return { subtotal, discount, total: subtotal - discount, applied: Object.values(applied) };
}

/* ---------- UI helpers ---------- */
function stepper(getVal, setVal) {
  const out = el("output", { textContent: String(getVal()) });
  const minus = el("button", { type: "button", textContent: "−", ariaLabel: "Decrease quantity" });
  const plus = el("button", { type: "button", textContent: "+", ariaLabel: "Increase quantity" });
  const sync = () => {
    out.textContent = String(getVal());
    minus.disabled = getVal() <= 0;
    plus.disabled = getVal() >= MAX_QTY;
  };
  minus.onclick = () => { setVal(getVal() - 1); sync(); };
  plus.onclick = () => { setVal(getVal() + 1); sync(); };
  sync();
  return el("div", { className: "stepper" }, minus, out, plus);
}

function section(idx, title, ...body) {
  return el("section", { className: "section" },
    el("div", { className: "section-head" }, el("h2", {}, el("span", { className: "idx", textContent: idx + "." }), title)),
    el("div", { className: "cell" }, el("div", { className: "cell-body" }, ...body))
  );
}

function field(label, key, type = "text", attrs = {}) {
  const input = el("input", { type, id: "f-" + key, required: true, autocomplete: attrs.autocomplete || "off", inputMode: attrs.inputMode || "text" });
  input.oninput = () => { state[key] = input.value.trim(); refresh(); };
  return el("div", { className: "merch-field" }, el("label", { htmlFor: "f-" + key, textContent: label }), input);
}

function itemImg(src, alt) {
  const img = el("img", { className: "merch-img", src: src || "", alt, loading: "lazy" });
  img.onerror = () => { img.style.visibility = "hidden"; };
  return img;
}

function itemCard(item) {
  const sizesBox = el("div", { className: "merch-sizes" });
  const card = el("div", { className: "merch-item" });
  const opts = item.sizeOpts;

  const renderSizes = () => {
    sizesBox.replaceChildren(...state.sizes[item.id].map((val, i) => {
      const sel = el("select", { id: `${item.id}-size-${i}`, required: true },
        el("option", { value: "", textContent: "Select size" }),
        ...opts.map((z) => el("option", { value: z, textContent: z, selected: z === val }))
      );
      const wrap = el("div", { className: "merch-size" + (val ? "" : " missing") },
        el("label", { htmlFor: sel.id, textContent: `${item.name} #${i + 1} size` }), sel);
      sel.onchange = () => { state.sizes[item.id][i] = sel.value; wrap.classList.toggle("missing", !sel.value); refresh(); };
      return wrap;
    }));
  };

  const setQty = (v) => {
    v = Math.max(0, Math.min(MAX_QTY, v));
    state.qty[item.id] = v;
    if (opts.length) {
      const arr = state.sizes[item.id];
      while (arr.length < v) arr.push("");
      arr.length = v;
      renderSizes();
    }
    card.classList.toggle("active", v > 0);
    refresh();
  };

  card.append(
    itemImg(item.img, item.name),
    el("div", {}, el("div", { className: "merch-name", textContent: item.name }), el("div", { className: "merch-price", textContent: inr(item.price) })),
    stepper(() => state.qty[item.id], setQty),
    sizesBox
  );
  return card;
}

function describeCombo(c) {
  const catById = Object.fromEntries(CATEGORIES.map((x) => [x.id, x]));
  return c.rules.map((r) => {
    if (r.item_id) return `${r.qty} × ${ITEMS.find((i) => i.id === r.item_id).name}`;
    const cat = catById[r.category];
    return `${r.qty} ${r.qty > 1 ? cat.label : cat.singular}`;
  }).join(" + ");
}

/* ---------- build ---------- */
let summaryEl, payEl, submitBtn, hintEl, errEl;

function build() {
  root.replaceChildren();
  let n = 0;
  const idx = () => String(++n).padStart(2, "0");

  root.append(section(idx(), "Your details",
    el("div", { className: "merch-fields" },
      field("Full name", "name", "text", { autocomplete: "name" }),
      field("Roll number", "roll"),
      field("Email", "email", "email", { autocomplete: "email", inputMode: "email" })
    )
  ));

  if (COMBOS.length) {
    root.append(section(idx(), "Combo deals",
      el("p", { className: "merch-hint", textContent: "Applied automatically at checkout when your cart qualifies." }),
      el("div", { className: "merch-deals" }, ...COMBOS.map((c) =>
        el("div", { className: "merch-deal" },
          el("span", { textContent: `${c.name}: ${describeCombo(c)}` }),
          el("strong", { textContent: inr(c.price) })
        )))
    ));
  }

  CATEGORIES.forEach((cat) => {
    const items = ITEMS.filter((i) => i.category === cat.id);
    if (!items.length) return;
    root.append(section(idx(), cat.label, el("div", { className: "merch-grid" }, ...items.map(itemCard))));
  });

  summaryEl = el("div");
  payEl = el("div");
  const txnField = field("UPI transaction ID (12 digits)", "txn", "text", { inputMode: "numeric" });
  txnField.querySelector("input").maxLength = 12;
  const paidBox = el("input", { type: "checkbox", id: "f-paid" });
  paidBox.onchange = () => { state.paid = paidBox.checked; refresh(); };
  submitBtn = el("button", { type: "button", className: "btn btn-primary", textContent: "Submit order" });
  submitBtn.onclick = submit;
  hintEl = el("p", { className: "merch-hint" });
  errEl = el("p", { className: "merch-error", hidden: true });

  root.append(section(idx(), "Pay and confirm",
    summaryEl, payEl,
    el("div", { style: "margin-top:18px" }, txnField),
    el("label", { className: "merch-check", htmlFor: "f-paid" }, paidBox, "I have paid the exact amount shown above"),
    el("div", { className: "merch-submit" }, submitBtn),
    hintEl, errEl
  ));
}

/* ---------- payment / QR ---------- */
let currentAcc = null;
function randomAcc(exclude) {
  const pool = UPI_ACCOUNTS.filter((a) => a.vpa !== exclude?.vpa);
  const list = pool.length ? pool : UPI_ACCOUNTS;
  return list[Math.floor(Math.random() * list.length)];
}
function account() {
  if (!currentAcc) {
    const saved = sessionStorage.getItem("merch_upi");
    currentAcc = UPI_ACCOUNTS.find((a) => a.vpa === saved) || randomAcc();
    sessionStorage.setItem("merch_upi", currentAcc.vpa);
  }
  return currentAcc;
}
function switchAccount() {
  currentAcc = randomAcc(currentAcc);
  sessionStorage.setItem("merch_upi", currentAcc.vpa);
  lastQrKey = "";
  refresh();
}

let lastQrKey = "";
function renderPay(total) {
  const acc = account();
  if (total <= 0) { payEl.replaceChildren(el("p", { className: "state", textContent: "Add at least one item to see the payment QR." })); lastQrKey = ""; return; }
  const key = acc.vpa + total;
  if (key === lastQrKey) return;
  lastQrKey = key;

  const link = `upi://pay?pa=${encodeURIComponent(acc.vpa)}&pn=${encodeURIComponent(acc.name)}&am=${total}&cu=INR&tn=${encodeURIComponent("KERNEL merch")}`;
  const qr = qrcode(0, "M");
  qr.addData(link);
  qr.make();
  const frame = el("div", { className: "qr-frame" });
  frame.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 0, scalable: true });

  payEl.replaceChildren(el("div", { className: "pay-box" },
    frame,
    el("div", { className: "pay-meta" },
      el("div", {}, "Pay ", el("strong", { textContent: inr(total) }), " to ", el("strong", { textContent: acc.name })),
      el("div", {}, "UPI ID: ", el("code", { textContent: acc.vpa })),
      el("a", { className: "btn", href: link, textContent: "Open in UPI app" }),
      ...(UPI_ACCOUNTS.length > 1 ? [
        el("button", { type: "button", className: "btn", textContent: "Payment failing? Use a different UPI ID", onclick: switchAccount }),
        el("p", { className: "merch-hint", textContent: "Only switch if you have not paid yet. If you already paid, keep this ID." }),
      ] : []),
      el("p", { className: "merch-hint", textContent: "After paying, copy the 12-digit UPI reference / transaction ID from your payment app and enter it below." })
    )
  ));
}

/* ---------- validation + refresh ---------- */
function problem() {
  const t = totals();
  if (!state.name) return "Enter your name.";
  if (!state.roll) return "Enter your roll number.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(state.email)) return "Enter a valid email.";
  if (t.subtotal <= 0) return "Add at least one item.";
  if (ITEMS.some((i) => i.sizeOpts.length && state.sizes[i.id].some((z) => !z))) return "Choose a size for every item that needs one.";
  if (!TXN_RE.test(state.txn)) return "Enter the 12-digit UPI transaction ID.";
  if (!state.paid) return "Confirm that you have paid.";
  return "";
}

function refresh() {
  const t = totals();
  const lines = ITEMS.filter((i) => state.qty[i.id]).map((i) => [`${i.name} × ${state.qty[i.id]}`, i.price * state.qty[i.id]]);

  summaryEl.replaceChildren(
    ...lines.map(([l, v]) => el("div", { className: "merch-line" }, el("span", { textContent: l }), el("span", { textContent: inr(v) }))),
    ...t.applied.map((a) => el("div", { className: "merch-line save" },
      el("span", { textContent: `${a.name} applied${a.count > 1 ? " × " + a.count : ""}` }),
      el("span", { textContent: "−" + inr(a.discount) }))),
    el("div", { className: "merch-line total" }, el("span", { textContent: "Total" }), el("span", { textContent: inr(t.total) }))
  );
  renderPay(t.total);

  const p = problem();
  submitBtn.disabled = !!p || state.submitting;
  hintEl.textContent = p;
}

/* ---------- submit ---------- */
function orderLines() {
  const catLabel = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.label]));
  return ITEMS.flatMap((i) => {
    if (!state.qty[i.id]) return [];
    if (!i.sizeOpts.length) return [{ category: catLabel[i.category], item: i.name, size: "", qty: state.qty[i.id] }];
    const bySize = {};
    state.sizes[i.id].forEach((z) => (bySize[z] = (bySize[z] || 0) + 1));
    return Object.entries(bySize).map(([size, qty]) => ({ category: catLabel[i.category], item: i.name, size, qty }));
  });
}

async function submit() {
  if (problem() || state.submitting) return;
  const t = totals();
  const acc = account();
  state.submitting = true;
  submitBtn.disabled = true;
  submitBtn.textContent = "Submitting…";
  errEl.hidden = true;

  const payload = {
    name: state.name, roll: state.roll, email: state.email,
    lines: orderLines(),
    combos: t.applied.map((a) => `${a.name} x${a.count}`).join("; "),
    subtotal: t.subtotal, discount: t.discount, total: t.total,
    upiId: acc.vpa, txnId: state.txn,
  };

  try {
    if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(SCRIPT_URL)) throw new Error("Order form is not configured yet (script_url in merch_config).");
    const res = await fetch(SCRIPT_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(payload) });
    const text = await res.text();
    let out;
    try { out = JSON.parse(text); } catch { console.error("Apps Script response:", res.status, text); throw new Error("Server sent an invalid response. Check the Apps Script deployment."); }
    if (!out.ok) throw new Error(out.error === "duplicate" ? "This transaction ID has already been used." : "Could not save your order.");
    root.replaceChildren(el("div", { className: "merch-done" },
      el("h2", { textContent: "Order received" }),
      el("p", { textContent: `Thanks, ${state.name}. Your payment of ${inr(t.total)} (ref ${state.txn}) will be verified and your merch handed over soon.` })
    ));
  } catch (e) {
    errEl.textContent = e.message || "Something went wrong. Please try again.";
    errEl.hidden = false;
    state.submitting = false;
    submitBtn.textContent = "Submit order";
    refresh();
  }
}

/* ---------- load config ---------- */
async function loadConfig() {
  const [cats, items, combos, rules, upi, cfg] = await Promise.all([
    supabase.from("merch_categories").select("*").eq("active", true).order("sort"),
    supabase.from("merch_items").select("*").eq("active", true).order("sort"),
    supabase.from("merch_combos").select("*").eq("active", true).order("sort"),
    supabase.from("merch_combo_rules").select("*"),
    supabase.from("merch_upi").select("name,vpa").eq("active", true).order("id"),
    supabase.from("merch_config").select("script_url").eq("id", 1).maybeSingle(),
  ]);
  if ([cats, items, combos, rules, upi].some((r) => r.error) || !upi.data?.length) throw new Error("config");

  SCRIPT_URL = cfg.data?.script_url || "";
  UPI_ACCOUNTS = upi.data;
  CATEGORIES = cats.data;
  const catById = Object.fromEntries(CATEGORIES.map((c, i) => [c.id, { ...c, order: i }]));

  ITEMS = items.data
    .filter((i) => catById[i.category])
    .map((i) => ({ ...i, sizeOpts: (i.sizes?.length ? i.sizes : catById[i.category].sizes) || [] }))
    .sort((a, b) => catById[a.category].order - catById[b.category].order); // stable: keeps item sort within a category

  const itemIds = new Set(ITEMS.map((i) => i.id));
  COMBOS = combos.data
    .map((c) => ({ ...c, rules: rules.data.filter((r) => r.combo_id === c.id) }))
    .filter((c) => c.rules.length && c.rules.every((r) => (r.item_id ? itemIds.has(r.item_id) : catById[r.category])));

  ITEMS.forEach((i) => { state.qty[i.id] = 0; if (i.sizeOpts.length) state.sizes[i.id] = []; });
}

/* ---------- init ---------- */
(async () => {
  const enabled = await getShowMerch();
  if (!enabled) {
    root.replaceChildren(el("p", { className: "state", textContent: "Merch orders are not open right now." }));
    return;
  }
  try {
    await loadConfig();
  } catch {
    root.replaceChildren(el("p", { className: "state error", textContent: "Could not load the merch catalogue. Please refresh." }));
    return;
  }
  build();
  refresh();
})();