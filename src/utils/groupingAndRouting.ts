import {
  DeliveryPackage,
  GroupedStop,
  RouteOptimizationSummary,
  VehicleZoneId,
} from '../types/logistics';

export function normalizeText(value: string): string {
  const cleaned = String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';

  // Expand Brazilian street-type abbreviations at the start of the street name (after punctuation removal so "R." / "Av." always match)
  return cleaned
    .replace(/^(r|rua)\b/, 'rua')
    .replace(/^(av|avenida)\b/, 'avenida')
    .replace(/^(al|alameda)\b/, 'alameda')
    .replace(/^(tv|trav|travessa)\b/, 'travessa')
    .replace(/^(pc|pca|praca)\b/, 'praca')
    .replace(/^(est|estr|estrada)\b/, 'estrada')
    .replace(/^(rod|rodovia)\b/, 'rodovia')
    .replace(/\bdr\b/g, 'doutor')
    .replace(/\bprof\b/g, 'professor')
    .replace(/\bsta\b/g, 'santa')
    .replace(/\bsto\b/g, 'santo');
}

export function extractBaseNumber(num: string): string {
  const raw = String(num || '').trim();
  if (!raw || /^s\/?n$/i.test(raw)) return 's/n';
  const match = raw.match(/\d+/);
  return match ? String(Number(match[0])) : raw.toLowerCase();
}

function hasValidGeoCoords(pos: { lat: number; lng: number }): boolean {
  return (
    Number.isFinite(pos.lat) &&
    Number.isFinite(pos.lng) &&
    !(Math.abs(pos.lat) < 0.0001 && Math.abs(pos.lng) < 0.0001)
  );
}

export function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  if (
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    !Number.isFinite(b.lat) ||
    !Number.isFinite(b.lng)
  ) {
    return 0;
  }
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = Math.min(1, Math.max(0, sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng));
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function getDominantZone(packages: DeliveryPackage[]): VehicleZoneId {
  const counts: Record<string, number> = {};
  for (const pkg of packages) {
    if (pkg.status === 'pending') {
      counts[pkg.vehicleZone] = (counts[pkg.vehicleZone] || 0) + 1;
    }
  }
  const source = Object.keys(counts).length > 0 ? counts : null;
  if (!source) {
    for (const pkg of packages) {
      counts[pkg.vehicleZone] = (counts[pkg.vehicleZone] || 0) + 1;
    }
  }
  let best: VehicleZoneId = 'unassigned';
  let bestCount = -1;
  for (const [zone, count] of Object.entries(counts)) {
    if (zone !== 'unassigned' && count > bestCount) {
      best = zone as VehicleZoneId;
      bestCount = count;
    }
  }
  if (bestCount <= 0 && packages[0]) return packages[0].vehicleZone;
  return best;
}

function computeStopStatus(packages: DeliveryPackage[]): GroupedStop['status'] {
  const pending = packages.filter((p) => p.status === 'pending').length;
  const delivered = packages.filter((p) => p.status === 'delivered').length;
  const issue = packages.filter((p) => p.status === 'absent' || p.status === 'problem').length;

  if (pending === 0 && delivered > 0 && issue === 0) return 'completed';
  if (pending === 0 && issue > 0 && delivered === 0) return 'issue';
  if (delivered > 0 && (pending > 0 || issue > 0)) return 'partial';
  if (issue > 0 && pending > 0) return 'partial';
  return 'pending';
}

/**
 * Groups packages by exact normalized street + exact same house number (even across different buyers!).
 * Defaults to proximityRadiusMeters = 0 ("somente números iguais") so different house numbers
 * are NEVER merged unless the driver explicitly selects a proximity radius (> 0).
 */
