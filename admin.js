"use strict";
const KOPF = ["Product ID", "Inventory Quantity", "Product Barcode", "Location"];
let token = null;
const neuePin = () => String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
try { token = sessionStorage.getItem("inv-admin"); } catch (e) { /* nur bequemer */ }

async function admin(name, args) {
  const r = await rpc("inv_admin_" + name, Object.assign({ p_token: token }, args));
  if (r.fehler) { if (r.fehler === "sitzung") abmelden("Bitte neu anmelden."); throw new Error(r.fehler); }
  return r;
}
function abmelden(text) {
  token = null; try { sessionStorage.removeItem("inv-admin"); } catch (e) { /* egal */ }
  $("innen").hidden = $("ab").hidden = true; $("login").hidden = false; $("login-fehler").textContent = text || "";
}
$("ab").addEventListener("click", () => abmelden());
$("login").addEventListener("submit", async ev => {
  ev.preventDefault();
  try {
    const r = await rpc("inv_admin_login", { p_passwort: $("pw").value });
    if (r.fehler) { $("login-fehler").textContent = LOGINFEHLER[r.fehler]; return; }
    token = r.token; $("pw").value = ""; try { sessionStorage.setItem("inv-admin", token); } catch (e) { /* egal */ }
    zeigen();
  } catch (e) { $("login-fehler").textContent = "Keine Verbindung: " + e.message; }
});
async function zeigen() { $("login").hidden = true; $("innen").hidden = $("ab").hidden = false; await laden(); }

/* ---------- Import ---------- */
function lesen(puffer) {
  const wb = XLSX.read(puffer, { type: "array" }), z = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null, blankrows: false });
  if (!z.length || KOPF.some((k, i) => z[0][i] !== k)) throw new Error("Die Spalten passen nicht. Erwartet: " + KOPF.join(", "));
  const lager = new Map();
  z.slice(1).forEach((r, i) => {
    if (r[0] == null || r[3] == null) throw new Error("Zeile " + (i + 2) + ": Product ID oder Location fehlt.");
    const loc = String(r[3]);
    if (!lager.has(loc)) lager.set(loc, []);
    lager.get(loc).push([String(r[0]), Number(r[1]) || 0, r[2] === false || r[2] == null ? null : String(r[2]), loc]);
  });
  lager.forEach((l, loc) => { if (new Set(l.map(x => x[0])).size !== l.length) throw new Error("Lager " + loc + " enthält eine Product ID doppelt."); });
  return lager;
}
$("datei").addEventListener("change", async () => {
  const aus = $("import"); aus.className = ""; const fertig = [];
  try {
    for (const d of $("datei").files) {
      aus.textContent = d.name + " wird gelesen …";
      for (const [loc, l] of lesen(await d.arrayBuffer())) {
        aus.textContent = "Lager " + loc + " wird hochgeladen …";
        const id = loc.endsWith("/Bestand") ? loc.slice(0, -8) : loc;
        await admin("import", { p_filiale: id, p_name: "Filiale " + id, p_pin: neuePin(), p_artikel: l });
        fertig.push(id + " (" + l.length.toLocaleString("de-AT") + " Artikel)");
      }
    }
    aus.className = "gut"; aus.textContent = "Geladen: " + fertig.join(", ");
  } catch (e) { console.error(e); aus.className = "fehler"; aus.textContent = "Import abgebrochen: " + e.message + (fertig.length ? " Schon geladen: " + fertig.join(", ") : ""); }
  $("datei").value = ""; if (token) laden();
});

