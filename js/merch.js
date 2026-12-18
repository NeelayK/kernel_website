import { getShowMerch } from "./common.js";
import { supabase } from "./supabase-client.js";

/* ============ CONFIG — edit these ============ */
const SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwkXpA0OBdvGqEWHFZqsrbBjznZNuDU6kqDx-lEAHR3L3GICOOpnpUa2gI4Or9s4Zmm/exec";

let UPI_ACCOUNTS = [], STICKERS = [], SHIRTS = [], COMBO = null; // loaded from Supabase
const COMBO_LABEL = "Combo";

const MAX_QTY = 10;
const TXN_RE = /^\d{12}$/; // UPI reference numbers are 12 digits
/* ============================================= */

const root = document.getElementById("merch-root");
const inr = (n) => "₹" + n.toLocaleString("en-IN");
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  kids.flat().forEach((k) => n.append(k));
  return n;
};

const state = {
  name: "", roll: "", email: "", txn: "", paid: false,
  stickers: {}, // id -> qty
  shirts: {},   // id -> array of chosen sizes ("" = not chosen)
  submitting: false,
};

/* ---------- pricing ---------- */
function totals() {
  const stickerPrices = [], shirtPrices = [];
  STICKERS.forEach((s) => stickerPrices.push(...Array(state.stickers[s.id]).fill(s.price)));
  SHIRTS.forEach((s) => shirtPrices.push(...Array(state.shirts[s.id].length).fill(s.price)));
  stickerPrices.sort((a, b) => a - b);
  shirtPrices.sort((a, b) => a - b);
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const subtotal = sum(stickerPrices) + sum(shirtPrices);

  let k = COMBO ? Math.min(
    Math.floor(shirtPrices.length / COMBO.shirts),
    Math.floor(stickerPrices.length / COMBO.stickers)
  ) : 0;
  let discount = 0;
  while (k > 0) {
    const value = sum(shirtPrices.slice(0, k * COMBO.shirts)) + sum(stickerPrices.slice(0, k * COMBO.stickers));
    discount = value - k * COMBO.price;
    if (discount > 0) break;
    discount = 0;
    k--;
  }
  return { subtotal, discount, combos: k, total: subtotal - discount };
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
  const img = el("img", { className: "merch-img", src, alt, loading: "lazy" });
  img.onerror = () => { img.style.visibility = "hidden"; };
  return img;
}

/* ---------- build ---------- */
let summaryEl, payEl, submitBtn, hintEl, errEl;