export function groupPackagesIntoStops(
  packages: DeliveryPackage[],
  proximityRadiusMeters: number = 0
): GroupedStop[] {
  if (packages.length === 0) return [];

  const isPlaceholderStreet = (normStreet: string) =>
    !normStreet ||
    normStreet === 'endereco da planilha' ||
    normStreet === 'endereco capturado via apk' ||
    normStreet === 'endereco nao informado';

  const cleanCepDigits = (cep: string) => String(cep || '').replace(/\D/g, '').slice(0, 8);

  // Extract clean street + house number even if one package has the number embedded in street ("Rua X, 120" + "S/N")
  const extractStreetAndNumber = (pkg: DeliveryPackage): { normStreet: string; baseNum: string } => {
    let rawStreet = String(pkg.street || '').trim();
    let baseNum = extractBaseNumber(pkg.number);

    if ((!baseNum || baseNum === 's/n') && rawStreet) {
      const trailingMatch = rawStreet.match(/^(.*?)[,\s]+(?:n[º°o.]*\s*)?(\d{1,6})(?:\s*[-/].*)?$/i);
      if (trailingMatch && trailingMatch[1].trim().length >= 3) {
        rawStreet = trailingMatch[1].trim();
        baseNum = String(Number(trailingMatch[2]));
      }
    }

    return {
      normStreet: normalizeText(rawStreet),
      baseNum,
    };
  };

  interface TempCluster {
    packages: DeliveryPackage[];
    lat: number;
    lng: number;
    anchorLat: number;
    anchorLng: number;
    hasValidCoords: boolean;
    normalizedStreet: string;
    normalizedCity: string;
    normalizedNeighborhood: string;
    cep: string;
    numericHouseNum: number | null;
    isPlaceholder: boolean;
    isProximityGrouped: boolean;
    maxDist: number;
  }

  // Phase 1: Exact normalized address grouping (same street + exact same house number, guarded against different cities/neighborhoods or >250m GPS separation)
  const baseClusters: TempCluster[] = [];
  const exactBucketIndexByKey = new Map<string, number[]>();

  for (const pkg of packages) {
    const { normStreet, baseNum } = extractStreetAndNumber(pkg);
    const isSn = !baseNum || baseNum === 's/n' || baseNum === '0';
    const normCity = normalizeText(pkg.city);
    const normNeighborhood = normalizeText(pkg.neighborhood);
    const cep = cleanCepDigits(pkg.cep);
    const pkgValidCoords = hasValidGeoCoords(pkg);
    const placeholder = isPlaceholderStreet(normStreet);
    const parsedHouseNum = !isSn && /^\d+$/.test(baseNum) ? Number(baseNum) : null;

    let baseKey: string;
    if (placeholder) {
      baseKey = `placeholder|${pkg.id}`;
    } else if (isSn) {
      // Never blindly merge all S/N packages on a long street; require same complement or same buyer name
      const normComp = normalizeText(pkg.complement);
      const normBuyer = normalizeText(pkg.buyerName);
      baseKey = normComp
        ? `${normStreet}|sn|comp:${normComp}`
        : normBuyer
        ? `${normStreet}|sn|buyer:${normBuyer}`
        : `${normStreet}|sn|id:${pkg.id}`;
    } else {
      baseKey = `${normStreet}|${baseNum}`;
    }

    const candidateIndices = exactBucketIndexByKey.get(baseKey) || [];
    let matchedIdx = -1;

    for (const cIdx of candidateIndices) {
      const existing = baseClusters[cIdx];
      // Do not merge if cities explicitly conflict
      if (existing.normalizedCity && normCity && existing.normalizedCity !== normCity) {
        continue;
      }
      // Do not merge if neighborhoods explicitly conflict (e.g. same street name in two different bairros)
      if (
        existing.normalizedNeighborhood &&
        normNeighborhood &&
        existing.normalizedNeighborhood !== normNeighborhood
      ) {
        continue;
      }
      // Do not merge if CEPs are in completely different zones (first 5 digits differ)
      if (existing.cep.length >= 5 && cep.length >= 5 && existing.cep.slice(0, 5) !== cep.slice(0, 5)) {
        continue;
      }
      // Do not merge if both have real GPS coordinates that are clearly far apart (>250m)
      if (existing.hasValidCoords && pkgValidCoords) {
        const dist = haversineMeters({ lat: existing.lat, lng: existing.lng }, pkg);
        if (dist > 250) {
          continue;
        }
      }
      matchedIdx = cIdx;
      break;
    }

    if (matchedIdx >= 0) {
      const target = baseClusters[matchedIdx];
      target.packages.push(pkg);
      const validPkgs = target.packages.filter(hasValidGeoCoords);
      if (validPkgs.length > 0) {
        target.lat = validPkgs.reduce((s, p) => s + p.lat, 0) / validPkgs.length;
        target.lng = validPkgs.reduce((s, p) => s + p.lng, 0) / validPkgs.length;
        target.hasValidCoords = true;
      }
      if (!target.normalizedCity && normCity) target.normalizedCity = normCity;
      if (!target.normalizedNeighborhood && normNeighborhood) {
        target.normalizedNeighborhood = normNeighborhood;
      }
      if (!target.cep && cep) target.cep = cep;
    } else {
      const newIdx = baseClusters.length;
      baseClusters.push({
        packages: [pkg],
        lat: pkg.lat,
        lng: pkg.lng,
        anchorLat: pkg.lat,
        anchorLng: pkg.lng,
        hasValidCoords: pkgValidCoords,
        normalizedStreet: normStreet,
        normalizedCity: normCity,
        normalizedNeighborhood: normNeighborhood,
        cep,
        numericHouseNum: parsedHouseNum,
        isPlaceholder: placeholder,
        isProximityGrouped: false,
        maxDist: 0,
      });
      if (!exactBucketIndexByKey.has(baseKey)) {
        exactBucketIndexByKey.set(baseKey, [newIdx]);
      } else {
        exactBucketIndexByKey.get(baseKey)!.push(newIdx);
      }
    }
  }

  // Phase 2: Proximity clustering (when proximityRadiusMeters > 0)
  const finalClusters: TempCluster[] = [];
  const used = new Array(baseClusters.length).fill(false);

  for (let i = 0; i < baseClusters.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const seed: TempCluster = {
      ...baseClusters[i],
      packages: [...baseClusters[i].packages],
    };

    if (proximityRadiusMeters > 0 && !seed.isPlaceholder && seed.hasValidCoords) {
      for (let j = i + 1; j < baseClusters.length; j++) {
        if (used[j]) continue;
        const candidate = baseClusters[j];
        if (candidate.isPlaceholder || !candidate.hasValidCoords) continue;

        // Never proximity-merge across different cities
        if (
          seed.normalizedCity &&
          candidate.normalizedCity &&
          seed.normalizedCity !== candidate.normalizedCity
        ) {
          continue;
        }

        const distFromAnchor = haversineMeters(
          { lat: seed.anchorLat, lng: seed.anchorLng },
          { lat: candidate.lat, lng: candidate.lng }
        );
        const distFromCentroid = haversineMeters(
          { lat: seed.lat, lng: seed.lng },
          { lat: candidate.lat, lng: candidate.lng }
        );
        const effectiveDist = Math.max(distFromAnchor, distFromCentroid);

        const isSameStreet =
          Boolean(seed.normalizedStreet) &&
          seed.normalizedStreet === candidate.normalizedStreet;

        if (isSameStreet) {
          // Guard against street-centroid geocoding collisions (dist ~0m between far-apart numbers like nº 10 and nº 1500)
          if (
            distFromAnchor < 1 &&
            seed.numericHouseNum !== null &&
            candidate.numericHouseNum !== null &&
            Math.abs(seed.numericHouseNum - candidate.numericHouseNum) >
              Math.max(40, proximityRadiusMeters * 1.5)
          ) {
            continue;
          }
          if (effectiveDist > proximityRadiusMeters) continue;
        } else {
          // Different streets: only merge immediate corners/adjacent doors with real distinct GPS coordinates
          const crossStreetLimit = Math.min(28, proximityRadiusMeters * 0.55);
          if (distFromAnchor < 1 || effectiveDist > crossStreetLimit) continue;
        }

        used[j] = true;
        seed.packages.push(...candidate.packages);
        seed.isProximityGrouped = true;
        seed.maxDist = Math.max(seed.maxDist, Math.round(effectiveDist));
        const validPkgs = seed.packages.filter(hasValidGeoCoords);
        if (validPkgs.length > 0) {
          seed.lat = validPkgs.reduce((s, p) => s + p.lat, 0) / validPkgs.length;
          seed.lng = validPkgs.reduce((s, p) => s + p.lng, 0) / validPkgs.length;
        }
      }
    }

    finalClusters.push(seed);
  }

  return finalClusters.map((cluster, idx) => {
    // Group display numbers per street so multi-street proximity stops never put Street B's number onto Street A
    const streetGroups: Array<{ normStreet: string; displayStreet: string; numbers: string[] }> = [];
    const streetGroupMap = new Map<string, number>();

    for (const p of cluster.packages) {
      const norm = normalizeText(p.street);
      const rawStreet = (p.street || '').trim() || 'Endereço não informado';
      const baseNum = extractBaseNumber(p.number);
      const existingIdx = streetGroupMap.get(norm);
      if (existingIdx !== undefined) {
        if (baseNum && baseNum !== 's/n' && !streetGroups[existingIdx].numbers.includes(baseNum)) {
          streetGroups[existingIdx].numbers.push(baseNum);
        }
      } else {
        streetGroupMap.set(norm, streetGroups.length);
        streetGroups.push({
          normStreet: norm,
          displayStreet: rawStreet,
          numbers: baseNum && baseNum !== 's/n' ? [baseNum] : [],
        });
      }
    }

    const sortHouseNums = (nums: string[]) =>
      [...nums].sort((a, b) => {
        const na = Number(a);
        const nb = Number(b);
        if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
        return a.localeCompare(b);
      });

    const formattedStreetParts = streetGroups.map((sg) => {
      const sorted = sortHouseNums(sg.numbers);
      if (sorted.length > 0) return `${sg.displayStreet}, nº ${sorted.join(', ')}`;
      return cluster.isPlaceholder ? sg.displayStreet : `${sg.displayStreet}, S/N`;
    });

    const firstStreetNums = sortHouseNums(streetGroups[0]?.numbers || []);
    const first = cluster.packages[0];
    const cleanFirstNumber = (first.number || '').trim();
    const isSn = !cleanFirstNumber || /^s\/?n$/i.test(cleanFirstNumber);
    const numberRange =
      firstStreetNums.length > 1
        ? `nº ${firstStreetNums.join(', ')}`
        : firstStreetNums.length === 1
        ? `nº ${firstStreetNums[0]}`
        : !isSn
        ? `nº ${cleanFirstNumber}`
        : 'S/N';

    const primaryAddress = formattedStreetParts.join(' + ');

    const uniqueBuyers = new Set(
      cluster.packages.map((p) => normalizeText(p.buyerName)).filter(Boolean)
    );

    const stablePrimaryPkgId = [...cluster.packages]
      .map((p) => p.id)
      .sort()[0];

    return {
      id: `stop-${stablePrimaryPkgId}`,
      stopNumber: idx + 1,
      primaryAddress,
      street: first.street,
      normalizedStreet: normalizeText(first.street),
      numberRange,
      neighborhood: first.neighborhood,
      city: first.city,
      lat: cluster.lat,
      lng: cluster.lng,
      packages: cluster.packages,
      isMultiBuyer: uniqueBuyers.size > 1,
      isProximityGrouped: cluster.isProximityGrouped,
      proximityMeters: cluster.maxDist,
      status: computeStopStatus(cluster.packages),
      etaTime: '',
      legDistanceMeters: 0,
      legDurationSeconds: 0,
      primaryZone: getDominantZone(cluster.packages),
    };
  });
}

function estimateRoadMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  return haversineMeters(a, b) * 1.28;
}

function estimateDriveSeconds(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
  fromStreet: string,
  toStreet: string
): number {
  const straightMeters = haversineMeters(a, b);
  if (straightMeters < 15) return 20;
  const roadMeters = straightMeters * 1.28;
  // Adaptive urban speed: short inner-block hops average ~19 km/h, medium hops ~25 km/h, arterial links ~33 km/h
  const speedKmh =
    roadMeters < 350 ? 19 : roadMeters < 1600 ? 25 : 33;
  const baseDriveSec = (roadMeters / 1000 / speedKmh) * 3600;
  // Switching to a different street typically incurs a turn / traffic-light delay (~20s)
  const isSameStreet =
    Boolean(fromStreet) && Boolean(toStreet) && fromStreet === toStreet && straightMeters < 750;
  const turnPenaltySec = isSameStreet ? 0 : straightMeters > 90 ? 20 : 8;
  return baseDriveSec + turnPenaltySec;
}

function parseNumericHouseNumber(numberRange: string): number | null {
  const m = String(numberRange || '').match(/\d+/);
  if (!m) return null;
  const val = Number(m[0]);
  return Number.isFinite(val) ? val : null;
}

function vectorAngleTurnPenalty(
  prev: { lat: number; lng: number } | null,
  curr: { lat: number; lng: number },
  next: { lat: number; lng: number }
): number {
  if (!prev) return 0;
  const v1x = curr.lng - prev.lng;
  const v1y = curr.lat - prev.lat;
  const v2x = next.lng - curr.lng;
  const v2y = next.lat - curr.lat;
  const mag1 = Math.hypot(v1x, v1y);
  const mag2 = Math.hypot(v2x, v2y);
  if (mag1 < 1e-6 || mag2 < 1e-6) return 0;
  const cosTheta = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (mag1 * mag2)));
  // Penalize sharp >120 deg reversals (U-turns / zigzags)
  if (cosTheta < -0.5) return 28 * (-cosTheta - 0.4);
  return 0;
}

