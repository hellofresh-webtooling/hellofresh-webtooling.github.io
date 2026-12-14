/**
 * Gebruikslogboek Route km-calculator
 * ------------------------------------
 * Ontvangt meldingen van de tool en zet ze in de juiste tabbladen:
 *   Logboek     – elke berekening (wie, wanneer, hoeveel routes, TomTom-verzoeken)
 *   Routes      – één regel per route per ritdatum (laatste berekening telt), met km-opbouw
 *   Laadstops   – toegevoegde/verwijderde laadstops met omweg
 *   Correcties  – handmatige km-correcties (berekend vs. echt)
 *   Problemen   – adressen niet gevonden/benaderd, TomTom-fouten (alleen postcodecijfers, geen adressen)
 *   Functies    – gebruik van knoppen (Google Maps, handleiding, kaart)
 * Tabbladen "Overzicht" en "Analyse" vatten alles samen.
 * Regels ouder dan BEWAAR_DAGEN worden elke nacht automatisch verwijderd.
 */

const SHEET_ID = '1FnLeeltN_R-62qg0-FIvbq2HI3iIHNUmWxIZTHOWv14'; // Route km-calculator – gebruikslogboek
const BEWAAR_DAGEN = 90;
const TOMTOM_GRATIS = 20000; // gratis Routing-verzoeken per maand per TomTom-account
const TZ = 'Europe/Amsterdam';

const TABS = {
  Logboek:    ['Datum/tijd', 'Gebruiker', 'Soort', 'Routes', 'Berekend', 'Stops', 'Routeplanner', 'Totaal km', 'TomTom-verzoeken', 'Ritnummers'],
  Routes:     ['Laatst berekend', 'Ritdatum', 'Week', 'Route', 'Gebruiker', 'Stops', 'Totaal km', 'Heenrit km', 'Tussen stops km', 'Terugrit km', 'Routeplanner', 'OSRM km (bij Beide)', 'Laadstops', 'Omweg laden km', 'Gecorrigeerd', 'Postcodegebied start', 'Keer berekend'],
  Laadstops:  ['Datum/tijd', 'Gebruiker', 'Actie', 'Route', 'Ritdatum', 'Netwerk', 'Laadlocatie', 'Plek', 'Max kW', 'Omweg km', 'Route km na wijziging'],
  Correcties: ['Datum/tijd', 'Gebruiker', 'Route', 'Richting', 'Routeplanner', 'Postcodegebied', 'Berekend km', 'Echt km', 'Verschil km', 'Verschil %'],
  Problemen:  ['Datum/tijd', 'Gebruiker', 'Soort probleem', 'Route', 'Postcodegebied'],
  Functies:   ['Datum/tijd', 'Gebruiker', 'Functie'],
};

