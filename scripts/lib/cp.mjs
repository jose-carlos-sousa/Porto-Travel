// CP (Comboios de Portugal) trains for the Porto area, from CP's public GTFS.
// The feed covers the whole country and lacks what the app needs, so this turns it
// into a feed shaped like the STCP and Metro ones:
//   - only trains that serve the Porto area: CP Porto urban lines (Braga, Guimarães,
//     Marco, Aveiro, Leixões) and regional trains (R/IR) that serve the area or call at
//     a station of those lines; long-distance AP/IC need a reserved seat and are left out
//   - one route per line (the feed has one route per category + end stations)
//   - a direction per trip (the feed has none): 0 = away from Porto São Bento
//   - straight-line shapes between stations (the feed has no shapes.txt)
//   - station names with their accents back ("Porto Sao Bento" -> "Porto São Bento")
// Pure: rows in, rows out.

export const CP_GTFS = "https://publico.cp.pt/gtfs/gtfs.zip";

const AREA = { s: 40.95, n: 41.4, w: -8.75, e: -8.35 }; // Porto, Gaia, Espinho, Maia, Valongo, Trofa
const SAO_BENTO = [41.14557, -8.61022];
const LECA = "94_21071"; // Leça do Balio, end of the Leixões line

export const LINES = {
  Braga: { short: "Braga", long: "Porto – Braga", color: "008000", sort: 1 },
  Guimaraes: { short: "Guimarães", long: "Porto – Guimarães", color: "E30613", sort: 2 },
  Marco: { short: "Marco", long: "Porto – Penafiel – Marco de Canaveses", color: "1F4FBF", sort: 3 },
  Aveiro: { short: "Aveiro", long: "Porto – Espinho – Ovar – Aveiro", color: "F39200", sort: 4 },
  Leixoes: { short: "Leixões", long: "Leça do Balio – Porto Campanhã – Ovar", color: "A988A7", sort: 5 },
  Douro: { short: "Douro", long: "Regional Porto – Régua – Pocinho (Linha do Douro)", color: "7B5236", sort: 6 },
  Minho: { short: "Minho", long: "Regional Porto – Viana do Castelo – Valença (Linha do Minho)", color: "00838F", sort: 7 },
  Norte: { short: "Norte", long: "Regional Porto – Coimbra – Lisboa (Linha do Norte)", color: "546E7A", sort: 8 },
  Vouga: { short: "Vouga", long: "Linha do Vouga: Espinho – Oliveira de Azeméis, Aveiro – Águeda", color: "8D8C1E", sort: 9 },
};
const URBAN = { "Linha de Braga": "Braga", "Linha de Guimaraes": "Guimaraes", "Linha do Marco": "Marco", "Linha de Aveiro": "Aveiro", "Linha de Leixoes": "Leixoes" };

// CP's GTFS spells names without accents
const ACCENTS = {
  Sao: "São", Joao: "João", Campanha: "Campanhã", Leca: "Leça", Guimaraes: "Guimarães", Famalicao: "Famalicão",
  Regua: "Régua", Valenca: "Valença", Aguas: "Águas", Suzao: "Suzão", Romao: "Romão", Coimbroes: "Coimbrões",
  Mazagao: "Mazagão", Canicos: "Caniços", Cortegaca: "Cortegaça", Azemeis: "Azeméis", Apolonia: "Apolónia",
  Caide: "Caíde", Livracao: "Livração", Pinhao: "Pinhão", Mesao: "Mesão", Agueda: "Águeda", Ancora: "Âncora",
  Tamega: "Tâmega", Bagauste: "Bagaúste", Santarem: "Santarém", Valega: "Válega", Fanzeres: "Fânzeres", Cete: "Cête",
  Leixoes: "Leixões",
};
export function fixName(name) {
  return String(name || "").replace(/[A-Za-z]+/g, (w) => ACCENTS[w] || w);
}

const inArea = (s) => s && s.lat >= AREA.s && s.lat <= AREA.n && s.lon >= AREA.w && s.lon <= AREA.e;
const dist2 = (a, b) => ((a.lat - b[0]) * 111) ** 2 + ((a.lon - b[1]) * 83) ** 2;

/** Which app line a trip belongs to, or null to leave it out. names: its stop names in order. */
export function lineFor(category, routeType, stopIds, names) {
  if (category === "AP" || category === "IC") return null;
  if (routeType === "109") {
    if (URBAN[category]) return URBAN[category];
    if (category === "U") return stopIds.includes(LECA) ? "Leixoes" : "Aveiro";
    return null;
  }
  if (category !== "R" && category !== "IR") return null;
  const all = names.join("|");
  if (/Valenca|Viana do Castelo|Barcelos/.test(all)) return "Minho";
  if (/Regua|Pocinho|Livracao|Marco de Canaveses|Caide/.test(all)) return "Douro";
  if (/Oliveira de Azemeis|Espinho - Vouga|Sernada|Macinhata|Agueda/.test(all)) return "Vouga";
  return "Norte";
}

