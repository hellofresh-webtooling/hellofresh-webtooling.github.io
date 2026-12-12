/**
 * Gebruikslogboek Route km-calculator
 * ------------------------------------
 * Ontvangt bij elke berekening één regel van de tool en zet die in het tabblad "Logboek".
 * Tabblad "Overzicht" toont het gebruik per persoon.
 * Regels ouder dan BEWAAR_DAGEN worden elke nacht automatisch verwijderd.
 *
 * Installatie: zie de uitleg die bij dit bestand hoort (stap 1 t/m 5).
 */

const SHEET_ID = '1FnLeeltN_R-62qg0-FIvbq2HI3iIHNUmWxIZTHOWv14'; // Route km-calculator – gebruikslogboek
const BEWAAR_DAGEN = 90;
const TAB_LOG = 'Logboek';
const TAB_OVERZICHT = 'Overzicht';
const KOPPEN = ['Datum/tijd', 'Gebruiker', 'Soort', 'Routes', 'Berekend', 'Stops', 'Routeplanner', 'Totaal km'];

/** Ontvangt de gegevens van de tool. */
function doPost(e) {
  try {
    const d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const tekst = (v, max) => String(v == null ? '' : v).replace(/[\r\n\t]/g, ' ').slice(0, max);
    const getal = (v) => (isFinite(+v) ? +v : '');
    // Voorkomt dat iemand formules in de Sheet zet via een naam als "=..."
    const veilig = (v) => (/^[=+\-@]/.test(v) ? "'" + v : v);

    const gebruiker = veilig(tekst(d.gebruiker, 40));
    if (!gebruiker) return antwoord('geen gebruiker');

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      tabLog().appendRow([
        new Date(),
        gebruiker,
        veilig(tekst(d.soort, 20)),
        getal(d.routes),
        getal(d.berekend),
        getal(d.stops),
        veilig(tekst(d.routeplanner, 10)),
        getal(d.km),
      ]);
    } finally {
      lock.releaseLock();
    }
    return antwoord('ok');
  } catch (err) {
    return antwoord('fout');
  }
}

/** Handig om te testen: open de Web-app-URL in je browser, je ziet dan "Logboek actief". */
function doGet() {
  return antwoord('Logboek actief');
}

function antwoord(t) {
  return ContentService.createTextOutput(t).setMimeType(ContentService.MimeType.TEXT);
}

function tabLog() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sh = ss.getSheetByName(TAB_LOG);
  if (!sh) {
    sh = ss.insertSheet(TAB_LOG, 0);
    sh.appendRow(KOPPEN);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, KOPPEN.length).setFontWeight('bold').setBackground('#046A38').setFontColor('#FFFFFF');
    sh.getRange('A:A').setNumberFormat('dd-mm-yyyy hh:mm');
    sh.setColumnWidth(1, 140);
  }
  return sh;
}

/**
 * EENMALIG UITVOEREN (stap 2 van de uitleg).
 * Maakt de tabbladen aan, zet het overzicht klaar en plant de nachtelijke opschoning.
 */
function installeren() {
  tabLog();
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let ov = ss.getSheetByName(TAB_OVERZICHT);
  if (!ov) ov = ss.insertSheet(TAB_OVERZICHT, 1);
  ov.clear();
  ov.getRange('A1').setValue('Gebruik per persoon (laatste ' + BEWAAR_DAGEN + ' dagen)').setFontWeight('bold').setFontSize(13);
  // Formules: eerst Engelse notatie (komma's); geeft de Sheet een parseerfout
  // (bijv. Nederlandse instelling), dan dezelfde formule met puntkomma's.
  zetFormule(ov.getRange('A3'),
    '=IFERROR(QUERY(Logboek!A:H,"select B, count(B), sum(D), sum(H), max(A) where B is not null group by B order by count(B) desc ' +
    "label B 'Gebruiker', count(B) 'Berekeningen', sum(D) 'Routes', sum(H) 'Km', max(A) 'Laatst gebruikt'" + '",1),"Nog geen gebruik")',
    '=IFERROR(QUERY(Logboek!A:H;"select B, count(B), sum(D), sum(H), max(A) where B is not null group by B order by count(B) desc ' +
    "label B 'Gebruiker', count(B) 'Berekeningen', sum(D) 'Routes', sum(H) 'Km', max(A) 'Laatst gebruikt'" + '";1);"Nog geen gebruik")'
  );
  ov.getRange('E:E').setNumberFormat('dd-mm-yyyy hh:mm');
  ov.getRange('A3:E3').setFontWeight('bold');
  ov.getRange('G1').setValue('Gebruik per week').setFontWeight('bold').setFontSize(13);
  const wq = "\"select Col1, count(Col2) where Col1 is not null group by Col1 order by Col1 desc label Col1 'Week', count(Col2) 'Berekeningen'\"";
  zetFormule(ov.getRange('G3'),
    '=IFERROR(QUERY({ARRAYFORMULA(IF(Logboek!A2:A="",,YEAR(Logboek!A2:A)&"-wk"&TEXT(ISOWEEKNUM(Logboek!A2:A),"00"))),Logboek!B2:B},' + wq + ',0),"Nog geen gebruik")',
    '=IFERROR(QUERY({ARRAYFORMULA(IF(Logboek!A2:A="";;YEAR(Logboek!A2:A)&"-wk"&TEXT(ISOWEEKNUM(Logboek!A2:A);"00")))\\Logboek!B2:B};' + wq + ';0);"Nog geen gebruik")'
  );
  ov.getRange('G3:H3').setFontWeight('bold');

  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'opschonen')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('opschonen').timeBased().everyDays(1).atHour(3).create();
}

function zetFormule(cel, engels, nederlands) {
  cel.setFormula(engels);
  SpreadsheetApp.flush();
  if (/^#(ERROR|FOUT)/i.test(String(cel.getDisplayValue()))) {
    cel.setFormula(nederlands);
    SpreadsheetApp.flush();
  }
}

/** Verwijdert regels ouder dan BEWAAR_DAGEN. Draait elke nacht automatisch. */
function opschonen() {
  const sh = tabLog();
  const n = sh.getLastRow() - 1;
  if (n < 1) return;
  const grens = Date.now() - BEWAAR_DAGEN * 864e5;
  const data = sh.getRange(2, 1, n, 1).getValues();
  let oud = 0;
  while (oud < data.length && data[oud][0] instanceof Date && data[oud][0].getTime() < grens) oud++;
  if (oud > 0) sh.deleteRows(2, oud);
}
