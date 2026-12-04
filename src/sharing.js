// Bike/scooter sharing spots from Porto's FIWARE broker, slimmed for the app.
// occupiedSpotNumber = vehicles parked at the spot right now.

export function slimSpot(e) {
  const [lon, lat] = e.location?.value?.coordinates || [];
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    id: String(e.id).split(":").pop(),
    name: e.description?.value || e.address?.value?.streetAddress || "Sharing spot",
    lat: +lat.toFixed(6),
    lon: +lon.toFixed(6),
    vehicles: e.occupiedSpotNumber?.value ?? 0,
    capacity: e.totalSpotNumber?.value ?? null,
  };
}