/* ---------- Übersicht ---------- */
async function laden() {
  let u; try { u = await admin("uebersicht"); } catch (e) { if (token) melde("Übersicht nicht erreichbar: " + e.message); return; }
  melde("");
  const auf = new Set([...document.querySelectorAll(".filiale")].filter(x => x.querySelector("details").open).map(x => x.dataset.id));
  $("filialen").replaceChildren(...u.filialen.map(f => {
    const p = f.artikel ? f.gezaehlt / f.artikel * 100 : 0;
    const tun = fn => async () => { try { await fn(); } catch (e) { console.error(e); melde("Hat nicht geklappt: " + e.message); } if (token) laden(); };
    const setzen = x => admin("filiale", Object.assign({ p_filiale: f.id, p_name: null, p_pin: null, p_offen: null }, x));
    return el("section", { class: "filiale", "data-id": f.id }, el("h2", {}, f.name),
      el("div", { class: "balken" }, el("i", { style: "width:" + p + "%" })),
      el("p", {}, zahl(f.gezaehlt) + " von " + zahl(f.artikel) + " gezählt" + (f.offen ? "" : " · gesperrt")),
      ...f.geraete.filter(g => g.wartend).map(g => el("p", { class: "fehler", style: "margin:0" }, "Bei " + g.wer + " sind " + g.wartend + " Zählungen noch nicht gesendet. Gerät mit Internet verbinden.")),
      el("div", { class: "reihe" },
        el("button", { onclick: e => linkKopieren(f, e.currentTarget) }, "Link kopieren"),
        el("button", { class: "haupt", onclick: tun(() => exportieren(f, false)) }, "Datei für etron holen")),
      el("details", { open: auf.has(f.id) }, el("summary", {}, "Mehr"), el("p", {}, "Ohne Link: Seite öffnen, Filiale wählen, PIN ", el("b", { class: "pinzahl" }, f.pin)),
        ...f.geraete.map(g => el("p", { class: "grau", style: "margin:0" }, g.wer + " · zuletzt online " + uhrzeit(g.zuletzt))),
        el("div", { class: "reihe" },
          el("button", { onclick: tun(() => protokoll(f)) }, "Zählprotokoll"),
          el("button", { onclick: tun(() => papierliste(f)) }, "Papierliste drucken (PDF)"),
          el("button", { onclick: tun(() => exportieren(f, true)) }, "etron-Datei mit allen Artikeln"),
          el("button", { onclick: () => umbenennen(f) }, "Umbenennen"),
          el("button", { onclick: tun(() => setzen({ p_offen: !f.offen })) }, f.offen ? "Sperren" : "Entsperren"),
          el("button", { onclick: tun(async () => {
            if (await fragen("Neuer Link?", "Der alte gilt nicht mehr, alle Geräte müssen den neuen öffnen. Zählungen bleiben erhalten.", "Neuer Link")) await setzen({ p_pin: neuePin() });
          }) }, "Neuer Link"),
          el("button", { class: "rot", onclick: tun(async () => {
            if (await fragen("Zählung löschen?", "Alle Zählungen von " + f.name + " werden endgültig gelöscht. Die Artikelliste bleibt.", "Endgültig löschen")) await admin("loeschen", { p_filiale: f.id, p_ganz: false });
          }) }, "Zählung löschen"),
          el("button", { class: "rot", onclick: tun(async () => {
            if (await fragen("Filiale entfernen?", f.name + " wird mit Artikelliste und allen Zählungen endgültig gelöscht.", "Endgültig löschen")) await admin("loeschen", { p_filiale: f.id, p_ganz: true });
          }) }, "Filiale entfernen"))));
  }));
}
async function linkKopieren(f, knopf) {
  const url = new URL("./", location.href).href.split("#")[0] + "#" + encodeURIComponent(f.id) + "~" + f.pin;
  try { await navigator.clipboard.writeText(url); knopf.textContent = "Kopiert ✓"; }
  catch (e) { await fragen("Link für " + f.name, url, "Schließen", null); }
}
function umbenennen(f) {
  const h = document.querySelector('[data-id="' + CSS.escape(f.id) + '"] h2'), i = el("input", { "aria-label": "Name der Filiale", maxlength: "60" }); i.value = f.name;
  let fertig = false;
  const ok = async () => { if (fertig) return; fertig = true; const n = i.value.trim(); try { if (n && n !== f.name) await admin("filiale", { p_filiale: f.id, p_name: n, p_pin: null, p_offen: null }); } catch (e) { melde(e.message); } laden(); };
  i.addEventListener("keydown", e => { if (e.key === "Enter") ok(); }); i.addEventListener("blur", ok); h.replaceChildren(i); i.focus();
}
function melde(t) { $("hinweis").hidden = !t; $("hinweis").textContent = t; }