/* ------------------------------------------------------------------ ontvangen */
function doPost(e) {
  try {
    const d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const gebruiker = veilig(tekst(d.gebruiker, 40));
    if (!gebruiker) return antwoord('geen gebruiker');
    const nu = new Date();
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      const soort = String(d.soort || '');
      if (soort === 'functie') {
        tab('Functies').appendRow([nu, gebruiker, veilig(tekst(d.functie, 60))]);
      } else if (soort === 'laadstop') {
        tab('Laadstops').appendRow([nu, gebruiker, veilig(tekst(d.actie, 12)), veilig(tekst(d.route, 12)), datum(d.datum),
          veilig(tekst(d.netwerk, 40)), veilig(tekst(d.naam, 80)), veilig(tekst(d.plek, 30)), getal(d.kw), getal(d.omweg), getal(d.routeKm)]);
      } else if (soort === 'correctie') {
        const herstel = d.echt === 'herstel', ber = +d.berekend, echt = herstel ? NaN : +d.echt;
        const ok = !herstel && isFinite(echt) && isFinite(ber);
        tab('Correcties').appendRow([nu, gebruiker, veilig(tekst(d.route, 12)), veilig(tekst(d.richting, 8)), veilig(tekst(d.routeplanner, 10)),
          veilig(tekst(d.pc4, 4)), getal(ber), herstel ? 'herstel' : getal(echt),
          ok ? Math.round((echt - ber) * 10) / 10 : '', ok && ber ? Math.round((echt - ber) / ber * 1000) / 10 : '']);
      } else {
        // berekenen / herberekenen / test
        const tt = d.tt != null ? getal(d.tt) : (/^(tomtom|both)$/.test(String(d.routeplanner)) ? getal(d.berekend) : 0);
        tab('Logboek').appendRow([nu, gebruiker, veilig(tekst(soort, 20)), getal(d.routes), getal(d.berekend), getal(d.stops),
          veilig(tekst(d.routeplanner, 10)), getal(d.km), tt, veilig(tekst(d.ritten, 500))]);
        if (Array.isArray(d.routeDetails) && d.routeDetails.length) routesBijwerken(nu, gebruiker, d.routeDetails);
        if (Array.isArray(d.problemen) && d.problemen.length) {
          const rows = d.problemen.slice(0, 200).map(p => [nu, gebruiker, veilig(tekst(p.type, 40)), veilig(tekst(p.route, 12)), veilig(tekst(p.pc4, 4))]);
          const sh = tab('Problemen');
          sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
        }
      }
    } finally {
      lock.releaseLock();
    }
    return antwoord('ok');
  } catch (err) {
    return antwoord('fout');
  }
}

/** Eén regel per route + ritdatum: bestaande regel bijwerken, anders toevoegen. */
function routesBijwerken(nu, gebruiker, lijst) {
  const sh = tab('Routes');
  const n = sh.getLastRow() - 1;
  const bestaand = n > 0 ? sh.getRange(2, 2, n, 3).getValues() : []; // Ritdatum, Week, Route
  const sleutels = bestaand.map(r => (r[0] instanceof Date ? Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd') : '') + '|' + r[2]);
  const keer = n > 0 ? sh.getRange(2, 17, n, 1).getValues().map(r => +r[0] || 1) : [];
  for (const x of lijst.slice(0, 100)) {
    const rd = datum(x.datum);
    const route = veilig(tekst(x.nr, 12));
    const rij = [nu, rd, isoWeek(rd || nu), route, gebruiker, getal(x.stops), getal(x.km), getal(x.heen), getal(x.tussen), getal(x.terug),
      veilig(tekst(x.eng, 10)), getal(x.osrm), getal(x.laadstops), getal(x.omweg), x.corr ? 'ja' : 'nee', veilig(tekst(x.pc4, 4)), 1];
    const key = rd ? Utilities.formatDate(rd, TZ, 'yyyy-MM-dd') + '|' + route : '';
    const i = key ? sleutels.indexOf(key) : -1;
    if (i >= 0) {
      keer[i]++; rij[16] = keer[i];
      sh.getRange(i + 2, 1, 1, rij.length).setValues([rij]);
    } else {
      sh.appendRow(rij);
      sleutels.push(key); keer.push(1);
    }
  }
}

function doGet() { return antwoord('Logboek actief'); }
function antwoord(t) { return ContentService.createTextOutput(t).setMimeType(ContentService.MimeType.TEXT); }
function tekst(v, max) { return String(v == null ? '' : v).replace(/[\r\n\t]/g, ' ').slice(0, max); }
function getal(v) { return v === '' || v == null || !isFinite(+v) ? '' : +v; }
// Voorkomt dat iemand formules in de Sheet zet via tekst als "=..."
function veilig(v) { return /^[=+\-@]/.test(v) ? "'" + v : v; }
function datum(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], 12) : '';
}
function isoWeek(dt) {
  const d = new Date(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()));
  const day = d.getUTCDay() || 7; d.setUTCDate(d.getUTCDate() + 4 - day);
  const y = d.getUTCFullYear(), w = Math.ceil(((d - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return y + '-wk' + (w < 10 ? '0' : '') + w;
}

function tab(naam) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sh = ss.getSheetByName(naam);
  const k = TABS[naam];
  if (!sh) {
    sh = ss.insertSheet(naam);
    sh.getRange(1, 1, 1, k.length).setValues([k]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, k.length).setFontWeight('bold').setBackground('#046A38').setFontColor('#FFFFFF').setWrap(true);
    sh.getRange('A:A').setNumberFormat('dd-mm-yyyy hh:mm');
    sh.setColumnWidth(1, 140);
    if (naam === 'Routes') sh.getRange('B:B').setNumberFormat('dd-mm-yyyy');
    if (naam === 'Laadstops') sh.getRange('E:E').setNumberFormat('dd-mm-yyyy');
  }
  return sh;
}

/* ------------------------------------------------------------------ installeren */
/** EENMALIG UITVOEREN (en opnieuw na een update): tabbladen, overzichten en nachtelijke opschoning. */
function installeren() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  Object.keys(TABS).forEach(tab);
  // Logboek: koppen bijwerken en oude regels aanvullen met TomTom-verzoeken
  const lg = tab('Logboek');
  lg.getRange(1, 1, 1, TABS.Logboek.length).setValues([TABS.Logboek]).setFontWeight('bold').setBackground('#046A38').setFontColor('#FFFFFF');
  const n = lg.getLastRow() - 1;
  if (n > 0) {
    const rij = lg.getRange(2, 5, n, 5).getValues();
    lg.getRange(2, 9, n, 1).setValues(rij.map(r => [r[4] === '' || r[4] == null ? (/^(tomtom|both)$/.test(String(r[2])) ? (+r[0] || 0) : 0) : r[4]]));
  }
  overzichtMaken(ss);
  analyseMaken(ss);
  ['Overzicht', 'Analyse', 'Logboek', 'Routes', 'Laadstops', 'Correcties', 'Problemen', 'Functies'].forEach((t, i) => {
    const sh = ss.getSheetByName(t); if (sh) { ss.setActiveSheet(sh); ss.moveActiveSheet(i + 1); }
  });
  ss.setActiveSheet(ss.getSheetByName('Overzicht'));

  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'opschonen').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('opschonen').timeBased().everyDays(1).atHour(3).create();
}

