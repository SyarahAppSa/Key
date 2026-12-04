/** البحث في دليل محطات سيارة آب الفعّالة: مباشرة من الدليل بلا نموذج */
import type { Ctx } from './context.js';
import { directionsUrl, haversineKm, type PlaceMatch } from './answers.js';
import { foldArabic } from '../util/arabic.js';

const FUEL_LABEL: Record<string, string> = { '91': 'بنزين ٩١', '95': 'بنزين ٩٥', diesel: 'ديزل' };
export const fuelLabel = (f: string) => FUEL_LABEL[f] ?? f;

export class NetworkService {
  constructor(private ctx: Ctx) {}
  async directory() { return this.ctx.int.network.listStations(); }

  async search(q: { fuel?: string | null; place?: PlaceMatch; lat?: number; lng?: number; limit?: number }) {
    const { stations, updatedAt } = await this.directory();
    let list = stations.filter((s) => s.active);
    if (q.fuel) list = list.filter((s) => s.fuelTypes.includes(q.fuel!));
    const hasLoc = Number.isFinite(q.lat) && Number.isFinite(q.lng) && Math.abs(q.lat!) <= 90 && Math.abs(q.lng!) <= 180;
    if (q.place && !hasLoc) {
      const p = q.place;
      list = list.filter((s) => (p.kind === 'district' ? foldArabic(s.district) === foldArabic(p.name) && (!p.city || s.city === p.city) : p.kind === 'city' ? s.city === p.name : s.region === p.name));
    }
    const rows = list.map((s) => ({
      id: s.id, name: s.name, city: s.city, district: s.district, fuelTypes: s.fuelTypes.map(fuelLabel), hours: s.hours,
      distanceKm: hasLoc ? Math.round(haversineKm({ lat: q.lat!, lng: q.lng! }, s) * 10) / 10 : null,
      directionsUrl: directionsUrl(s),
    }));
    if (hasLoc) rows.sort((a, b) => a.distanceKm! - b.distanceKm!);
    return { results: rows.slice(0, q.limit ?? 5), total: rows.length, updatedAt, sortedByDistance: hasLoc };
  }

  async coverage(place: PlaceMatch) {
    const { stations, updatedAt } = await this.directory();
    const active = stations.filter((s) => s.active);
    if (!place) {
      const byRegion: Record<string, number> = {};
      for (const s of active) byRegion[s.region] = (byRegion[s.region] ?? 0) + 1;
      return { place: null, count: active.length, byRegion, cities: [...new Set(active.map((s) => s.city))].length, updatedAt };
    }
    const sel = active.filter((s) => (place.kind === 'region' ? s.region === place.name : place.kind === 'city' ? s.city === place.name : foldArabic(s.district) === foldArabic(place.name)));
    const byCity: Record<string, number> = {};
    for (const s of sel) byCity[s.city] = (byCity[s.city] ?? 0) + 1;
    return { place, count: sel.length, byCity, updatedAt };
  }
}
