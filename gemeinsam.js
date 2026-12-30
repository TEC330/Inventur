"use strict";
const $ = id => document.getElementById(id);
const CFG = window.INVENTUR || {};

// el("div", {class:"x", onclick:f}, "Text", kind) – Text wird nie als HTML gelesen
function el(tag, attr, ...kinder) {
  const e = document.createElement(tag);
  for (const k in attr || {}) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), attr[k]);
    else if (attr[k] === true) e.setAttribute(k, "");
    else if (attr[k] !== false && attr[k] != null) e.setAttribute(k, attr[k]);
  }
  e.append(...kinder.filter(x => x != null && x !== false));
  return e;
}

async function rpc(name, args) {
  const kopf = { "Content-Type": "application/json", apikey: CFG.schluessel };
  if (CFG.schluessel.startsWith("eyJ")) kopf.Authorization = "Bearer " + CFG.schluessel;
  const ab = new AbortController(), uhr = setTimeout(() => ab.abort(), 20000);
  try {
    const r = await fetch(CFG.url.replace(/\/+$/, "") + "/rest/v1/rpc/" + name,
      { method: "POST", headers: kopf, body: JSON.stringify(args || {}), signal: ab.signal });
    if (!r.ok) throw new Error("Server " + r.status + ": " + (await r.text()).slice(0, 200));
    return await r.json();
  } finally { clearTimeout(uhr); }
}

const zahl = n => Number(n).toLocaleString("de-AT", { maximumFractionDigits: 3 });
const runden = n => Math.round(n * 1000) / 1000;
const uhrzeit = t => new Date(t).toLocaleString("de-AT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const LOGINFEHLER = { pin: "PIN oder Passwort ist falsch.", zuviele: "Zu viele Fehlversuche. Bitte 10 Minuten warten." };

// Eigener Dialog. Liefert true/false.
function fragen(titel, text, ja, nein) {
  return new Promise(ok => {
    const zu = w => { d.remove(); ok(w); };
    const d = el("div", { class: "dialog", role: "alertdialog", "aria-modal": "true", "aria-label": titel },
      el("div", { class: "karte" }, el("h2", {}, titel), el("p", {}, text),
        el("div", { class: "reihe" },
          nein !== null && el("button", { class: "leise", onclick: () => zu(false) }, nein || "Abbrechen"),
          el("button", { class: "haupt", onclick: () => zu(true) }, ja || "OK"))));
    document.body.append(d);
    d.querySelector("button").focus();
  });
}