function overzichtMaken(ss) {
  let ov = ss.getSheetByName('Overzicht');
  if (!ov) ov = ss.insertSheet('Overzicht');
  ov.clear();
  ov.getRange('A1').setValue('Gebruik per persoon (laatste ' + BEWAAR_DAGEN + ' dagen)').setFontWeight('bold').setFontSize(13);
  zetQuery(ov.getRange('A3'), 'Logboek!A:H',
    "select B, count(B), sum(D), sum(H), max(A) where B is not null group by B order by count(B) desc label B 'Gebruiker', count(B) 'Berekeningen', sum(D) 'Routes', sum(H) 'Km', max(A) 'Laatst gebruikt'", 1, 'Nog geen gebruik');
  ov.getRange('E:E').setNumberFormat('dd-mm-yyyy hh:mm');
  ov.getRange('A3:E3').setFontWeight('bold');

  ov.getRange('G1').setValue('Gebruik per week').setFontWeight('bold').setFontSize(13);
  zetFormule(ov.getRange('G3'),
    '=IFERROR(QUERY({ARRAYFORMULA(IF(Logboek!A2:A="",,YEAR(Logboek!A2:A)&"-wk"&TEXT(ISOWEEKNUM(Logboek!A2:A),"00"))),Logboek!B2:B},"select Col1, count(Col2) where Col1 is not null group by Col1 order by Col1 desc label Col1 \'Week\', count(Col2) \'Berekeningen\'",0),"Nog geen gebruik")',
    '=IFERROR(QUERY({ARRAYFORMULA(IF(Logboek!A2:A="";;YEAR(Logboek!A2:A)&"-wk"&TEXT(ISOWEEKNUM(Logboek!A2:A);"00")))\\Logboek!B2:B};"select Col1, count(Col2) where Col1 is not null group by Col1 order by Col1 desc label Col1 \'Week\', count(Col2) \'Berekeningen\'";0);"Nog geen gebruik")');
  ov.getRange('G3:H3').setFontWeight('bold');

  ov.getRange('J1').setValue('TomTom deze maand').setFontWeight('bold').setFontSize(13);
  ov.getRange('J2').setValue('Gratis per maand:');
  ov.getRange('K2').setValue(TOMTOM_GRATIS).setNumberFormat('#,##0').setFontWeight('bold');
  ov.getRange('J3').setValue('Per TomTom-sleutel (= per gebruiker). Telt vanaf de 1e van de maand.').setFontStyle('italic').setFontColor('#666666');
  const ms = '"&YEAR(TODAY())&"-"&RIGHT("0"&MONTH(TODAY()),2)&"-01';
  const tq = sep => '"select B, sum(I), "&$K$2&"-sum(I) where B is not null and I > 0 and A >= date \'' + ms.replace(/,/g, sep) +
    '\' group by B order by sum(I) desc label B \'Gebruiker\', sum(I) \'Gebruikt\', "&$K$2&"-sum(I) \'Nog over\'"';
  zetFormule(ov.getRange('J4'),
    '=IFERROR(QUERY(Logboek!A:I,' + tq(',') + ',1),"Nog geen TomTom-gebruik deze maand")',
    '=IFERROR(QUERY(Logboek!A:I;' + tq(';') + ';1);"Nog geen TomTom-gebruik deze maand")');
  ov.getRange('J4:L4').setFontWeight('bold');
  ov.getRange('K:L').setNumberFormat('#,##0');
  const regel = SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=AND(ISNUMBER($L5),$L5<2000)').setBackground('#FDE2E1').setFontColor('#B00020')
    .setRanges([ov.getRange('J5:L100')]).build();
  ov.setConditionalFormatRules([regel]);
}