/* ---------- Export ---------- */
function speichernXlsx(blaetter, name) {
  const wb = XLSX.utils.book_new();
  blaetter.forEach(([n, z, breiten]) => { const ws = XLSX.utils.aoa_to_sheet(z); if (breiten) ws["!cols"] = breiten.map(wch => ({ wch })); XLSX.utils.book_append_sheet(wb, ws, n); });
  XLSX.writeFile(wb, name, { bookSST: true });
}
const tag = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const dateiname = f => f.id.replace(/[^\w-]+/g, "_");
async function holen(f) {
  const d = await admin("daten", { p_filiale: f.id }), s = new Map();
  d.buchungen.forEach(b => { if (!b.storniert && b.product_id) s.set(b.product_id, runden((s.get(b.product_id) || 0) + Number(b.menge))); });
  return { artikel: d.artikel, buchungen: d.buchungen, summen: s };
}
async function exportieren(f, alle) {
  const wartet = f.geraete.filter(g => g.wartend);
  if (wartet.length && !await fragen("Es fehlen noch Zählungen", wartet.map(g => g.wer + ": " + g.wartend).join(", ") + " noch nicht gesendet. Das Gerät zuerst mit Internet verbinden.", "Trotzdem exportieren")) return;
  const d = await holen(f), fehlt = d.artikel.filter(a => !d.summen.has(a[0])).length;
  if (!alle && f.unbekannt && !await fragen("Unbekannte Barcodes", f.unbekannt + " Einträge haben einen Barcode, den etron nicht kennt. Sie fehlen in der Datei. Du findest sie unter „Mehr“ im Zählprotokoll.", "Datei holen")) return;
  if (alle && fehlt && !await fragen("Nicht gezählte Artikel", fehlt.toLocaleString("de-AT") + " Artikel wurden nicht gezählt. Sie behalten die Menge aus deinem Export (meist 0). etron kann ihren Bestand dadurch auf 0 setzen.", "Mit allen exportieren")) return;
  if (!alle && !d.summen.size) throw new Error("Es wurde noch nichts gezählt.");
  const z = d.artikel.filter(a => alle || d.summen.has(a[0])).map(a => [a[0], d.summen.has(a[0]) ? d.summen.get(a[0]) : Number(a[1]), a[2] === null ? false : a[2], a[3]]);
  speichernXlsx([["Sheet1", [KOPF, ...z]]], "etron_import_" + dateiname(f) + "_" + tag() + (alle ? "_alle" : "") + ".xlsx");
}
async function protokoll(f) {
  const d = await holen(f), bekannt = new Set(d.artikel.map(a => a[0])), b = d.buchungen;
  const zeit = t => new Date(t).toLocaleString("de-AT");
  const fremd = b.filter(x => !x.storniert && (!x.product_id || !bekannt.has(x.product_id)));
  speichernXlsx([
    ["Einzelzählungen", [["Zeit", "Gerät", "Artikel", "Barcode", "Notiz", "Menge", "Gelöscht"], ...b.map(x => [zeit(x.zeit), x.wer, x.product_id || "UNBEKANNT", x.barcode || "", x.notiz || "", Number(x.menge), x.storniert ? "ja" : ""])], [20, 16, 55, 16, 30, 10, 9]],
    ["Summen", [["Artikel", "Gezählt", "Menge im Export"], ...d.artikel.filter(a => d.summen.has(a[0])).map(a => [a[0], d.summen.get(a[0]), Number(a[1])])], [60, 12, 16]],
    ["Nicht gezählt", [["Artikel", "Barcode"], ...d.artikel.filter(a => !d.summen.has(a[0])).map(a => [a[0], a[2] || ""])], [60, 30]],
    ["Unbekannt", [["Barcode", "Notiz oder Artikel", "Menge", "Gerät", "Zeit"], ...fremd.map(x => [x.barcode || "", x.notiz || x.product_id || "", Number(x.menge), x.wer, zeit(x.zeit)])], [18, 45, 10, 16, 20]]
  ], "zaehlprotokoll_" + dateiname(f) + "_" + tag() + ".xlsx");
}