/**
 * feed: { routesRaw, stopsRaw, trips, stopTimesText, calendar, calendarDates, ... } as read from CP's zip.
 * Returns the same shape with only Porto-area trains, the app's lines as routes, directions,
 * shapes (shapesRaw) and filtered stop_times. Trips keep trip_short_name (the train number).
 */
export function prepareCpFeed(feed) {
  const stops = new Map(feed.stopsRaw.map((s) => [s.stop_id, { ...s, lat: Number(s.stop_lat), lon: Number(s.stop_lon) }]));
  const routes = new Map(feed.routesRaw.map((r) => [r.route_id, r]));

  // stop sequences per trip (stop_times is grouped by trip in CP's feed, but don't rely on it)
  const seqs = new Map();
  const lines = feed.stopTimesText.replace(/^﻿/, "").split("\n");
  const header = lines[0].replace(/\r$/, "");
  const cols = header.split(",");
  const iTrip = cols.indexOf("trip_id"), iStop = cols.indexOf("stop_id"), iSeq = cols.indexOf("stop_sequence");
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l) continue;
    const v = l.replace(/\r$/, "").split(","); // CP's stop_times has no quoted fields
    let list = seqs.get(v[iTrip]);
    if (!list) seqs.set(v[iTrip], (list = []));
    list.push([Number(v[iSeq]), v[iStop]]);
  }

  // Urban trips first: a regional train also counts when it calls at a station of theirs
  // (today the Douro trains to Régua start at Marco, where the Porto urban trains end).
  const keep = new Map(); // trip_id -> new trip row
  const shapes = new Map(); // stop sequence -> shape id
  const used = new Set(), usedStops = new Set(), urbanStops = new Set();
  const candidates = [];
  for (const t of feed.trips) {
    const r = routes.get(t.route_id);
    const seq = (seqs.get(t.trip_id) || []).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    if (!r || seq.length < 2) continue;
    const line = lineFor(r.route_short_name, r.route_type, seq, seq.map((id) => stops.get(id)?.stop_name || ""));
    if (!line) continue;
    const c = { t, seq, line, urban: r.route_type === "109", inPorto: seq.filter((id) => inArea(stops.get(id))).length };
    if (c.urban && c.inPorto >= 2) seq.forEach((id) => urbanStops.add(id));
    candidates.push(c);
  }
  for (const { t, seq, line, urban, inPorto } of candidates) {
    if (inPorto < 2 && (urban || !seq.some((id) => urbanStops.has(id)))) continue;
    const first = stops.get(seq[0]), last = stops.get(seq.at(-1));
    const dir = first && last && dist2(last, SAO_BENTO) < dist2(first, SAO_BENTO) ? 1 : 0;
    const key = seq.join(">");
    if (!shapes.has(key)) shapes.set(key, `S${shapes.size}`);
    keep.set(t.trip_id, { ...t, route_id: line, direction_id: String(dir), shape_id: shapes.get(key), trip_headsign: fixName(t.trip_headsign || last?.stop_name || "") });
    used.add(line);
    seq.forEach((id) => usedStops.add(id));
  }

  const shapesRaw = [];
  for (const [key, id] of shapes) {
    key.split(">").forEach((sid, i) => {
      const s = stops.get(sid);
      if (s) shapesRaw.push({ shape_id: id, shape_pt_sequence: String(i), shape_pt_lat: String(s.lat), shape_pt_lon: String(s.lon), shape_dist_traveled: "" });
    });
  }

  const routesRaw = Object.entries(LINES).filter(([id]) => used.has(id)).map(([id, l]) => ({
    route_id: id, route_short_name: l.short, route_long_name: l.long, route_type: "2",
    route_color: l.color, route_text_color: "FFFFFF", route_sort_order: String(l.sort),
  }));
  const stopsRaw = feed.stopsRaw.filter((s) => usedStops.has(s.stop_id)).map((s) => ({ ...s, stop_name: fixName(s.stop_name), stop_code: "" }));
  const stopTimesText = [header, ...lines.slice(1).filter((l) => l && keep.has(l.split(",")[iTrip]))].join("\n");
  const services = new Set([...keep.values()].map((t) => t.service_id));

  return {
    ...feed,
    routesRaw,
    stopsRaw,
    trips: [...keep.values()],
    shapesRaw,
    stopTimesText,
    calendar: feed.calendar.filter((c) => services.has(c.service_id)),
    calendarDates: feed.calendarDates.filter((c) => services.has(c.service_id)),
  };
}
