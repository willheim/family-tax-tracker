// Address lookup and driving distances. Uses OpenRouteService if ORS_API_KEY
// is set, else Google Maps if GOOGLE_MAPS_API_KEY is set, else a straight-line
// estimate. Results are cached in the legs table; a manual fix always wins.
import { config } from './config.js';
import { db, getSetting } from './db.js';

export const mapProvider = () => (config.orsKey ? 'openrouteservice' : config.googleMapsKey ? 'google' : 'none');

export async function geocode(address) {
  if (!address) return null;
  try {
    if (config.orsKey) {
      // openrouteservice moved to api.heigit.org (HeiGIT); same keys.
      const u = new URL('https://api.heigit.org/pelias/v1/search');
      u.search = new URLSearchParams({ api_key: config.orsKey, text: address, size: '1', 'boundary.country': 'CA' });
      const j = await (await fetch(u, { headers: { Authorization: config.orsKey } })).json();
      const c = j.features?.[0]?.geometry?.coordinates;
      return c ? { lon: c[0], lat: c[1] } : null;
    }
    if (config.googleMapsKey) {
      const u = new URL('https://maps.googleapis.com/maps/api/geocode/json');
      u.search = new URLSearchParams({ address, key: config.googleMapsKey, region: 'ca' });
      const j = await (await fetch(u)).json();
      const l = j.results?.[0]?.geometry?.location;
      return l ? { lat: l.lat, lon: l.lng } : null;
    }
  } catch (e) {
    console.warn('geocode failed:', e.message);
  }
  return null;
}

async function drivingKm(a, b) {
  try {
    if (config.orsKey) {
      const r = await fetch('https://api.heigit.org/openrouteservice/v2/directions/driving-car', {
        method: 'POST',
        headers: { Authorization: config.orsKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ coordinates: [[a.lon, a.lat], [b.lon, b.lat]] })
      });
      const j = await r.json();
      const m = j.routes?.[0]?.summary?.distance;
      if (m != null) return m / 1000;
    } else if (config.googleMapsKey) {
      const u = new URL('https://maps.googleapis.com/maps/api/distancematrix/json');
      u.search = new URLSearchParams({ origins: `${a.lat},${a.lon}`, destinations: `${b.lat},${b.lon}`, key: config.googleMapsKey, units: 'metric' });
      const j = await (await fetch(u)).json();
      const m = j.rows?.[0]?.elements?.[0]?.distance?.value;
      if (m != null) return m / 1000;
    }
  } catch (e) {
    console.warn('distance lookup failed:', e.message);
  }
  return null;
}

function haversineKm(a, b) {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

function pointOf(id) {
  if (id === 'home') {
    const h = getSetting('home');
    return { lat: h.lat, lon: h.lon, kmFromHome: 0 };
  }
  const p = db.prepare('SELECT * FROM places WHERE id = ?').get(Number(id));
  return p ? { lat: p.lat, lon: p.lon, kmFromHome: p.km_from_home } : null;
}

/** Distance of one leg, from cache, map, or estimate. */
export async function legKm(fromId, toId) {
  fromId = String(fromId); toId = String(toId);
  if (fromId === toId) return { km: 0, source: 'same' };
  const cached = db.prepare('SELECT km, source FROM legs WHERE from_id = ? AND to_id = ?').get(fromId, toId);
  if (cached && cached.source !== 'estimate') return cached;
  const a = pointOf(fromId), b = pointOf(toId);
  if (!a || !b) return { km: 0, source: 'missing' };
  let km = null, source = 'map';
  if (a.lat != null && b.lat != null) km = await drivingKm(a, b);
  if (km == null) {
    source = 'estimate';
    if (fromId === 'home' && b.kmFromHome != null) { km = b.kmFromHome; source = 'manual'; }
    else if (toId === 'home' && a.kmFromHome != null) { km = a.kmFromHome; source = 'manual'; }
    else if (a.lat != null && b.lat != null) km = haversineKm(a, b) * 1.25;
    else if (a.kmFromHome != null && b.kmFromHome != null) km = Math.abs(a.kmFromHome - b.kmFromHome) || Math.min(a.kmFromHome, b.kmFromHome);
    else km = 0;
  }
  km = Math.round(km * 10) / 10;
  db.prepare(`INSERT INTO legs (from_id, to_id, km, source) VALUES (?, ?, ?, ?)
    ON CONFLICT(from_id, to_id) DO UPDATE SET km = excluded.km, source = excluded.source, updated_at = datetime('now')`).run(fromId, toId, km, source);
  return { km, source };
}

export function setLegKm(fromId, toId, km) {
  db.prepare(`INSERT INTO legs (from_id, to_id, km, source) VALUES (?, ?, ?, 'manual')
    ON CONFLICT(from_id, to_id) DO UPDATE SET km = excluded.km, source = 'manual', updated_at = datetime('now')`).run(String(fromId), String(toId), km);
}

/** Forget cached distances touching a place (after its address changes). */
export function forgetLegs(id) {
  db.prepare(`DELETE FROM legs WHERE (from_id = ? OR to_id = ?) AND source != 'manual'`).run(String(id), String(id));
}