let cachedTspGeometrySig = '';
let cachedTspOrderedIds: string[] = [];

/**
 * Time-first Open-TSP optimizer:
 * Minimizes total driving time, intersection turns, U-turns, and street zigzags using
 * multi-heuristic construction (Time-Nearest, Polar-Corridor, Street-Grouped),
 * 2-opt, Or-opt (1 and 2-stop relocations), and monotonic house-number sweeping.
 */
export function optimizeStopsLocally(
  stops: GroupedStop[],
  startPoint: { lat: number; lng: number },
  startTimeDate: Date = new Date(),
  forcedFirstStopId?: string | null
): { stops: GroupedStop[]; summary: RouteOptimizationSummary } {
  const totalPackages = stops.reduce((s, st) => s + st.packages.length, 0);
  if (stops.length === 0) {
    return {
      stops: [],
      summary: {
        totalPackages: 0,
        totalStops: 0,
        stopsSavedByGrouping: 0,
        totalDistanceMeters: 0,
        totalDurationSeconds: 0,
        timeSavedMinutes: 0,
        distanceSavedKm: 0,
        usedGoogleTraffic: false,
      },
    };
  }

  // Baseline unoptimized distance & driving time in original stop sequence
  let rawDistance = 0;
  let rawDriveSeconds = 0;
  let prevRaw: { lat: number; lng: number } = startPoint;
  let prevRawStreet = '';
  for (const st of stops) {
    rawDistance += estimateRoadMeters(prevRaw, st);
    rawDriveSeconds += estimateDriveSeconds(prevRaw, st, prevRawStreet, st.normalizedStreet);
    prevRaw = st;
    prevRawStreet = st.normalizedStreet;
  }

  // Fast O(N) geometry cache check: if only package status, phone, WhatsApp timestamp, or vehicle zone changed,
  // reuse the exact optimized stop sequence immediately (<0.1ms) without re-running TSP heuristics.
  const geometrySig = `${startPoint.lat.toFixed(5)},${startPoint.lng.toFixed(5)}|${forcedFirstStopId ?? ''}|${stops
    .map((s) => `${s.id}:${s.lat.toFixed(5)},${s.lng.toFixed(5)}:${s.normalizedStreet}:${s.numberRange}`)
    .join(';')}`;

  let winningOrder: GroupedStop[] | null = null;
  if (geometrySig === cachedTspGeometrySig && cachedTspOrderedIds.length === stops.length) {
    const byId = new Map<string, GroupedStop>();
    for (const s of stops) byId.set(s.id, s);
    const reconstructed: GroupedStop[] = [];
    for (const id of cachedTspOrderedIds) {
      const found = byId.get(id);
      if (!found) break;
      reconstructed.push(found);
    }
    if (reconstructed.length === stops.length) {
      winningOrder = reconstructed;
    }
  }

  if (!winningOrder) {
    let fixedFirstStop: GroupedStop | null = null;
    const freeStops = [...stops];
    if (forcedFirstStopId) {
      const idx = freeStops.findIndex((s) => s.id === forcedFirstStopId);
      if (idx >= 0) {
        fixedFirstStop = freeStops.splice(idx, 1)[0];
      }
    }

    const lockedFirst = Boolean(fixedFirstStop);
    const startSwapIdx = lockedFirst ? 1 : 0;

    const routeTimeCost = (arr: GroupedStop[]): number => {
      let total = 0;
      let prevPos: { lat: number; lng: number } = startPoint;
      let prevPrevPos: { lat: number; lng: number } | null = null;
      let prevStreet = '';
      for (const st of arr) {
        total += estimateDriveSeconds(prevPos, st, prevStreet, st.normalizedStreet);
        total += vectorAngleTurnPenalty(prevPrevPos, prevPos, st);
        prevPrevPos = prevPos;
        prevPos = st;
        prevStreet = st.normalizedStreet;
      }
      return total;
    };

    // Orient contiguous runs of same-street stops by ascending/descending house number when beneficial
    const orientSameStreetRuns = (arr: GroupedStop[]): GroupedStop[] => {
      if (arr.length < 3) return arr;
      const out = [...arr];
      let idx = startSwapIdx;
      while (idx < out.length) {
        const street = out[idx].normalizedStreet;
        let end = idx + 1;
        while (street && end < out.length && out[end].normalizedStreet === street) {
          end++;
        }
        if (end - idx >= 2 && street) {
          const segment = out.slice(idx, end);
          const withNum = segment.filter((s) => parseNumericHouseNumber(s.numberRange) !== null);
          if (withNum.length === segment.length) {
            const asc = [...segment].sort(
              (a, b) =>
                (parseNumericHouseNumber(a.numberRange) ?? 0) -
                (parseNumericHouseNumber(b.numberRange) ?? 0)
            );
            const desc = [...asc].reverse();
            const candAsc = [...out.slice(0, idx), ...asc, ...out.slice(end)];
            const candDesc = [...out.slice(0, idx), ...desc, ...out.slice(end)];
            const curCost = routeTimeCost(out);
            const ascCost = routeTimeCost(candAsc);
            const descCost = routeTimeCost(candDesc);
            if (ascCost < curCost && ascCost <= descCost) {
              out.splice(0, out.length, ...candAsc);
            } else if (descCost < curCost) {
              out.splice(0, out.length, ...candDesc);
            }
          }
        }
        idx = end;
      }
      return out;
    };

    // Fast time-budgeted 2-opt + Or-opt(1,2) so large routes (50-300+ stops) never freeze the UI
    const refineRoute = (initial: GroupedStop[]): GroupedStop[] => {
      const best = [...initial];
      const n = best.length;
      if (n <= 2) return best;

      const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
      const deadline = nowMs() + 24;

      // Exact local cost over slice [fromIdx..toIdx] with zero array allocation
      const localWindowCost = (arr: GroupedStop[], fromIdx: number, toIdx: number): number => {
        const start = Math.max(0, fromIdx);
        const end = Math.min(arr.length - 1, toIdx);
        let total = 0;
        let prevPos: { lat: number; lng: number } = start === 0 ? startPoint : arr[start - 1];
        let prevPrevPos: { lat: number; lng: number } | null =
          start === 0 ? null : start === 1 ? startPoint : arr[start - 2];
        let prevStreet = start === 0 ? '' : arr[start - 1].normalizedStreet;
        for (let k = start; k <= end; k++) {
          const st = arr[k];
          total += estimateDriveSeconds(prevPos, st, prevStreet, st.normalizedStreet);
          total += vectorAngleTurnPenalty(prevPrevPos, prevPos, st);
          prevPrevPos = prevPos;
          prevPos = st;
          prevStreet = st.normalizedStreet;
        }
        return total;
      };

      const reverseInPlace = (arr: GroupedStop[], left: number, right: number) => {
        let l = left;
        let r = right;
        while (l < r) {
          const tmp = arr[l];
          arr[l] = arr[r];
          arr[r] = tmp;
          l++;
          r--;
        }
      };

      const max2OptPasses = n > 80 ? 1 : n > 45 ? 2 : 4;
      const windowSpan = n > 80 ? 8 : n > 45 ? 10 : 16;

      for (let pass = 0; pass < max2OptPasses; pass++) {
        let passImproved = false;
        if (nowMs() > deadline) break;

        // 1. In-place window-bounded 2-opt segment reversals (zero full-array clones)
        for (let i = startSwapIdx; i < n - 1; i++) {
          if ((i & 7) === 0 && nowMs() > deadline) break;
          const jMax = Math.min(n - 1, i + windowSpan);
          for (let j = i + 1; j <= jMax; j++) {
            const winStart = Math.max(0, i - 1);
            const winEnd = Math.min(n - 1, j + 2);
            const beforeCost = localWindowCost(best, winStart, winEnd);
            reverseInPlace(best, i, j);
            const afterCost = localWindowCost(best, winStart, winEnd);
            if (afterCost + 1.5 < beforeCost) {
              passImproved = true;
            } else {
              // Revert in place
              reverseInPlace(best, i, j);
            }
          }
        }

        // 2. Window-bounded Or-opt relocations only on smaller routes (n <= 60) within time budget
        if (n <= 60 && nowMs() <= deadline) {
          let bestCost = routeTimeCost(best);
          for (const segLen of [1, 2]) {
            if (n <= segLen + 1 || nowMs() > deadline) continue;
            for (let i = startSwapIdx; i <= n - segLen; i++) {
              if (nowMs() > deadline) break;
              const segment = best.slice(i, i + segLen);
              const remaining = [...best.slice(0, i), ...best.slice(i + segLen)];
              const posMin = Math.max(startSwapIdx, i - windowSpan);
              const posMax = Math.min(remaining.length, i + windowSpan);
              for (let insertPos = posMin; insertPos <= posMax; insertPos++) {
                if (insertPos === i) continue;
                const candidate = [
                  ...remaining.slice(0, insertPos),
                  ...segment,
                  ...remaining.slice(insertPos),
                ];
                const candCost = routeTimeCost(candidate);
                if (candCost + 1.5 < bestCost) {
                  best.splice(0, best.length, ...candidate);
                  bestCost = candCost;
                  passImproved = true;
                  break;
                }
              }
            }
          }
        }

        if (!passImproved) break;
      }

      return orientSameStreetRuns(best);
    };

    // Heuristic 1: Time-aware Nearest Neighbor from a given starting position
    const buildNearestTimeCandidate = (seedFirst?: GroupedStop): GroupedStop[] => {
      const firstLock = fixedFirstStop ?? seedFirst ?? null;
      const remaining = freeStops.filter((s) => !firstLock || s.id !== firstLock.id);
      const ordered: GroupedStop[] = firstLock ? [firstLock] : [];
      let currentPos: { lat: number; lng: number } = firstLock ?? startPoint;
      let prevPos: { lat: number; lng: number } | null = firstLock ? startPoint : null;
      let currentStreet = firstLock?.normalizedStreet ?? '';

      while (remaining.length > 0) {
        let bestIdx = 0;
        let bestScore = Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const cand = remaining[i];
          const driveSec = estimateDriveSeconds(currentPos, cand, currentStreet, cand.normalizedStreet);
          const turnSec = vectorAngleTurnPenalty(prevPos, currentPos, cand);
          const sameStreetBonus =
            currentStreet && cand.normalizedStreet === currentStreet && haversineMeters(currentPos, cand) < 550
              ? 0.78
              : 1.0;
          const score = (driveSec + turnSec) * sameStreetBonus;
          if (score < bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        }
        const chosen = remaining.splice(bestIdx, 1)[0];
        ordered.push(chosen);
        prevPos = currentPos;
        currentPos = { lat: chosen.lat, lng: chosen.lng };
        currentStreet = chosen.normalizedStreet;
      }
      return ordered;
    };

    // Heuristic 2: Polar sweep around route centroid
    const buildPolarSweepCandidates = (): GroupedStop[][] => {
      if (freeStops.length < 3) return [];
      const anchor = fixedFirstStop ?? startPoint;
      const centroidLat = freeStops.reduce((s, p) => s + p.lat, 0) / freeStops.length;
      const centroidLng = freeStops.reduce((s, p) => s + p.lng, 0) / freeStops.length;
      const anchorAngle = Math.atan2(anchor.lat - centroidLat, anchor.lng - centroidLng);

      const withAngles = freeStops.map((s) => {
        let delta = Math.atan2(s.lat - centroidLat, s.lng - centroidLng) - anchorAngle;
        while (delta < 0) delta += Math.PI * 2;
        return { stop: s, delta };
      });

      const cw = [...withAngles].sort((a, b) => a.delta - b.delta).map((x) => x.stop);
      const ccw = [...cw].reverse();

      return [
        fixedFirstStop ? [fixedFirstStop, ...cw] : cw,
        fixedFirstStop ? [fixedFirstStop, ...ccw] : ccw,
      ];
    };

    // Heuristic 3: Street-clustered greedy sequence
    const buildStreetGroupedCandidate = (): GroupedStop[] => {
      const remaining = [...freeStops];
      const ordered: GroupedStop[] = fixedFirstStop ? [fixedFirstStop] : [];
      let currentPos: { lat: number; lng: number } = fixedFirstStop ?? startPoint;

      while (remaining.length > 0) {
        let nearestIdx = 0;
        let nearestDist = Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const d = haversineMeters(currentPos, remaining[i]);
          if (d < nearestDist) {
            nearestDist = d;
            nearestIdx = i;
          }
        }
        const seed = remaining.splice(nearestIdx, 1)[0];
        const sameStreetBatch: GroupedStop[] = [seed];
        if (seed.normalizedStreet) {
          for (let i = remaining.length - 1; i >= 0; i--) {
            if (
              remaining[i].normalizedStreet === seed.normalizedStreet &&
              haversineMeters(seed, remaining[i]) < 900
            ) {
              sameStreetBatch.push(remaining.splice(i, 1)[0]);
            }
          }
        }
        while (sameStreetBatch.length > 0) {
          let bIdx = 0;
          let bDist = Infinity;
          for (let j = 0; j < sameStreetBatch.length; j++) {
            const d = haversineMeters(currentPos, sameStreetBatch[j]);
            if (d < bDist) {
              bDist = d;
              bIdx = j;
            }
          }
          const chosen = sameStreetBatch.splice(bIdx, 1)[0];
          ordered.push(chosen);
          currentPos = { lat: chosen.lat, lng: chosen.lng };
        }
      }
      return ordered;
    };

    // Heuristic 4: Extreme peripheral starts (North/South/East/West boundary stops) for Open-TSP
    const buildPeripheralStartCandidates = (): GroupedStop[][] => {
      if (fixedFirstStop || freeStops.length < 4) return [];
      let north = freeStops[0];
      let south = freeStops[0];
      let east = freeStops[0];
      let west = freeStops[0];
      for (const s of freeStops) {
        if (s.lat > north.lat) north = s;
        if (s.lat < south.lat) south = s;
        if (s.lng > east.lng) east = s;
        if (s.lng < west.lng) west = s;
      }
      const seeds = Array.from(new Set([north, south, east, west]));
      return seeds.map((seed) => buildNearestTimeCandidate(seed));
    };

    const rawCandidates: GroupedStop[][] = [
      buildNearestTimeCandidate(),
      buildStreetGroupedCandidate(),
      ...buildPolarSweepCandidates(),
      ...buildPeripheralStartCandidates(),
    ];

    // Refine only the best candidate on large routes (>45 stops) so optimization stays fast and never blocks UI
    const maxCandidatesToRefine = stops.length > 45 ? 1 : 2;
    const rankedRaw = rawCandidates
      .map((cand) => ({ cand, cost: routeTimeCost(cand) }))
      .sort((a, b) => a.cost - b.cost)
      .slice(0, maxCandidatesToRefine);

    winningOrder = refineRoute(rankedRaw[0].cand);
    let winningCost = routeTimeCost(winningOrder);

    for (let c = 1; c < rankedRaw.length; c++) {
      const refined = refineRoute(rankedRaw[c].cand);
      const cost = routeTimeCost(refined);
      if (cost < winningCost) {
        winningCost = cost;
        winningOrder = refined;
      }
    }

    cachedTspGeometrySig = geometrySig;
    cachedTspOrderedIds = winningOrder.map((s) => s.id);
  }

  // Compute legs, ETAs, and real travel-time reduction
  let cumulativeSeconds = 0;
  let totalDriveSeconds = 0;
  let totalDistanceMeters = 0;
  let prev: { lat: number; lng: number } = startPoint;
  let prevStreet = '';

  const enriched = winningOrder.map((stop, idx) => {
    const legDist = Math.round(estimateRoadMeters(prev, stop));
    const driveSeconds = Math.max(
      45,
      Math.round(estimateDriveSeconds(prev, stop, prevStreet, stop.normalizedStreet))
    );
    const serviceSeconds = 110 + Math.max(0, stop.packages.length - 1) * 30;

    totalDistanceMeters += legDist;
    totalDriveSeconds += driveSeconds;
    cumulativeSeconds += driveSeconds;

    const arrival = new Date(startTimeDate.getTime() + cumulativeSeconds * 1000);
    const etaTime = arrival.toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });

    cumulativeSeconds += serviceSeconds;
    prev = { lat: stop.lat, lng: stop.lng };
    prevStreet = stop.normalizedStreet;

    return {
      ...stop,
      stopNumber: idx + 1,
      etaTime,
      legDistanceMeters: legDist,
      legDurationSeconds: driveSeconds,
    };
  });

  const stopsSavedByGrouping = Math.max(0, totalPackages - enriched.length);
  const distanceSavedMeters = Math.max(0, rawDistance - totalDistanceMeters);
  const driveSecondsSaved = Math.max(0, rawDriveSeconds - totalDriveSeconds);
  const timeSavedMinutes = Math.max(
    1,
    Math.round(stopsSavedByGrouping * 3.5 + driveSecondsSaved / 60)
  );

  return {
    stops: enriched,
    summary: {
      totalPackages,
      totalStops: enriched.length,
      stopsSavedByGrouping,
      totalDistanceMeters,
      totalDurationSeconds: cumulativeSeconds,
      timeSavedMinutes,
      distanceSavedKm: Number((distanceSavedMeters / 1000).toFixed(1)),
      usedGoogleTraffic: false,
    },
  };
}