function build() {
  root.replaceChildren();

  // 1. details
  root.append(section("01", "Your details",
    el("div", { className: "merch-fields" },
      field("Full name", "name", "text", { autocomplete: "name" }),
      field("Roll number", "roll"),
      field("Email", "email", "email", { autocomplete: "email", inputMode: "email" })
    )
  ));

  // 2. stickers
  const stickerGrid = el("div", { className: "merch-grid" });
  STICKERS.forEach((s) => {
    const card = el("div", { className: "merch-item" },
      itemImg(s.img, s.name),
      el("div", {}, el("div", { className: "merch-name", textContent: s.name }), el("div", { className: "merch-price", textContent: inr(s.price) })),
      stepper(() => state.stickers[s.id], (v) => { state.stickers[s.id] = Math.max(0, Math.min(MAX_QTY, v)); card.classList.toggle("active", state.stickers[s.id] > 0); refresh(); })
    );
    stickerGrid.append(card);
  });
  root.append(section("02", "Stickers", stickerGrid));

  // 3. shirts
  const shirtGrid = el("div", { className: "merch-grid" });
  SHIRTS.forEach((s) => {
    const sizesBox = el("div", { className: "merch-sizes" });
    const card = el("div", { className: "merch-item" });
    const renderSizes = () => {
      sizesBox.replaceChildren(...state.shirts[s.id].map((val, i) => {
        const sel = el("select", { id: `${s.id}-size-${i}`, required: true },
          el("option", { value: "", textContent: "Select size" }),
          ...s.sizes.map((z) => el("option", { value: z, textContent: z, selected: z === val }))
        );
        const wrap = el("div", { className: "merch-size" + (val ? "" : " missing") }, el("label", { htmlFor: sel.id, textContent: `${s.name} #${i + 1} size` }), sel);
        sel.onchange = () => { state.shirts[s.id][i] = sel.value; wrap.classList.toggle("missing", !sel.value); refresh(); };
        return wrap;
      }));
    };
    const setQty = (v) => {
      v = Math.max(0, Math.min(MAX_QTY, v));
      const arr = state.shirts[s.id];
      while (arr.length < v) arr.push("");
      arr.length = v;
      card.classList.toggle("active", v > 0);
      renderSizes();
      refresh();
    };
    card.append(
      itemImg(s.img, s.name),
      el("div", {}, el("div", { className: "merch-name", textContent: s.name }), el("div", { className: "merch-price", textContent: inr(s.price) })),
      stepper(() => state.shirts[s.id].length, setQty),
      sizesBox
    );
    shirtGrid.append(card);
  });
  root.append(section("03", "Shirts", shirtGrid));

  // 4. payment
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

  root.append(section("04", "Pay and confirm",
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
  if (SHIRTS.some((s) => state.shirts[s.id].some((z) => !z))) return "Choose a size for every shirt.";
  if (!TXN_RE.test(state.txn)) return "Enter the 12-digit UPI transaction ID.";
  if (!state.paid) return "Confirm that you have paid.";
  return "";
}

function refresh() {
  const t = totals();
  const lines = [];
  STICKERS.forEach((s) => state.stickers[s.id] && lines.push([`${s.name} × ${state.stickers[s.id]}`, state.stickers[s.id] * s.price]));
  SHIRTS.forEach((s) => state.shirts[s.id].length && lines.push([`${s.name} × ${state.shirts[s.id].length}`, state.shirts[s.id].length * s.price]));

  summaryEl.replaceChildren(
    ...lines.map(([l, v]) => el("div", { className: "merch-line" }, el("span", { textContent: l }), el("span", { textContent: inr(v) }))),
    ...(t.discount ? [el("div", { className: "merch-line save" }, el("span", { textContent: `${COMBO_LABEL} applied × ${t.combos}` }), el("span", { textContent: "−" + inr(t.discount) }))] : []),
    el("div", { className: "merch-line total" }, el("span", { textContent: "Total" }), el("span", { textContent: inr(t.total) }))
  );
  renderPay(t.total);

  const p = problem();
  submitBtn.disabled = !!p || state.submitting;
  hintEl.textContent = p;
}

/* ---------- submit ---------- */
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
    stickers: STICKERS.filter((s) => state.stickers[s.id]).map((s) => `${s.name} x${state.stickers[s.id]}`).join(", "),
    shirts: SHIRTS.filter((s) => state.shirts[s.id].length).map((s) => `${s.name} (${state.shirts[s.id].join(", ")})`).join("; "),
    subtotal: t.subtotal, discount: t.discount, total: t.total,
    upiId: acc.vpa, txnId: state.txn,
  };

  try {
    if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(SCRIPT_URL)) throw new Error("SCRIPT_URL is not set to a valid Apps Script web app URL.");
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
  const [items, upi, cfg] = await Promise.all([
    supabase.from("merch_items").select("*").eq("active", true).order("sort"),
    supabase.from("merch_upi").select("name,vpa").eq("active", true).order("id"),
    supabase.from("merch_config").select("*").eq("id", 1).maybeSingle(),
  ]);
  if (items.error || upi.error || !upi.data?.length) throw new Error("config");

  STICKERS = items.data.filter((i) => i.kind === "sticker");
  SHIRTS = items.data.filter((i) => i.kind === "shirt").map((i) => ({ ...i, sizes: i.sizes || [] }));
  UPI_ACCOUNTS = upi.data;
  const c = cfg.data;
  COMBO = c && c.combo_shirts && c.combo_stickers && c.combo_price != null
    ? { shirts: c.combo_shirts, stickers: c.combo_stickers, price: c.combo_price }
    : null;

  STICKERS.forEach((s) => (state.stickers[s.id] = 0));
  SHIRTS.forEach((s) => (state.shirts[s.id] = []));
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