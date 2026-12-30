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

if (!CFG.url || !CFG.schluessel) melde("Noch nicht eingerichtet: Bitte url und schluessel in config.js eintragen (siehe ANLEITUNG.md).");
else if (token) zeigen(); else $("login").hidden = false;
setInterval(() => { if (token && !document.hidden && !document.querySelector(".dialog, .filiale h2 input")) laden(); }, 15000);
