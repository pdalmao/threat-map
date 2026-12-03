import { geoContains, type GeoPermissibleObjects, type GeoProjection } from 'd3-geo';
import { lonLatToUnit } from './arcs';

export interface DotMatrixData {
  count: number;
  count2D: number;
  lonLat: Float32Array;
  unit3D: Float32Array;
  latBand: Uint8Array;
  dotsByCountry: Map<string, Int32Array>;
}

export interface ScreenDotGrid2D {
  count: number;
  x: Float32Array;
  y: Float32Array;
  dotSize: number;
  dotsByCountry: Map<string, Int32Array>;
}

interface PlanarPoly {
  id: string;
  rings: number[][][];
  wraps: boolean;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface PolygonLike {
  type: 'Polygon';
  coordinates: number[][][];
}

interface MultiPolygonLike {
  type: 'MultiPolygon';
  coordinates: number[][][][];
}

function pointInRing(x: number, y: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function extractPolygons(geom: GeoPermissibleObjects): number[][][][] {
  if (!geom || typeof geom !== 'object' || !('type' in geom)) {
    return [];
  }
  if (geom.type === 'Polygon') {
    return [(geom as unknown as PolygonLike).coordinates];
  }
  if (geom.type === 'MultiPolygon') {
    return (geom as unknown as MultiPolygonLike).coordinates;
  }
  return [];
}

function buildPlanarPolys(
  features: ReadonlyArray<{ id?: string | number; geometry: GeoPermissibleObjects }>,
  normId: (id: string | number | undefined) => string,
): { planarPolys: PlanarPoly[]; antarcticaFeature: GeoPermissibleObjects | null } {
  const planarPolys: PlanarPoly[] = [];
  let antarcticaFeature: GeoPermissibleObjects | null = null;

  for (let fIdx = 0; fIdx < features.length; fIdx++) {
    const f = features[fIdx];
    const id = normId(f.id);
    if (id === '010') {
      antarcticaFeature = f as unknown as GeoPermissibleObjects;
      continue;
    }

    const polyList = extractPolygons(f.geometry);
    for (let pIdx = 0; pIdx < polyList.length; pIdx++) {
      const rings = polyList[pIdx];
      const outer = rings[0];
      if (!outer || outer.length === 0) {
        continue;
      }

      let wraps = false;
      for (let k = 1; k < outer.length; k++) {
        if (Math.abs(outer[k][0] - outer[k - 1][0]) > 180) {
          wraps = true;
          break;
        }
      }

      const useRings = wraps
        ? rings.map((r) => r.map(([x, y]) => [x < 0 ? x + 360 : x, y]))
        : rings;
      const uOuter = useRings[0];

      let minX = 360;
      let maxX = -360;
      let minY = 90;
      let maxY = -90;
      for (let k = 0; k < uOuter.length; k++) {
        const px = uOuter[k][0];
        const py = uOuter[k][1];
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }

      planarPolys.push({ id, rings: useRings, wraps, minX, maxX, minY, maxY });
    }
  }

  return { planarPolys, antarcticaFeature };
}

function matchPlanarCountry(lon: number, lat: number, planarPolys: PlanarPoly[]): string | null {
  const lon360 = lon < 0 ? lon + 360 : lon;
  for (let p = 0; p < planarPolys.length; p++) {
    const poly = planarPolys[p];
    if (lat < poly.minY || lat > poly.maxY) {
      continue;
    }
    const tx = poly.wraps ? lon360 : lon;
    if (tx < poly.minX || tx > poly.maxX) {
      continue;
    }
    if (!pointInRing(tx, lat, poly.rings[0])) {
      continue;
    }
    let inHole = false;
    for (let h = 1; h < poly.rings.length; h++) {
      if (pointInRing(tx, lat, poly.rings[h])) {
        inHole = true;
        break;
      }
    }
    if (!inHole) {
      return poly.id;
    }
  }
  return null;
}

function finalizeCountryBuckets(buckets: Map<string, number[]>): Map<string, Int32Array> {
  const out = new Map<string, Int32Array>();
  for (const [id, list] of buckets.entries()) {
    out.set(id, Int32Array.from(list));
  }
  return out;
}

/**
 * Sample an equal-area staggered dot grid over world country polygons, packing
 * non-Antarctica dots first ([0 .. count2D - 1]) and recording latitude bands.
 */
export function buildDotMatrix(
  features: ReadonlyArray<{ id?: string | number; geometry: GeoPermissibleObjects }>,
  normId: (id: string | number | undefined) => string,
): DotMatrixData {
  const { planarPolys, antarcticaFeature } = buildPlanarPolys(features, normId);

  const landCoords2D: number[] = [];
  const landIds2D: string[] = [];
  const landBands2D: number[] = [];
  const antarcticaCoords: number[] = [];
  const antarcticaBands: number[] = [];

  const latStep = 2.2;
  const deg2Rad = Math.PI / 180;
  let rowIdx = 0;

  for (let lat = -84; lat <= 84; lat += latStep, rowIdx++) {
    const cosLat = Math.cos(lat * deg2Rad);
    const lonCount = Math.max(1, Math.round((360 * cosLat) / latStep));
    const lonStep = 360 / lonCount;
    const band = rowIdx & 1;
    const offset = band * (lonStep * 0.5);

    for (let i = 0; i < lonCount; i++) {
      let lon = -180 + offset + (i + 0.5) * lonStep;
      if (lon > 180) {
        lon -= 360;
      }

      if (lat < -60 && antarcticaFeature) {
        if (geoContains(antarcticaFeature, [lon, lat])) {
          antarcticaCoords.push(lon, lat);
          antarcticaBands.push(band);
        }
        continue;
      }

      const matchedId = matchPlanarCountry(lon, lat, planarPolys);
      if (matchedId !== null) {
        landCoords2D.push(lon, lat);
        landIds2D.push(matchedId);
        landBands2D.push(band);
      }
    }
  }

  const count2D = landIds2D.length;
  const antarcticaCount = antarcticaCoords.length / 2;
  const count = count2D + antarcticaCount;

  const lonLat = new Float32Array(count * 2);
  const unit3D = new Float32Array(count * 3);
  const latBand = new Uint8Array(count);
  const countryBuckets = new Map<string, number[]>();

  for (let i = 0; i < count2D; i++) {
    const lon = landCoords2D[i * 2];
    const lat = landCoords2D[i * 2 + 1];
    lonLat[i * 2] = lon;
    lonLat[i * 2 + 1] = lat;
    latBand[i] = landBands2D[i];

    const [ux, uy, uz] = lonLatToUnit([lon, lat]);
    unit3D[i * 3] = ux;
    unit3D[i * 3 + 1] = uy;
    unit3D[i * 3 + 2] = uz;

    const id = landIds2D[i];
    if (id !== '') {
      let list = countryBuckets.get(id);
      if (!list) {
        list = [];
        countryBuckets.set(id, list);
      }
      list.push(i);
    }
  }

  if (antarcticaCount > 0) {
    const aqList: number[] = [];
    for (let j = 0; j < antarcticaCount; j++) {
      const idx = count2D + j;
      const lon = antarcticaCoords[j * 2];
      const lat = antarcticaCoords[j * 2 + 1];
      lonLat[idx * 2] = lon;
      lonLat[idx * 2 + 1] = lat;
      latBand[idx] = antarcticaBands[j];

      const [ux, uy, uz] = lonLatToUnit([lon, lat]);
      unit3D[idx * 3] = ux;
      unit3D[idx * 3 + 1] = uy;
      unit3D[idx * 3 + 2] = uz;
      aqList.push(idx);
    }
    countryBuckets.set('010', aqList);
  }

  return {
    count,
    count2D,
    lonLat,
    unit3D,
    latBand,
    dotsByCountry: finalizeCountryBuckets(countryBuckets),
  };
}

/**
 * Sample a perfectly aligned screen-space hexagonal honeycomb grid over 2D
 * landmasses (excluding Antarctica) using inverse projection.
 */
export function buildScreenDotGrid2D(
  features: ReadonlyArray<{ id?: string | number; geometry: GeoPermissibleObjects }>,
  normId: (id: string | number | undefined) => string,
  proj2D: GeoProjection,
  width: number,
  height: number,
): ScreenDotGrid2D {
  const { planarPolys } = buildPlanarPolys(features, normId);
  const invert = proj2D.invert;
  if (!invert) {
    return {
      count: 0,
      x: new Float32Array(0),
      y: new Float32Array(0),
      dotSize: 2,
      dotsByCountry: new Map(),
    };
  }

  const cols = 150;
  const padX = Math.max(16, width * 0.025);
  const padY = Math.max(18, height * 0.04);
  const dx = Math.max(2, (width - padX * 2) / cols);
  const dy = dx * 0.866;
  const rows = Math.floor((height - padY * 2) / dy);

  const xs: number[] = [];
  const ys: number[] = [];
  const countryBuckets = new Map<string, number[]>();

  for (let r = 0; r <= rows; r++) {
    const py = padY + r * dy;
    const xOff = (r & 1) !== 0 ? dx * 0.5 : 0;
    for (let c = 0; c <= cols; c++) {
      const px = padX + xOff + c * dx;
      const inv = invert([px, py]);
      if (!inv) {
        continue;
      }
      const [lon, lat] = inv;
      if (lon < -180 || lon > 180 || lat < -90 || lat > 90) {
        continue;
      }
      // Reject points outside the Natural Earth oval where invert wraps.
      const roundTrip = proj2D(inv);
      if (!roundTrip || Math.abs(roundTrip[0] - px) > 1 || Math.abs(roundTrip[1] - py) > 1) {
        continue;
      }

      const matchedId = matchPlanarCountry(lon, lat, planarPolys);
      if (matchedId === null) {
        continue;
      }

      const idx = xs.length;
      xs.push(px);
      ys.push(py);

      if (matchedId !== '') {
        let list = countryBuckets.get(matchedId);
        if (!list) {
          list = [];
          countryBuckets.set(matchedId, list);
        }
        list.push(idx);
      }
    }
  }

  return {
    count: xs.length,
    x: Float32Array.from(xs),
    y: Float32Array.from(ys),
    dotSize: Math.max(2, Math.round(dx * 0.42)),
    dotsByCountry: finalizeCountryBuckets(countryBuckets),
  };
}
