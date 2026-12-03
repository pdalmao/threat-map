import { geoContains, type GeoPermissibleObjects } from 'd3-geo';
import { lonLatToUnit } from './arcs';

export interface DotMatrixData {
  count: number;
  count2D: number;
  lonLat: Float32Array;
  unit3D: Float32Array;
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

/**
 * Sample an equal-area staggered dot grid over world country polygons, packing
 * non-Antarctica dots first ([0 .. count2D - 1]) and indexing dots per country ID.
 */
export function buildDotMatrix(
  features: ReadonlyArray<{ id?: string | number; geometry: GeoPermissibleObjects }>,
  normId: (id: string | number | undefined) => string,
): DotMatrixData {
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

  const landCoords2D: number[] = [];
  const landIds2D: string[] = [];
  const antarcticaCoords: number[] = [];

  const latStep = 2.2;
  const deg2Rad = Math.PI / 180;

  for (let lat = -84; lat <= 84; lat += latStep) {
    const cosLat = Math.cos(lat * deg2Rad);
    const lonCount = Math.max(1, Math.round((360 * cosLat) / latStep));
    const lonStep = 360 / lonCount;
    const offset = (Math.round((lat + 84) / latStep) % 2) * (lonStep * 0.5);

    for (let i = 0; i < lonCount; i++) {
      let lon = -180 + offset + (i + 0.5) * lonStep;
      if (lon > 180) {
        lon -= 360;
      }

      if (lat < -60 && antarcticaFeature) {
        if (geoContains(antarcticaFeature, [lon, lat])) {
          antarcticaCoords.push(lon, lat);
        }
        continue;
      }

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
          landCoords2D.push(lon, lat);
          landIds2D.push(poly.id);
          break;
        }
      }
    }
  }

  const count2D = landIds2D.length;
  const antarcticaCount = antarcticaCoords.length / 2;
  const count = count2D + antarcticaCount;

  const lonLat = new Float32Array(count * 2);
  const unit3D = new Float32Array(count * 3);
  const countryBuckets = new Map<string, number[]>();

  for (let i = 0; i < count2D; i++) {
    const lon = landCoords2D[i * 2];
    const lat = landCoords2D[i * 2 + 1];
    lonLat[i * 2] = lon;
    lonLat[i * 2 + 1] = lat;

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

      const [ux, uy, uz] = lonLatToUnit([lon, lat]);
      unit3D[idx * 3] = ux;
      unit3D[idx * 3 + 1] = uy;
      unit3D[idx * 3 + 2] = uz;
      aqList.push(idx);
    }
    countryBuckets.set('010', aqList);
  }

  const dotsByCountry = new Map<string, Int32Array>();
  for (const [id, list] of countryBuckets.entries()) {
    dotsByCountry.set(id, Int32Array.from(list));
  }

  return { count, count2D, lonLat, unit3D, dotsByCountry };
}