function analyseMaken(ss) {
  let an = ss.getSheetByName('Analyse');
  if (!an) an = ss.insertSheet('Analyse');
  an.clear();
  const kop = (cel, t, sub) => {
    an.getRange(cel).setValue(t).setFontWeight('bold').setFontSize(13);
    if (sub) an.getRange(cel).offset(1, 0).setValue(sub).setFontStyle('italic').setFontColor('#666666');
  };
  const vet = r => an.getRange(r).setFontWeight('bold');

  kop('A1', 'Km per week', 'Op ritdatum; elke route telt één keer (laatste berekening).');
  zetQuery(an.getRange('A4'), 'Routes!A:Q',
    "select C, count(D), sum(G), avg(G), sum(F), sum(N) where C is not null group by C order by C desc label C 'Week', count(D) 'Routes', sum(G) 'Totaal km', avg(G) 'Gem. km per route', sum(F) 'Stops', sum(N) 'Omweg laden km'", 1, 'Nog geen routes');
  vet('A4:F4');

  kop('H1', 'Km per route', 'Over alle ritdatums in het logboek.');
  zetQuery(an.getRange('H4'), 'Routes!A:Q',
    "select D, count(B), avg(G), min(G), max(G), avg(F) where D is not null group by D order by count(B) desc label D 'Route', count(B) 'Ritdagen', avg(G) 'Gem. km', min(G) 'Min km', max(G) 'Max km', avg(F) 'Gem. stops'", 1, 'Nog geen routes');
  vet('H4:M4');

  kop('O1', 'Meest gebruikte laadlocaties', 'Alleen toegevoegde laadstops.');
  zetQuery(an.getRange('O4'), 'Laadstops!A:K',
    "select G, F, count(G), avg(J) where C = 'toegevoegd' group by G, F order by count(G) desc label G 'Laadlocatie', F 'Netwerk', count(G) 'Keer', avg(J) 'Gem. omweg km'", 1, 'Nog geen laadstops');
  vet('O4:R4');

  kop('A30', 'Km-correcties per postcodegebied', 'Hoeveel wijkt de berekening af van de echte km?');
  zetQuery(an.getRange('A33'), 'Correcties!A:J',
    "select F, D, E, count(F), avg(I), avg(J) where I is not null group by F, D, E order by count(F) desc label F 'Postcodegebied', D 'Richting', E 'Routeplanner', count(F) 'Correcties', avg(I) 'Gem. verschil km', avg(J) 'Gem. verschil %'", 1, 'Nog geen correcties');
  vet('A33:F33');

  kop('H30', 'OSRM vs TomTom', 'Routes berekend met "Beide".');
  zetQuery(an.getRange('H33'), 'Routes!A:Q',
    "select count(D), avg(G), avg(L) where L is not null and K = 'tomtom' label count(D) 'Routes', avg(G) 'Gem. TomTom km', avg(L) 'Gem. OSRM km'", 1, 'Nog geen routes met Beide');
  vet('H33:J33');

  kop('O30', 'Problemen', 'Per soort, laatste ' + BEWAAR_DAGEN + ' dagen.');
  zetQuery(an.getRange('O33'), 'Problemen!A:E',
    "select C, count(C), max(A) where C is not null group by C order by count(C) desc label C 'Soort probleem', count(C) 'Aantal', max(A) 'Laatst'", 1, 'Geen problemen');
  vet('O33:Q33');
  an.getRange('Q34:Q200').setNumberFormat('dd-mm-yyyy hh:mm');

  kop('A55', 'Gebruik van functies', 'Hoe vaak worden knoppen en de kaart gebruikt?');
  zetQuery(an.getRange('A58'), 'Functies!A:C',
    "select C, count(C) where C is not null group by C order by count(C) desc label C 'Functie', count(C) 'Keer'", 1, 'Nog geen gebruik');
  vet('A58:B58');

  an.getRange('C:D').setNumberFormat('#,##0.0');
  an.getRange('J:M').setNumberFormat('#,##0.0');
  an.getRange('R:R').setNumberFormat('#,##0.0');
  an.getRange('E33:F60').setNumberFormat('#,##0.0');
  an.getRange('H34:H60').setNumberFormat('0');
  an.getRange('B5:B29').setNumberFormat('0');
  an.getRange('I5:I29').setNumberFormat('0');
}