/* ---------- PDF ---------- */
const nachladen = src => new Promise((ok, no) => document.head.append(Object.assign(document.createElement("script"), { src, onload: ok, onerror: () => no(new Error(src + " fehlt")) })));
// teile: [{ titel, kopf, zeilen: [[Artikel, Barcode, Menge]] }], jeder Teil beginnt auf einer neuen Seite
async function pdfBauen(teile) {
  if (!window.jspdf) await nachladen("jspdf.min.js");
  if (!window.SCHRIFT) await nachladen("schrift.js");
  const p = new jspdf.jsPDF({ compress: true }), H = 6, OBEN = 30, PRO = 41, stand = new Date().toLocaleString("de-AT", { dateStyle: "short", timeStyle: "short" });
  p.addFileToVFS("s.ttf", SCHRIFT); p.addFont("s.ttf", "S", "normal"); p.setFont("S"); p.setDrawColor(170);
  const kurz = (t, b) => { if (p.getTextWidth(t) <= b) return t; while (t && p.getTextWidth(t + "…") > b) t = t.slice(0, -1); return t + "…"; };
  let erste = true;
  for (const t of teile) for (let s = 0, n = Math.max(1, Math.ceil(t.zeilen.length / PRO)); s < n; s++) {
    if (!erste) p.addPage(); erste = false;
    p.setFontSize(15); p.text(t.titel, 12, 14); p.setFontSize(9);
    p.text(t.zeilen.length.toLocaleString("de-AT") + " Artikel · Stand " + stand, 12, 20); p.text("Seite " + (s + 1) + " von " + n, 198, 20, { align: "right" });
    p.text(t.kopf[0], 12, OBEN - 2); p.text(t.kopf[1], 134, OBEN - 2); p.text(t.kopf[2], 198, OBEN - 2, { align: "right" });
    t.zeilen.slice(s * PRO, (s + 1) * PRO).forEach((z, i) => {
      const y = OBEN + i * H; p.line(12, y, 198, y);
      p.text(kurz(z[0], 118), 12, y + 4.2); p.text(kurz(z[1], 34), 134, y + 4.2);
      if (z[2] === null) p.rect(172, y + 0.6, 26, H - 1.2); else p.text(z[2], 198, y + 4.2, { align: "right" });
    });
    await new Promise(r => setTimeout(r)); // Seite bleibt bedienbar
  }
  return p;
}
const reinName = id => id.replace(/^\[[^\]]*\]\s*/, "").replace(/\s+/g, " ").trim();
const codeKurz = c => { const l = (c || "").split(/[,;\s]+/).filter(Boolean); return l.length > 1 ? l[0] + " +" + (l.length - 1) : l[0] || "ohne"; };
const abc = (a, b) => a[0].localeCompare(b[0], "de");
async function papierliste(f) {
  const d = await holen(f), z = d.artikel.filter(a => !d.summen.has(a[0])).map(a => [reinName(a[0]), codeKurz(a[2]), null]).sort(abc);
  if (!z.length) throw new Error("Es ist schon alles gezählt.");
  (await pdfBauen([{ titel: f.name + ": noch nicht gezählt", kopf: ["Artikel", "EAN", "Menge"], zeilen: z }])).save("papierliste_" + dateiname(f) + "_" + tag() + ".pdf");
}

