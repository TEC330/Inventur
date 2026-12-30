"use strict";
/* ---------- Speicher am Gerät (IndexedDB) ---------- */
let idb;
const idbOeffnen = () => new Promise((ok, no) => {
  const r = indexedDB.open("inventur", 1);
  r.onupgradeneeded = () => { r.result.createObjectStore("kv"); r.result.createObjectStore("warteschlange", { keyPath: "id" }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
function tx(store, modus, f) {
  return new Promise((ok, no) => {
    // "strict": erst fertig, wenn es wirklich auf dem Speicher liegt (leerer Akku!)
    const t = idb.transaction(store, modus, { durability: "strict" }), r = f(t.objectStore(store));
    t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error);
  });
}
const kvLesen = k => tx("kv", "readonly", s => s.get(k));
const kvSetzen = (k, v) => tx("kv", "readwrite", s => { s.put(v, k); });

/* ---------- Zustand ---------- */
let sitzung = null, artikel = [], version = 0;
let runde = 1, seit = 0, vomServer = new Map(), warten = new Map();
let jeArtikel = new Map(), nachPid = new Map(), nachCode = new Map(), nachWaage = new Map();
let aktuell = null, anzahl = 40, scanner = false, link = null, offen = true, netzFehler = "";

const norm = c => c.replace(/^0+(?=\d)/, "");
function artikelSetzen(roh) {
  nachPid = new Map(); nachCode = new Map(); nachWaage = new Map();
  const dazu = (m, k, a) => { const l = m.get(k); if (!l) m.set(k, [a]); else if (!l.includes(a)) l.push(a); };
  artikel = roh.map(([pid, bc]) => {
    const m = /^\[([^\]]+)\]\s*(.*)$/.exec(pid), codes = (bc || "").split(/[,;\s]+/).filter(Boolean);
    const a = { pid, nr: m ? m[1] : "", name: (m ? m[2] : pid).trim(), codes };
    let waage = false;
    for (const c of codes) {
      dazu(nachCode, norm(c), a);
      if (/^2\d{6}99999\d$/.test(c)) { waage = true; dazu(nachWaage, c.slice(0, 7), a); }
    }
    if (a.nr) dazu(nachCode, norm(a.nr), a);
    a.kg = /(per|pro|je|\/)\s*kg\b/i.test(a.name) || (waage && !/\d\s*k?g\b|pack|st(ü|u)ck/i.test(a.name));
    a.such = (a.name + " " + a.nr + " " + codes.join(" ")).toLowerCase();
    nachPid.set(pid, a);
    return a;
  });
}
function neuRechnen() {
  jeArtikel = new Map();
  const alle = new Map(vomServer);
  warten.forEach((b, id) => alle.set(id, b));
  alle.forEach(b => {
    if (b.storniert) return;
    const k = b.product_id || "?" + b.barcode, l = jeArtikel.get(k);
    if (l) l.push(b); else jeArtikel.set(k, [b]);
  });
}
const summe = k => runden((jeArtikel.get(k) || []).reduce((s, b) => s + Number(b.menge), 0));

/* ---------- Abgleich mit der Datenbank ---------- */
let laeuft = false, nochmal = false;
async function abgleich() {
  if (!sitzung) return;
  if (laeuft) { nochmal = true; return; }
  laeuft = true;
  const s = sitzung;
  try {
    const paket = [...warten.values()].slice(0, 300);
    const r = await rpc("inv_sync", { p_token: s.token, p_buchungen: paket, p_seit: seit, p_runde: runde, p_wartend: warten.size });
    if (sitzung !== s) return;
    if (r.fehler) { sitzung = null; await kvSetzen("sitzung", null); zeigeLogin("Bitte den neuen Link der Filiale öffnen. Alle Zählungen auf diesem Gerät bleiben erhalten."); return; }
    netzFehler = "";
    const neuGesperrt = offen !== r.offen; offen = r.offen;
    let geaendert = neuGesperrt;
    if (r.runde !== runde) { vomServer.clear(); runde = r.runde; seit = 0; geaendert = true; }
    for (const b of r.buchungen) { vomServer.set(b.id, b); seit = Math.max(seit, b.seq); geaendert = true; }
    if (geaendert) await kvSetzen("stand", { runde, seit, buchungen: [...vomServer.values()] });
    // Erst aus der Warteschlange nehmen, wenn der Server bestätigt hat und es inzwischen nicht geändert wurde
    const weg = paket.filter(b => (r.ok || []).includes(b.id) && warten.get(b.id) === b);
    if (weg.length) {
      await tx("warteschlange", "readwrite", st => { weg.forEach(b => st.delete(b.id)); });
      weg.forEach(b => { if (warten.get(b.id) === b) warten.delete(b.id); });
      geaendert = true;
    }
    if (r.version !== version) { await artikelLaden(); geaendert = true; }
    if (warten.size && offen) nochmal = true;
    if (geaendert) { neuRechnen(); zeichnen(); }
  } catch (e) {
    netzFehler = navigator.onLine === false || e.name === "AbortError" || e instanceof TypeError ? "Kein Netz" : "Serverfehler";
    console.error(e); nochmal = false;
  } finally {
    laeuft = false; status();
    if (nochmal) { nochmal = false; setTimeout(abgleich, 100); }
  }
}
async function artikelLaden() {
  const r = await rpc("inv_artikel_laden", { p_token: sitzung.token });
  if (r.fehler) throw new Error(r.fehler);
  artikelSetzen(r.artikel); version = r.version;
  if (r.runde !== runde) { vomServer.clear(); runde = r.runde; seit = 0; await kvSetzen("stand", { runde, seit, buchungen: [] }); }
  await kvSetzen("artikel", { version, liste: r.artikel });
}
async function speichern(b) {
  await tx("warteschlange", "readwrite", s => { s.put(b); });
  warten.set(b.id, b); neuRechnen(); status(); abgleich();
}
function neueId() {
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
  const h = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
  return h.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}
const buchung = f => Object.assign({ id: neueId(), product_id: null, barcode: null, notiz: null, wer: sitzung.wer,
  zeit: new Date().toISOString(), storniert: false, runde }, f);

/* ---------- Suche ---------- */
function perCode(eingabe) {
  const c = eingabe.replace(/[\s-]/g, "");
  if (!c) return { liste: [] };
  const l = nachCode.get(norm(c));
  if (l) return { liste: l };
  if (/^2\d{12}$/.test(c) && nachWaage.has(c.slice(0, 7)))
    return { liste: nachWaage.get(c.slice(0, 7)), kg: CFG.etikettEnthaeltGramm ? Number(c.slice(7, 12)) / 1000 : null };
  return { liste: [] };
}
function perText(q) {
  const w = q.toLowerCase().split(/\s+/).filter(Boolean);
  return artikel.filter(a => w.every(x => a.such.includes(x)));
}
function eanFertig() {
  const q = $("ean").value.trim(); if (!q) return;
  const r = perCode(q);
  if (r.liste.length === 1) return artikelOeffnen(r.liste[0], r.kg);
  if (r.liste.length > 1) return trefferListe(r.liste, "Mehrere Artikel haben diesen Barcode. Welcher ist es?", r.kg);
  const t = perText(q);
  if (t.length === 1 && !/^\d{8,}$/.test(q)) return artikelOeffnen(t[0]);
  if (t.length) return trefferListe(t.slice(0, 40), t.length + " Treffer");
  if (/^\d{6,14}$/.test(q)) return unbekanntOeffnen(q);
  $("treffer").replaceChildren(el("p", { class: "fehler", role: "alert" }, "Nichts gefunden. Bitte Barcode oder Namen prüfen."));
}
function zeile(a, kg) {
  const g = jeArtikel.has(a.pid);
  return el("li", {}, el("button", { type: "button", onclick: () => artikelOeffnen(a, kg) },
    el("span", { class: "name" }, a.name, el("small", {}, a.codes[0] || a.nr || "ohne Barcode")),
    el("span", { class: "wert" + (g ? " da" : "") }, g ? "✓ " + zahl(summe(a.pid)) + (a.kg ? " kg" : "") : "leer")));
}
function trefferListe(l, text, kg) {
  $("treffer").replaceChildren(el("p", { class: "grau" }, text), el("ul", { class: "liste" }, ...l.map(a => zeile(a, kg))));
}
// Startansicht: zuletzt Gezähltes zum Nachsehen, darunter alles, was noch leer ist
function startListe() {
  const l = [];
  jeArtikel.forEach(x => l.push(...x));
  const m = l.filter(b => b.wer === sitzung.wer).sort((a, b) => a.zeit < b.zeit ? 1 : -1);
  const letzte = [...new Set(m.map(b => b.product_id || "?" + b.barcode))].slice(0, 3);
  const leer = artikel.filter(a => !jeArtikel.has(a.pid));
  $("treffer").replaceChildren(el("p", { class: "grau", style: "margin:10px 0" }, artikel.length ? zahl(artikel.length - leer.length) + " von " + zahl(artikel.length) + " Artikeln gezählt" : "Noch keine Artikel geladen. Dafür ist einmal Internet nötig."),
    el("ul", { class: "liste" },
      ...letzte.map(k => { const a = nachPid.get(k); return a ? zeile(a) : el("li", {}, el("button", { type: "button", onclick: () => unbekanntOeffnen(k.slice(1)) },
        el("span", { class: "name" }, "Unbekannt: " + (jeArtikel.get(k)[0].notiz || ""), el("small", {}, k.slice(1))), el("span", { class: "wert da" }, "✓ " + zahl(summe(k))))); }),
      leer.length ? el("li", {}, el("h2", {}, "Noch leer")) : artikel.length && el("li", {}, el("h2", { class: "da" }, "Alles gezählt!")),
      ...leer.slice(0, anzahl).map(a => zeile(a))));
}
addEventListener("scroll", () => {
  if (sitzung && !aktuell && !$("ean").value && anzahl < artikel.length && innerHeight + scrollY > document.body.scrollHeight - 700) { anzahl += 60; startListe(); }
}, { passive: true });

/* ---------- Menge eingeben ---------- */
function artikelOeffnen(a, kg) { listenPos = scrollY; aktuell = { a, key: a.pid }; formular(kg); }
function unbekanntOeffnen(code) { listenPos = scrollY; aktuell = { code, key: "?" + code }; formular(); }

function formular(kg) {
  const { a, code, key } = aktuell, einheit = a && a.kg ? "kg" : a ? "Stk." : "";
  const menge = el("input", { id: "menge", inputmode: "decimal", autocomplete: "off", enterkeyhint: "done", "aria-label": "Menge" });
  if (kg) menge.value = String(kg).replace(".", ",");
  const notiz = code && el("input", { id: "notiz", autocomplete: "off", maxlength: "200" });
  const fehler = el("p", { class: "fehler", role: "alert" }), schon = jeArtikel.has(key);
  const f = el("form", {},
    code && el("div", {}, el("p", { class: "hinweis" }, "Dieser Barcode ist nicht in der Liste. Schreib dazu, was es ist. Die Zentrale ordnet ihn später zu."),
      el("label", { for: "notiz" }, "Was ist es?"), notiz),
    el("label", { for: "menge" }, schon ? "Noch mehr gefunden? Nur die weitere Menge eingeben" : "Wie viel ist da? (nichts da = 0)"),
    el("div", { class: "menge" }, menge, el("span", {}, einheit)), fehler,
    el("div", {},
      el("button", { class: "haupt gross" }, "Speichern"),
      el("button", { type: "button", class: "leise", style: "width:100%;margin-top:10px", onclick: schliessen }, "Zurück")));
  let beschaeftigt = false;
  async function sichern(n) {
    if (beschaeftigt) return; beschaeftigt = true;
    try {
      await speichern(buchung(a ? { product_id: a.pid, menge: n } : { barcode: code, notiz: notiz.value.trim(), menge: n }));
      melden("✓ " + (a ? a.name : code) + ": " + zahl(summe(key)) + " " + einheit);
      schliessen();
    } catch (e) { console.error(e); fehler.textContent = "Konnte nicht am Gerät gespeichert werden. Bitte Speicherplatz prüfen und nochmals versuchen."; beschaeftigt = false; }
  }
  f.addEventListener("submit", async ev => {
    ev.preventDefault(); fehler.textContent = "";
    const t = menge.value.trim();
    // Scanner hat in das Mengenfeld geschrieben
    if (/^\d{8,}$/.test(t)) { menge.value = ""; fehler.textContent = "Das war ein Barcode, keine Menge. Bitte zuerst die Menge eingeben."; return; }
    if (!/^\d+([.,]\d{1,3})?$/.test(t)) { fehler.textContent = "Bitte eine Zahl eingeben, zum Beispiel 12 oder 1,250."; menge.focus(); return; }
    const n = Number(t.replace(",", "."));
    if (n > 99999) { fehler.textContent = "Die Menge ist zu groß."; return; }
    if (code && !notiz.value.trim()) { fehler.textContent = "Bitte dazuschreiben, was es ist."; notiz.focus(); return; }
    if (n > 999 || (a && !a.kg && n % 1) || (a && a.kg && n > 200)) {
      if (!await fragen("Stimmt die Menge?", (a ? a.name : code) + ": " + zahl(n) + " " + einheit, "Ja, speichern", "Ändern")) { menge.focus(); return; }
    }
    sichern(n);
  });
  $("s-artikel").replaceChildren(el("div", { class: "artikel" },
    el("header", {}, el("h2", {}, a ? a.name : "Unbekannter Artikel"), el("div", {}, a ? a.codes[0] || a.nr || "ohne Barcode" : code)), f, el("div", { class: "bisher", id: "bisher", hidden: true })));
  vorherLang = 0; bisherZeichnen(); sichtbar(); window.scrollTo(0, 0); (notiz || menge).focus();
}
function bisherZeichnen() {
  const l = jeArtikel.get(aktuell.key) || [], z = $("bisher"); if (!z) return;
  z.hidden = !l.length;
  z.replaceChildren(el("h2", {}, "Bisher gezählt: " + zahl(summe(aktuell.key))), ...l.map(b =>
    el("div", { class: "eintrag" }, el("span", {}, el("b", {}, zahl(b.menge)), " · " + b.wer + " · " + uhrzeit(b.zeit)),
      el("button", { type: "button", class: "rot", onclick: async () => {
        if (!await fragen("Eintrag löschen?", zahl(b.menge) + " von " + b.wer, "Löschen")) return;
        try { await speichern(Object.assign({}, b, { storniert: true, runde })); if (aktuell) formular(); } catch (e) { console.error(e); melden("Löschen hat nicht geklappt", true); }
      } }, "Löschen"))));
}
function schliessen() {
  aktuell = null; $("ean").value = ""; zeichnen(); sichtbar();
  if (scanner) $("ean").focus({ preventScroll: true }); // am Handy würde sonst die Tastatur aufgehen
  scrollTo(0, listenPos);
}
let listenPos = 0, meldeUhr;
function melden(t, schlecht) {
  document.querySelectorAll(".meldung").forEach(x => x.remove());
  const m = el("div", { class: "meldung" + (schlecht ? " schlecht" : ""), role: "status" }, t);
  document.body.append(m); clearTimeout(meldeUhr); meldeUhr = setTimeout(() => m.remove(), 2500);
}

/* ---------- Anzeige ---------- */
function status() {
  const s = $("status"), n = warten.size;
  s.className = "status" + (n || netzFehler ? " warte" : "");
  s.textContent = n ? (netzFehler || (offen ? "Wird gesendet" : "Abgeschlossen")) + " · " + n + " am Gerät gesichert" : netzFehler ? netzFehler + " · weiterzählen geht" : "Alles gespeichert";
  $("gesperrt").hidden = offen;
}
function sichtbar() { $("s-artikel").hidden = !aktuell; $("s-suche").hidden = !!aktuell; }
// Aktualisiert die Anzeige, ohne Eingabefelder anzufassen
function zeichnen() {
  status();
  if (aktuell) bisherZeichnen(); else if (!$("ean").value) startListe();
}

/* ---------- Suchfeld. Scanner werden von selbst erkannt ---------- */
let tippUhr, tippStart = 0, vorherLang = 0;
$("ean").addEventListener("keydown", e => { if (e.key === "Enter" || e.key === "Tab" && $("ean").value) { e.preventDefault(); clearTimeout(tippUhr); eanFertig(); } });
$("ean").addEventListener("input", () => {
  clearTimeout(tippUhr);
  const q = $("ean").value.trim(), jetzt = performance.now();
  if (vorherLang === 0 || q.length <= 1) tippStart = jetzt;
  const schnell = /^\d{8,14}$/.test(q) && jetzt - tippStart < 400; // so schnell tippt kein Mensch
  vorherLang = q.length;
  if (!q) { anzahl = 40; return startListe(); }
  tippUhr = setTimeout(() => {
    if (aktuell || !sitzung) return;
    if (schnell) { scannerMerken(); return eanFertig(); }
    if (q.length < 3) return;
    const g = perCode(q), t = g.liste.length ? g.liste : perText(q);
    if (t.length) trefferListe(t.slice(0, 40), t.length + " Treffer. Antippen:", g.kg);
    else $("treffer").replaceChildren(el("p", { class: "grau", style: "margin-top:10px" }, "Kein Treffer."),
      /^\d{8,14}$/.test(q) ? el("button", { type: "button", class: "haupt gross", onclick: () => unbekanntOeffnen(q) }, "Trotzdem erfassen") : "");
  }, schnell ? 250 : 180);
});
// Nach dem ersten Scan geht im Suchfeld die Bildschirmtastatur nicht mehr auf. Antippen holt sie zurück.
function scannerMerken() { if (!scanner) { scanner = true; kvSetzen("scanner", true).catch(console.error); } $("ean").inputMode = "none"; }
$("ean").addEventListener("pointerdown", () => { $("ean").inputMode = "text"; });

/* ---------- Kamera ---------- */
let zxing;
const skript = src => new Promise((ok, no) => document.head.append(Object.assign(document.createElement("script"), { src, onload: ok, onerror: no })));
$("kamera-an").addEventListener("click", async () => {
  if (!navigator.mediaDevices) return melden("Kamera geht nur über https. Bitte EAN eintippen.", true);
  let strom, fertig = false, leser;
  const video = el("video", { playsinline: true, muted: true }); video.muted = true;
  const ende = () => { fertig = true; if (strom) strom.getTracks().forEach(t => t.stop()); d.remove(); };
  const d = el("div", { id: "kamera" }, video, el("p", {}, "Barcode quer ins Bild halten"), el("button", { onclick: ende }, "Schließen"));
  document.body.append(d);
  const gefunden = c => { if (fertig) return; ende(); if (navigator.vibrate) navigator.vibrate(80); $("ean").value = c; eanFertig(); };
  try {
    strom = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } } });
    if (fertig) return strom.getTracks().forEach(t => t.stop());
    video.srcObject = strom; await video.play();
    let nativ = null;
    try { if (window.BarcodeDetector && (await BarcodeDetector.getSupportedFormats()).includes("ean_13")) nativ = new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e"] }); } catch (e) { /* ZXing übernimmt */ }
    if (!nativ) {
      if (!window.ZXing) await (zxing = zxing || skript("zxing.min.js"));
      const Z = window.ZXing, h = new Map([[Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A]], [Z.DecodeHintType.TRY_HARDER, true]]);
      leser = new Z.MultiFormatReader(); leser.setHints(h);
    }
    const leinwand = document.createElement("canvas"); let vorher = "";
    while (!fertig) {
      let c = "";
      if (video.videoWidth) try {
        if (nativ) { const r = await nativ.detect(video); c = r[0] ? r[0].rawValue : ""; }
        else {
          leinwand.width = video.videoWidth; leinwand.height = video.videoHeight;
          leinwand.getContext("2d", { willReadFrequently: true }).drawImage(video, 0, 0);
          c = leser.decodeWithState(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(leinwand)))).getText();
        }
      } catch (e) { /* in diesem Bild kein Code */ }
      if (c && c === vorher) return gefunden(c); // zweimal gleich gelesen = sicher
      if (c) vorher = c;
      await new Promise(r => setTimeout(r, 90));
    }
  } catch (e) { console.error(e); ende(); melden("Kamera nicht verfügbar. Bitte in den Browser-Einstellungen erlauben oder EAN eintippen.", true); }
});

