// Bouwt route-km-calculator/laadpalen.json:
// openbare laadlocaties in Nederland met een VASTE KABEL (geen eigen laadkabel nodig),
// bruikbaar met de Electra-laadpas (geen Tesla, geen 'alleen klanten', niet-gepubliceerd weggelaten),
// met per locatie of hij aan de snelweg ligt (binnen 250 m van een verzorgings-/parkeerplaats langs een rijksweg).
// Bronnen: NDW DOT-NL (OCPI, open data) en Nationaal Wegenbestand (Rijkswaterstaat, via PDOK). Beide CC0/open data.
import zlib from 'node:zlib';
import fs from 'node:fs';

const OUT = process.argv[2] || 'laadpalen.json';
const OCPI = 'https://opendata.ndw.nu/charging_point_locations_ocpi.json.gz';
const WFS = 'https://service.pdok.nl/rws/nwbwegen/wfs/v1_0';
const HW_METERS = 250;

async function get(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
      return r;
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await new Promise(z => setTimeout(z, 5000 * i));
    }
  }
}

// 1. Verzorgings-/parkeerplaatsen langs rijkswegen (NWB baansubsoort PKB, PKP, TN; wegbeheerder Rijk)
const or = ['PKB', 'PKP', 'TN'].map(c => `<PropertyIsEqualTo><ValueReference>bst_code</ValueReference><Literal>${c}</Literal></PropertyIsEqualTo>`).join('');
const flt = `<Filter xmlns="http://www.opengis.net/fes/2.0"><And><PropertyIsEqualTo><ValueReference>wegbehsrt</ValueReference><Literal>R</Literal></PropertyIsEqualTo><Or>${or}</Or></And></Filter>`;
const segs = [];
for (let start = 0; start < 50000; start += 1000) {
  const u = `${WFS}?service=WFS&version=2.0.0&request=GetFeature&typeNames=nwbwegen:wegvakken&outputFormat=application/json&srsName=EPSG:4326&count=1000&startIndex=${start}&FILTER=${encodeURIComponent(flt)}`;
  const j = await (await get(u)).json();
  for (const f of j.features || []) {
    const g = f.geometry; if (!g) continue;
    const lines = g.type === 'MultiLineString' ? g.coordinates : [g.coordinates];
    for (const ln of lines) for (let i = 1; i < ln.length; i++) segs.push([ln[i - 1], ln[i]]);
  }
  if (!j.features || j.features.length < 1000) break;
}
if (segs.length < 1000) throw new Error(`Te weinig snelweg-wegvakken gevonden (${segs.length}); afgebroken.`);

function dSeg(lat, lon, a, b) {
  const kx = Math.cos(lat * Math.PI / 180) * 111320, ky = 110540;
  const ax = (a[0] - lon) * kx, ay = (a[1] - lat) * ky, bx = (b[0] - lon) * kx, by = (b[1] - lat) * ky;
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  let t = L ? -(ax * dx + ay * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(ax + t * dx, ay + t * dy);
}
// eenvoudig raster om snel te zoeken
const grid = new Map(), key = (la, lo) => `${Math.floor(la * 50)}:${Math.floor(lo * 50)}`;
for (const s of segs) {
  const la = Math.min(s[0][1], s[1][1]), lo = Math.min(s[0][0], s[1][0]), la2 = Math.max(s[0][1], s[1][1]), lo2 = Math.max(s[0][0], s[1][0]);
  for (let a = Math.floor(la * 50); a <= Math.floor(la2 * 50); a++) for (let b = Math.floor(lo * 50); b <= Math.floor(lo2 * 50); b++) {
    const k = `${a}:${b}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(s);
  }
}
function nearHighway(lat, lon) {
  const a0 = Math.floor(lat * 50), b0 = Math.floor(lon * 50);
  for (let a = a0 - 1; a <= a0 + 1; a++) for (let b = b0 - 1; b <= b0 + 1; b++)
    for (const s of grid.get(`${a}:${b}`) || []) if (dSeg(lat, lon, s[0], s[1]) < HW_METERS) return true;
  return false;
}

// 2. Laadlocaties (NDW DOT-NL, OCPI)
const gz = Buffer.from(await (await get(OCPI)).arrayBuffer());
const all = JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
const locs = Array.isArray(all) ? all : (all.data || []);
if (locs.length < 10000) throw new Error(`Te weinig laadlocaties (${locs.length}); afgebroken.`);

const STD = { IEC_62196_T2_COMBO: 'CCS', CHADEMO: 'CHAdeMO', IEC_62196_T2: 'Type 2', IEC_62196_T1_COMBO: 'CCS1', IEC_62196_T1: 'Type 1', TESLA_S: 'Tesla' };
const list = [], stats = { totaal: locs.length, nietGepubliceerd: 0, tesla: 0, alleenKlanten: 0, geenVasteKabel: 0 };
for (const l of locs) {
  if (l.publish === false) { stats.nietGepubliceerd++; continue; }
  const who = [l.operator?.name, l.owner?.name, l.suboperator?.name, l.name].join(' ');
  if (/tesla/i.test(who)) { stats.tesla++; continue; }
  const ev = (l.evses || []).filter(e => e.status !== 'REMOVED' && (e.connectors || []).some(c => c.format === 'CABLE'));
  if (!ev.length) { stats.geenVasteKabel++; continue; }
  const ok = ev.filter(e => !(e.parking_restrictions || []).includes('CUSTOMERS'));
  if (!ok.length) { stats.alleenKlanten++; continue; }
  const lat = +l.coordinates?.latitude, lon = +l.coordinates?.longitude;
  if (!isFinite(lat) || !isFinite(lon) || lat < 50.6 || lat > 53.8 || lon < 3.2 || lon > 7.3) continue;
  const cs = ok.flatMap(e => (e.connectors || []).filter(c => c.format === 'CABLE'));
  const kw = Math.round(Math.max(0, ...cs.map(c => (c.max_electric_power || 0) / 1000)));
  const dc = cs.some(c => c.power_type === 'DC');
  const types = {}; cs.forEach(c => { const s = STD[c.standard] || c.standard; types[s] = (types[s] || 0) + 1; });
  const addr = [l.address, [l.postal_code, l.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  list.push([+lat.toFixed(5), +lon.toFixed(5), nearHighway(lat, lon) ? 1 : 0, kw, l.name || '', l.operator?.name || '',
    Object.entries(types).map(([k, v]) => v > 1 ? `${k} ×${v}` : k).join(', '), addr, String(l.id), dc ? 1 : 0, ok.length]);
}
const res = {
  bijgewerkt: new Date().toISOString(),
  bron: 'NDW DOT-NL (openbare laadpunten, open data) + Nationaal Wegenbestand (Rijkswaterstaat/PDOK)',
  velden: ['lat', 'lon', 'snelweg', 'maxKw', 'naam', 'exploitant', 'aansluitingen', 'adres', 'id', 'dc', 'laadpunten'],
  stats: { ...stats, opgenomen: list.length, aanSnelweg: list.filter(x => x[2]).length },
  list,
};
fs.writeFileSync(OUT, JSON.stringify(res));
console.log(JSON.stringify(res.stats));