/** QUERY-formule zetten in Engelse of Nederlandse notatie. */
function zetQuery(cel, bereik, q, koppen, leeg) {
  zetFormule(cel,
    '=IFERROR(QUERY(' + bereik + ',"' + q + '",' + koppen + '),"' + leeg + '")',
    '=IFERROR(QUERY(' + bereik + ';"' + q + '";' + koppen + ');"' + leeg + '")');
}
function zetFormule(cel, engels, nederlands) {
  cel.setFormula(engels);
  SpreadsheetApp.flush();
  if (/^#(ERROR|FOUT)/i.test(String(cel.getDisplayValue()))) {
    cel.setFormula(nederlands);
    SpreadsheetApp.flush();
  }
}

/* ------------------------------------------------------------------ opschonen */
/** Verwijdert in alle tabbladen regels ouder dan BEWAAR_DAGEN (kolom A). Draait elke nacht. */
function opschonen() {
  const grens = Date.now() - BEWAAR_DAGEN * 864e5;
  Object.keys(TABS).forEach(naam => {
    const sh = tab(naam);
    const n = sh.getLastRow() - 1;
    if (n < 1) return;
    const a = sh.getRange(2, 1, n, 1).getValues();
    for (let i = a.length - 1; i >= 0; i--) {
      if (a[i][0] instanceof Date && a[i][0].getTime() < grens) sh.deleteRow(i + 2);
    }
  });
}

/** Hulpfunctie: verwijdert alle testregels (gebruiker "TEST Claude") uit alle tabbladen. */
function testregelsVerwijderen() {
  Object.keys(TABS).forEach(naam => {
    const sh = tab(naam);
    const kol = naam === 'Routes' ? 5 : 2;
    const n = sh.getLastRow() - 1;
    if (n < 1) return;
    const v = sh.getRange(2, kol, n, 1).getValues();
    for (let i = v.length - 1; i >= 0; i--) if (v[i][0] === 'TEST Claude') sh.deleteRow(i + 2);
  });
}
