# Inventur-App

## Einmal einrichten (du)
**Datenbank, supabase.com**
1. Neues Projekt anlegen (Region Europa).
2. **SQL Editor** öffnen, den ganzen Inhalt von `setup.sql` einfügen, **Run**. Unten erscheint dein Passwort für `admin.html`: aufschreiben.
3. Projekt-URL und **publishable**-Schlüssel (oder **anon**) kopieren und in `config.js` eintragen. Niemals **secret** oder **service_role** nehmen.

**Webseite, github.com**
1. Neues Repository, **Public**.
2. **Add file > Upload files**: alle Dateien aus diesem Ordner hochladen.
3. **Settings > Pages**: Branch `main`, Ordner `/ (root)`, **Save**. Nach ein paar Minuten ist die Seite online.

Nicht auf GitHub laden: etron-Dateien und dein Passwort.

## Inventur (du)
Seite `https://DEINNAME.github.io/REPOSITORY/admin.html` öffnen.
1. Datei aus etron **hochladen** (jede Filiale einmal).
2. **Link kopieren** und an die Filiale schicken.
3. Am Ende **Datei für etron holen** und in etron importieren.

**Automatisch sichern:** Solange `admin.html` am PC offen ist, landen alle 30 Minuten ein PDF und eine Excel-Datei im Download-Ordner (nur wenn etwas Neues gezählt wurde). Fragt der Browser beim ersten Mal, ob mehrere Dateien heruntergeladen werden dürfen: **Zulassen**. Ruhezustand am PC ausschalten.

**Papier:** Unter **Mehr > Papierliste drucken (PDF)** bekommst du alles, was noch nicht gezählt ist, mit leerem Feld für die Menge.

## Zählen (Mitarbeiter)
1. Link öffnen.
2. Barcode scannen oder eintippen.
3. Menge eingeben, **Speichern**.

Nichts da? 0 eingeben. Artikel an zwei Stellen? Zweimal erfassen, die App zählt zusammen. Vertippt? Oben auf **Fertig** drücken, Artikel antippen, **Ändern**.
Fertig ist man, wenn oben **Alles gespeichert** steht.

## Vorher unbedingt testen
1. **Einen** Artikel zählen, die Datei holen und in etron importieren. Steht dort genau die gezählte Menge? Wenn etron sie zum alten Bestand dazuzählt: nicht weiter importieren, etron-Support fragen. Danach unter **Mehr** die Zählung löschen.
2. Waagen-Etikett: Stehen bei 1,234 kg in den Stellen 8 bis 12 des Barcodes `01234`? Dann in `config.js` `etikettEnthaeltGramm: true` setzen. Sonst tippt man das Gewicht ein.

## Gut zu wissen
- Wer den Link hat, kann in dieser Filiale zählen. Nur an die eigenen Leute schicken. Unter **Mehr** gibt es einen neuen Link, der alte gilt dann nicht mehr.
- Den Link einmal mit Internet öffnen, danach geht es auch ohne. Kein privates Fenster verwenden und Browserdaten nicht löschen.
- Unbekannte Barcodes fehlen in der etron-Datei. Sie stehen unter **Mehr > Zählprotokoll**.
- Kostenlose Supabase-Projekte pausieren nach etwa einer Woche ohne Nutzung. Vor der nächsten Inventur dort wieder starten.