/* ---------- Anmelden ---------- */
async function zeigeLogin(hinweis) {
  aktuell = null; $("app").hidden = true; $("login").hidden = false;
  $("login-hinweis").hidden = !hinweis; $("login-hinweis").textContent = hinweis || "";
  if (!CFG.url || !CFG.schluessel) { $("login-form").hidden = true; $("login-hinweis").hidden = false; $("login-hinweis").textContent = "Noch nicht eingerichtet: Bitte url und schluessel in config.js eintragen (siehe ANLEITUNG.md)."; return; }
  try {
    const l = await rpc("inv_filialliste");
    $("filiale").replaceChildren(el("option", { value: "" }, l.length ? "Bitte wählen" : "Noch keine Filiale angelegt"), ...l.map(f => el("option", { value: f.id }, f.name)));
    const alt = await kvLesen("filiale"); if (alt && l.some(f => f.id === alt)) $("filiale").value = alt;
  } catch (e) { console.error(e); $("login-fehler").textContent = "Keine Verbindung zur Datenbank. Bitte Internet prüfen und die Seite neu laden."; }
}
$("login-form").addEventListener("submit", ev => { ev.preventDefault(); link = null; anmelden($("filiale").value, $("pin").value.trim()); });
async function anmelden(fil, pin) {
  $("login-fehler").textContent = ""; if (!fil) return;
  const b = $("login-form").querySelector("button"); b.disabled = true;
  try {
    const alt = await kvLesen("filiale");
    let wer = await kvLesen("geraet");
    if (!wer) { wer = "Gerät " + (100 + crypto.getRandomValues(new Uint16Array(1))[0] % 900); await kvSetzen("geraet", wer); }
    if (warten.size && alt && alt !== fil) { $("login-fehler").textContent = "Auf diesem Gerät warten noch " + warten.size + " Zählungen für Filiale " + alt + ". Bitte zuerst den Link dieser Filiale öffnen, damit sie gesendet werden."; return; }
    const r = await rpc("inv_login", { p_filiale: fil, p_pin: pin, p_wer: wer });
    if (r.fehler) { const t = link && r.fehler === "pin"; $("login-fehler").textContent = t ? "Dieser Link gilt nicht mehr. Bitte den neuen Link öffnen." : LOGINFEHLER[r.fehler] || r.fehler; return; }
    if (alt !== fil) { artikel = []; version = 0; seit = 0; runde = 1; vomServer.clear(); await kvSetzen("artikel", null); await kvSetzen("stand", null); }
    sitzung = { token: r.token, filiale: r.filiale, name: r.name, wer };
    await kvSetzen("filiale", fil); await kvSetzen("sitzung", sitzung); $("pin").value = "";
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    await artikelLaden(); starten();
  } catch (e) { console.error(e); $("login-fehler").textContent = "Keine Verbindung. Bitte Internet prüfen und die Seite neu laden."; }
  finally { b.disabled = false; }
}
function starten() {
  $("login").hidden = true; $("app").hidden = false;
  $("k-filiale").textContent = sitzung.name;
  aktuell = null; $("ean").value = ""; anzahl = 40; neuRechnen(); sichtbar(); zeichnen();
  if (scanner) { $("ean").inputMode = "none"; $("ean").focus(); }
  abgleich();
}

