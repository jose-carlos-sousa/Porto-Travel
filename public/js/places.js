// Places for the trip planner: how a place is written in the URL, plus the
// user's saved places (Home, Work, …) and recent trips, kept in localStorage.
//
// URL form:  "me" | "stop:<stopId>" | "ll:<lat>,<lon>,<label>"

export function encodePlace(p) {
  if (!p || p.kind === "me") return "me";
  if (p.kind === "stop") return `stop:${p.stopId}`;
  return `ll:${+p.lat.toFixed(6)},${+p.lon.toFixed(6)},${p.label || ""}`;
}

export function decodePlace(str, stopById) {
  if (!str || str === "me") return { kind: "me", label: "My location" };
  if (str.startsWith("stop:")) {
    const s = stopById.get(str.slice(5));
    return s ? { kind: "stop", stopId: s.id, label: s.name, lat: s.lat, lon: s.lon, mode: s.mode } : null;
  }
  if (str.startsWith("ll:")) {
    const [lat, lon, ...rest] = str.slice(3).split(",");
    if (!Number.isFinite(+lat) || !Number.isFinite(+lon) || lat === "" || lon === "") return null;
    return { kind: "ll", lat: +lat, lon: +lon, label: rest.join(",") || "Dropped pin" };
  }
  return null;
}

const MAX_RECENTS = 5;

/** store: { get(key, default), set(key, value) } */
export function createPlaces(store) {
  const saved = () => store.get("savedPlaces", []);
  return {
    saved,
    /** { name, icon: "home"|"work"|"star", place } -> saved entry. Home and Work are unique. */
    save({ name, icon = "star", place }) {
      let list = saved();
      if (icon === "home" || icon === "work") list = list.filter((p) => p.icon !== icon);
      list = list.filter((p) => p.name.toLowerCase() !== name.toLowerCase());
      const entry = { id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, icon, place };
      const order = { home: 0, work: 1, star: 2 };
      list.push(entry);
      list.sort((a, b) => order[a.icon] - order[b.icon]);
      store.set("savedPlaces", list);
      return entry;
    },
    remove(id) { store.set("savedPlaces", saved().filter((p) => p.id !== id)); },
    home() { return saved().find((p) => p.icon === "home") || null; },
    recents() { return store.get("recentTrips", []); },
    pushRecent(from, to) {
      const list = this.recents().filter((r) => !(r.from === from && r.to === to));
      list.unshift({ from, to });
      store.set("recentTrips", list.slice(0, MAX_RECENTS));
    },
  };
}