export function applyGoogleRoutesResult(
  orderedStops: GroupedStop[],
  googleRoute: {
    distanceMeters?: number;
    duration?: string;
    polyline?: { encodedPolyline?: string };
    optimizedIntermediateWaypointIndex?: number[];
    legs?: Array<{ distanceMeters?: number; duration?: string }>;
  },
  baseSummary: RouteOptimizationSummary,
  startTimeDate: Date = new Date()
): { stops: GroupedStop[]; summary: RouteOptimizationSummary } {
  const parseDurationSec = (dur?: string) => {
    if (!dur) return 150;
    const match = dur.match(/(\d+)/);
    return match ? Number(match[1]) : 150;
  };

  let reordered = [...orderedStops];
  if (
    googleRoute.optimizedIntermediateWaypointIndex &&
    googleRoute.optimizedIntermediateWaypointIndex.length > 0 &&
    orderedStops.length > 2
  ) {
    const intermediateCount = orderedStops.length - 1;
    const intermediates = orderedStops.slice(0, intermediateCount);
    const lastStop = orderedStops[orderedStops.length - 1];
    const validIndices = googleRoute.optimizedIntermediateWaypointIndex.filter(
      (i) => i >= 0 && i < intermediates.length
    );
    if (validIndices.length === intermediates.length) {
      reordered = [...validIndices.map((i) => intermediates[i]), lastStop];
    }
  }

  let cumulativeSeconds = 0;
  const enriched = reordered.map((stop, idx) => {
    const leg = googleRoute.legs?.[idx];
    const legDist = leg?.distanceMeters ?? stop.legDistanceMeters;
    const legDur = parseDurationSec(leg?.duration) || stop.legDurationSeconds;

    cumulativeSeconds += legDur;
    const arrival = new Date(startTimeDate.getTime() + cumulativeSeconds * 1000);
    const etaTime = arrival.toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
    cumulativeSeconds += 110 + Math.max(0, stop.packages.length - 1) * 30;

    return {
      ...stop,
      stopNumber: idx + 1,
      legDistanceMeters: legDist,
      legDurationSeconds: legDur,
      etaTime,
    };
  });

  const totalDistanceMeters = googleRoute.distanceMeters ?? baseSummary.totalDistanceMeters;
  const totalDurationSeconds = cumulativeSeconds;
  const prevDurationSec = baseSummary.totalDurationSeconds || totalDurationSeconds;
  const extraTrafficSavedMin = Math.max(
    0,
    Math.round((prevDurationSec - totalDurationSeconds) / 60)
  );

  return {
    stops: enriched,
    summary: {
      ...baseSummary,
      totalDistanceMeters,
      totalDurationSeconds,
      timeSavedMinutes: Math.max(
        baseSummary.timeSavedMinutes,
        baseSummary.timeSavedMinutes + extraTrafficSavedMin
      ),
      encodedPolyline: googleRoute.polyline?.encodedPolyline,
      usedGoogleTraffic: true,
    },
  };
}

/**
 * Decode Google encoded polyline string into LatLngLiteral[]
 */
export function decodePolyline(encoded: string): Array<{ lat: number; lng: number }> {
  const points: Array<{ lat: number; lng: number }> = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    result = 0;
    shift = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatDuration(seconds: number): string {
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}min`;
}