/* ---------- Automatisch sichern ---------- */
const TAKT = 30 * 60000;
const merken = (k, v) => { try { if (v === undefined) return localStorage.getItem("inv-" + k); localStorage.setItem("inv-" + k, v); } catch (e) { return null; } };
let sichert = false, versuchAb = 0, autoText = "";
let letzteZeit = Number(merken("sicher-zeit")) || 0;
async function sichern(vonHand) {
  if (sichert || !token) return; sichert = true; $("jetzt").disabled = true; $("auto-text").textContent = "Wird gesichert …";
  try {
    const u = await admin("uebersicht"), teile = [], blaetter = [], spur = [];
    for (const f of u.filialen) {
      const d = await holen(f), echte = d.buchungen.filter(b => !b.storniert);
      spur.push(f.id, d.buchungen.reduce((m, b) => Math.max(m, b.seq), 0), d.buchungen.length);
      if (!echte.length) continue;
      const da = d.artikel.filter(a => d.summen.has(a[0])), bekannt = new Set(d.artikel.map(a => a[0])), fremd = echte.filter(b => !b.product_id || !bekannt.has(b.product_id));
      teile.push({ titel: f.name + ": gezählt", kopf: ["Artikel", "EAN", "Menge"], zeilen: [
        ...da.map(a => [reinName(a[0]), codeKurz(a[2]), zahl(d.summen.get(a[0]))]).sort(abc),
        ...fremd.map(b => ["UNBEKANNT: " + (b.notiz || b.product_id || ""), b.barcode || "", zahl(b.menge)])] });
      blaetter.push([f.id.replace(/[\\/?*[\]:]/g, "_").slice(0, 31), [[...KOPF, "Notiz"], ...da.map(a => [a[0], d.summen.get(a[0]), a[2] === null ? false : a[2], a[3], ""]),
        ...fremd.map(b => [b.product_id || "UNBEKANNT", Number(b.menge), b.barcode || "", "", b.notiz || ""])], [60, 18, 18, 16, 30]]);
    }
    const neu = spur.join("|"), um = new Date().toLocaleTimeString("de-AT", { hour: "2-digit", minute: "2-digit" });
    if (!teile.length) autoText = um + ": noch nichts gezählt, daher nichts zu sichern.";
    else if (!vonHand && neu === merken("sicher-spur")) autoText = um + ": nichts Neues seit der letzten Sicherung.";
    else {
      const name = "inventur_sicherung_" + tag() + "_" + um.replace(":", "-");
      (await pdfBauen(teile)).save(name + ".pdf");
      await new Promise(r => setTimeout(r, 800));
      speichernXlsx(blaetter, name + ".xlsx");
      merken("sicher-spur", neu); autoText = "Zuletzt um " + um + " in den Download-Ordner gespeichert (PDF und Excel).";
    }
    letzteZeit = Date.now(); merken("sicher-zeit", String(letzteZeit)); $("auto-text").className = "grau";
  } catch (e) {
    console.error(e); versuchAb = Date.now() + 60000; $("auto-text").className = "fehler";
    autoText = "Sicherung hat nicht geklappt: " + e.message + ($("auto").checked ? " Neuer Versuch in 1 Minute." : "");
  }
  sichert = false; $("jetzt").disabled = false; autoZeigen();
}
function autoZeigen() {
  $("auto-text").textContent = (autoText || "Diese Seite am PC offen lassen und den Ruhezustand ausschalten.") +
    ($("auto").checked && letzteZeit && !$("auto-text").classList.contains("fehler") ? " Nächste um " + new Date(Math.max(letzteZeit + TAKT, Date.now())).toLocaleTimeString("de-AT", { hour: "2-digit", minute: "2-digit" }) + "." : "");
}
$("auto").checked = merken("auto") !== "0";
$("auto").addEventListener("change", () => { merken("auto", $("auto").checked ? "1" : "0"); autoZeigen(); });
$("jetzt").addEventListener("click", () => sichern(true));
setInterval(() => { if (token && $("auto").checked && Date.now() >= Math.max(letzteZeit + TAKT, versuchAb)) sichern(false); }, 5000); // läuft auch im Hintergrund
autoZeigen();

if (!CFG.url || !CFG.schluessel) melde("Noch nicht eingerichtet: Bitte url und schluessel in config.js eintragen (siehe ANLEITUNG.md).");
else if (token) zeigen(); else $("login").hidden = false;
setInterval(() => { if (token && !document.hidden && !document.querySelector(".dialog, .filiale h2 input")) laden(); }, 15000);