// Link der Zentrale: ...#1140~123456 öffnet die Filiale ohne Anmeldung
function linkLesen() {
  const m = /^#(.+)~(\d{6})$/.exec(location.hash); if (!m) return;
  try { link = { filiale: decodeURIComponent(m[1]), pin: m[2] }; } catch (e) { /* kaputter Link: normale Anmeldung */ }
}

(async () => {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(console.error);
  try {
    idb = await idbOeffnen();
    (await tx("warteschlange", "readonly", s => s.getAll())).forEach(b => warten.set(b.id, b));
    const a = await kvLesen("artikel"), s = await kvLesen("stand");
    if (a) { artikelSetzen(a.liste); version = a.version; }
    if (s) { runde = s.runde; seit = s.seit; s.buchungen.forEach(b => vomServer.set(b.id, b)); }
    scanner = !!await kvLesen("scanner");
    sitzung = await kvLesen("sitzung") || null;
  } catch (e) {
    console.error(e); $("login").hidden = false; $("login-form").hidden = true; $("login-hinweis").hidden = false;
    $("login-hinweis").textContent = "Dieser Browser kann nichts am Gerät speichern. Bitte kein privates Fenster verwenden."; return;
  }
  linkLesen();
  if (sitzung && !(link && link.filiale !== sitzung.filiale && !warten.size)) starten(); else {
    sitzung = null;
    if (link) await anmelden(link.filiale, link.pin);
    if (!sitzung) { const t = $("login-fehler").textContent; await zeigeLogin(); if (t) $("login-fehler").textContent = t; }
  }
  addEventListener("hashchange", () => location.reload());
  setInterval(() => { if (!document.hidden) abgleich(); }, 6000);
  addEventListener("online", abgleich); document.addEventListener("visibilitychange", () => { if (!document.hidden) abgleich(); });
})();
