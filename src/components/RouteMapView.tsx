import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  Map as GoogleMap,
  AdvancedMarker,
  InfoWindow,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { Navigation, Layers, LocateFixed, Crosshair, Flag, RotateCcw, Plus, Minus } from 'lucide-react';
import { GroupedStop, VehicleZoneConfig } from '../types/logistics';
import { decodePolyline, formatDistance, formatDuration } from '../utils/groupingAndRouting';

function isUsableMapsKey(key: string): boolean {
  const k = String(key || '').trim();
  if (!k || k.length < 16) return false;
  if (/^(MY_|YOUR_|PLACEHOLDER|REPLACE_|INSERT_|TEST_|DEMO_KEY)/i.test(k)) return false;
  return true;
}

interface RouteMapViewProps {
  apiKey: string;
  origin: { lat: number; lng: number; label: string };
  showOriginMarker?: boolean;
  isCustomOrigin?: boolean;
  pickingStartMode?: boolean;
  estimatedTimeLabel?: string;
  stops: GroupedStop[];
  activeStopId: string | null;
  zones: VehicleZoneConfig[];
  encodedPolyline?: string;
  onSelectStop: (stopId: string) => void;
  onTogglePickingStart?: () => void;
  onPickStartLocation?: (latLng: { lat: number; lng: number }) => void;
  onPickStartStop?: (stopId: string) => void;
  onResetOrigin?: () => void;
  onRouteMetricsFromSdk?: (distanceMeters: number, durationSeconds: number) => void;
  onQuotaExceeded?: () => void;
}

/**
 * Compute subtle display-only offsets (~9m) when two distinct stops share nearly identical coordinates
 * so pins never hide completely behind one another on the map.
 */
function computeDistributedDisplayCoords(
  stops: GroupedStop[]
): Record<string, { lat: number; lng: number }> {
  const result: Record<string, { lat: number; lng: number }> = {};
  const buckets: Record<string, GroupedStop[]> = {};

  for (const s of stops) {
    // ~11m grid key
    const key = `${Math.round(s.lat * 10000)}_${Math.round(s.lng * 10000)}`;
    if (!buckets[key]) buckets[key] = [];
    buckets[key].push(s);
  }

  for (const group of Object.values(buckets)) {
    if (group.length === 1) {
      result[group[0].id] = { lat: group[0].lat, lng: group[0].lng };
    } else {
      const radius = 0.0001; // ~11m visual spread
      group.forEach((s, idx) => {
        const angle = (idx / group.length) * Math.PI * 2;
        result[s.id] = {
          lat: s.lat + Math.cos(angle) * radius,
          lng: s.lng + Math.sin(angle) * radius,
        };
      });
    }
  }

  return result;
}

function RoutePolylineOverlay({
  origin,
  showOriginMarker,
  stops,
  encodedPolyline,
  activeStopId,
  onRouteMetricsFromSdk,
  onQuotaExceeded,
}: {
  origin: { lat: number; lng: number };
  showOriginMarker: boolean;
  stops: GroupedStop[];
  encodedPolyline?: string;
  activeStopId: string | null;
  onRouteMetricsFromSdk?: (distanceMeters: number, durationSeconds: number) => void;
  onQuotaExceeded?: () => void;
}) {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const lastBoundsSignatureRef = useRef<string>('');

  // Stable geometry signature so delivering a single stop doesn't re-trigger full route fitBounds or API call
  const routeGeometrySignature = useMemo(() => {
    const coordStr = stops
      .map((s) => `${s.stopNumber}:${s.lat.toFixed(5)},${s.lng.toFixed(5)}`)
      .join('|');
    return `${showOriginMarker ? `${origin.lat.toFixed(4)},${origin.lng.toFixed(4)}` : 'no-origin'}|${
      encodedPolyline || ''
    }|${coordStr}`;
  }, [origin.lat, origin.lng, showOriginMarker, stops, encodedPolyline]);

  useEffect(() => {
    if (!map) return;

    // Cleanup old polylines
    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];

    if (stops.length === 0) return;

    const shouldFitBounds = lastBoundsSignatureRef.current !== routeGeometrySignature;
    const fitAll = () => {
      if (!shouldFitBounds) return;
      const bounds = new google.maps.LatLngBounds();
      if (showOriginMarker) bounds.extend(origin);
      stops.forEach((s) => bounds.extend({ lat: s.lat, lng: s.lng }));
      map.fitBounds(bounds, { top: 56, right: 44, bottom: 56, left: 44 });
      lastBoundsSignatureRef.current = routeGeometrySignature;
    };

    const drawCasedPolyline = (path: Array<{ lat: number; lng: number }>, dashed = false) => {
      const casing = new google.maps.Polyline({
        path,
        geodesic: true,
        strokeColor: '#FFFFFF',
        strokeOpacity: 0.92,
        strokeWeight: 8,
        zIndex: 1,
        map,
      });
      const main = new google.maps.Polyline({
        path,
        geodesic: true,
        strokeColor: '#1D4ED8',
        strokeOpacity: dashed ? 0.78 : 0.95,
        strokeWeight: 5,
        zIndex: 2,
        map,
      });
      polylinesRef.current = [casing, main];
    };

    // 1. Real Google Routes API encodedPolyline from /api/routes/optimize
    if (encodedPolyline) {
      const decoded = decodePolyline(encodedPolyline);
      if (decoded.length > 1) {
        drawCasedPolyline(decoded, false);
        fitAll();
        return;
      }
    }

    const drawFallbackLine = () => {
      const path = showOriginMarker
        ? [origin, ...stops.map((s) => ({ lat: s.lat, lng: s.lng }))]
        : stops.map((s) => ({ lat: s.lat, lng: s.lng }));
      if (path.length > 1) {
        drawCasedPolyline(path, true);
      }
      fitAll();
    };

    // 2. Try modern JS SDK Route.computeRoutes (bypassing CORS)
    const routePoints = stops;
    if (routesLib && routePoints.length >= 1 && routePoints.length <= 25) {
      const startPt = showOriginMarker ? origin : routePoints[0];
      const targetStops = showOriginMarker ? routePoints : routePoints.slice(1);

      if (targetStops.length === 0) {
        fitAll();
        return;
      }

      const destination = targetStops[targetStops.length - 1];
      const intermediates = targetStops.slice(0, -1).map((s) => ({
        location: { lat: s.lat, lng: s.lng },
      }));

      const RouteClass = (routesLib as unknown as {
        Route?: {
          computeRoutes?: (req: Record<string, unknown>) => Promise<{
            routes?: Array<{
              createPolylines?: () => google.maps.Polyline[];
              distanceMeters?: number;
              durationMillis?: number;
              viewport?: google.maps.LatLngBounds;
            }>;
          }>;
        };
      }).Route;

      let cancelled = false;

      if (RouteClass?.computeRoutes) {
        RouteClass.computeRoutes({
          origin: { lat: startPt.lat, lng: startPt.lng },
          destination: { lat: destination.lat, lng: destination.lng },
          intermediates: intermediates.length > 0 ? intermediates : undefined,
          travelMode: 'DRIVING',
          fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
        })
          .then((res) => {
            if (cancelled) return;
            const primary = res?.routes?.[0];
            if (!primary) {
              drawFallbackLine();
              return;
            }
            if (primary.createPolylines) {
              const lines = primary.createPolylines();
              const created: google.maps.Polyline[] = [];
              lines.forEach((pl) => {
                const path = pl.getPath();
                const halo = new google.maps.Polyline({
                  path,
                  strokeColor: '#FFFFFF',
                  strokeOpacity: 0.9,
                  strokeWeight: 8,
                  zIndex: 1,
                  map,
                });
                pl.setOptions({
                  strokeColor: '#1D4ED8',
                  strokeOpacity: 0.95,
                  strokeWeight: 5,
                  zIndex: 2,
                });
                pl.setMap(map);
                created.push(halo, pl);
              });
              polylinesRef.current = created;
            } else {
              drawFallbackLine();
            }

            if (shouldFitBounds) {
              if (primary.viewport) {
                map.fitBounds(primary.viewport, { top: 56, right: 44, bottom: 56, left: 44 });
                lastBoundsSignatureRef.current = routeGeometrySignature;
              } else {
                fitAll();
              }
            }

            if (
              onRouteMetricsFromSdk &&
              typeof primary.distanceMeters === 'number' &&
              typeof primary.durationMillis === 'number'
            ) {
              onRouteMetricsFromSdk(
                primary.distanceMeters,
                Math.round(primary.durationMillis / 1000)
              );
            }
          })
          .catch((err: unknown) => {
            if (cancelled) return;
            const msg = String(err || '');
            if (
              msg.includes('RESOURCE_EXHAUSTED') ||
              msg.includes('OVER_QUERY_LIMIT') ||
              msg.includes('429')
            ) {
              onQuotaExceeded?.();
            }
            drawFallbackLine();
          });

        return () => {
          cancelled = true;
          polylinesRef.current.forEach((p) => p.setMap(null));
          polylinesRef.current = [];
        };
      }
    }

    drawFallbackLine();

    return () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, routesLib, routeGeometrySignature]);

  // Smooth pan to active stop when user selects one from the scrollable orders list
  const prevActiveRef = useRef<string | null>(null);
  useEffect(() => {
    if (!map || !activeStopId || activeStopId === prevActiveRef.current) return;
    prevActiveRef.current = activeStopId;
    const found = stops.find((s) => s.id === activeStopId);
    if (found) {
      map.panTo({ lat: found.lat, lng: found.lng });
    }
  }, [map, activeStopId, stops]);

  return null;
}

function TrafficLayerControl({ enabled }: { enabled: boolean }) {
  const map = useMap();
  useEffect(() => {
    if (!map || !enabled || typeof google === 'undefined' || !google.maps?.TrafficLayer) return;
    const layer = new google.maps.TrafficLayer();
    layer.setMap(map);
    return () => {
      layer.setMap(null);
    };
  }, [map, enabled]);
  return null;
}

function MapCameraControls({
  origin,
  showOriginMarker,
  stops,
  activeStop,
  liveGps,
  locatingGps,
  onLocateHighAccuracyGps,
}: {
  origin: { lat: number; lng: number };
  showOriginMarker: boolean;
  stops: GroupedStop[];
  activeStop: GroupedStop | null;
  liveGps: { lat: number; lng: number; accuracy: number } | null;
  locatingGps: boolean;
  onLocateHighAccuracyGps: (mapInstance: google.maps.Map | null) => void;
}) {
  const map = useMap();

  const handleFitAll = () => {
    if (!map || typeof google === 'undefined') return;
    const bounds = new google.maps.LatLngBounds();
    if (showOriginMarker) bounds.extend(origin);
    if (liveGps) bounds.extend({ lat: liveGps.lat, lng: liveGps.lng });
    stops.forEach((s) => bounds.extend({ lat: s.lat, lng: s.lng }));
    if (stops.length > 0 || showOriginMarker || liveGps) {
      map.fitBounds(bounds, { top: 56, right: 44, bottom: 56, left: 44 });
    }
  };

  const handleFocusActive = () => {
    if (!map || !activeStop) return;
    map.panTo({ lat: activeStop.lat, lng: activeStop.lng });
    const currentZoom = map.getZoom() ?? 14;
    if (currentZoom < 16) {
      map.setZoom(16);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => onLocateHighAccuracyGps(map)}
        className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border shadow-sm transition-colors cursor-pointer whitespace-nowrap ${
          liveGps
            ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
            : 'bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
        }`}
        title="Obter geolocalização GPS de alta precisão em tempo real"
      >
        <Navigation className={`w-3.5 h-3.5 ${locatingGps ? 'animate-spin' : ''}`} />
        <span>
          {locatingGps
            ? 'Buscando GPS...'
            : liveGps
            ? `GPS ±${Math.max(1, Math.round(liveGps.accuracy))}m`
            : 'Meu GPS Exato'}
        </span>
      </button>
      {activeStop && (
        <button
          type="button"
          onClick={handleFocusActive}
          className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-lg shadow-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
          title={`Centralizar na parada #${activeStop.stopNumber}`}
        >
          <Crosshair className="w-3.5 h-3.5 text-blue-600" />
          <span>Parada #{activeStop.stopNumber}</span>
        </button>
      )}
      <button
        type="button"
        onClick={handleFitAll}
        className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-lg shadow-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
        title="Ver todos os pedidos distribuídos no mapa"
      >
        <LocateFixed className="w-3.5 h-3.5" />
        <span>Ver todos</span>
      </button>
    </>
  );
}

export const RouteMapView: React.FC<RouteMapViewProps> = React.memo(({
  apiKey,
  origin,
  showOriginMarker = false,
  isCustomOrigin = false,
  pickingStartMode = false,
  stops,
  activeStopId,
  zones,
  encodedPolyline,
  onSelectStop,
  onTogglePickingStart,
  onPickStartLocation,
  onPickStartStop,
  onResetOrigin,
  onRouteMetricsFromSdk,
  onQuotaExceeded,
}) => {
  const [selectedInfoStopId, setSelectedInfoStopId] = useState<string | null>(null);
  const [showTraffic, setShowTraffic] = useState(true);
  const [liveGps, setLiveGps] = useState<{ lat: number; lng: number; accuracy: number } | null>(
    null
  );
  const [locatingGps, setLocatingGps] = useState(false);
  const [mapInvalidKey, setMapInvalidKey] = useState(false);
  const gpsWatchIdRef = useRef<number | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const prevFbStopsSigRef = useRef<string>('');
  const prevFbActiveIdRef = useRef<string | null>(null);

  // Fallback map viewport state (used cleanly if Google Maps key is unavailable or rejected)
  const [fbZoom, setFbZoom] = useState<number>(14);
  const [fbCenter, setFbCenter] = useState<{ lat: number; lng: number }>({
    lat: origin.lat,
    lng: origin.lng,
  });
  const [fbViewportSize, setFbViewportSize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 300,
  });
  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    startLat: number;
    startLng: number;
  }>({ active: false, startX: 0, startY: 0, startLat: origin.lat, startLng: origin.lng });

  useEffect(() => {
    const onInvalidKey = () => setMapInvalidKey(true);
    window.addEventListener('gmp-invalid-key', onInvalidKey);
    return () => {
      window.removeEventListener('gmp-invalid-key', onInvalidKey);
      if (gpsWatchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(gpsWatchIdRef.current);
      }
    };
  }, []);

  // Check for Google Maps SDK inline error DOM (.gm-err-container) without a continuous subtree MutationObserver
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || mapInvalidKey || !isUsableMapsKey(apiKey)) return;
    const checkErr = () => {
      const errNode = el.querySelector('.gm-err-container, .gm-err-message');
      if (errNode) {
        const txt = errNode.textContent || '';
        if (/API key|InvalidKey|wrong|Oops/i.test(txt)) {
          setMapInvalidKey(true);
        }
      }
    };
    const t1 = window.setTimeout(checkErr, 1200);
    const t2 = window.setTimeout(checkErr, 3000);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [mapInvalidKey, apiKey]);

  const hasUsableGoogleKey = isUsableMapsKey(apiKey) && !mapInvalidKey;

  const handleLocateHighAccuracyGps = (mapInstance: google.maps.Map | null) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    setLocatingGps(true);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextGps = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy || 10,
        };
        setLiveGps(nextGps);
        setLocatingGps(false);
        setFbCenter({ lat: nextGps.lat, lng: nextGps.lng });
        setFbZoom((z) => Math.max(z, 16));
        if (mapInstance) {
          mapInstance.panTo({ lat: nextGps.lat, lng: nextGps.lng });
          if ((mapInstance.getZoom() ?? 14) < 17) {
            mapInstance.setZoom(17);
          }
        }
      },
      () => {
        setLocatingGps(false);
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0,
      }
    );

    if (gpsWatchIdRef.current === null) {
      gpsWatchIdRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          setLiveGps({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy || 10,
          });
        },
        () => {},
        {
          enableHighAccuracy: true,
          timeout: 20000,
          maximumAge: 0,
        }
      );
    }
  };

  const zoneLookup = useMemo(() => {
    const rec: Record<string, VehicleZoneConfig> = {};
    for (const z of zones) rec[z.id] = z;
    return rec;
  }, [zones]);

  const displayCoords = useMemo(() => computeDistributedDisplayCoords(stops), [stops]);

  const activeStop = useMemo(
    () => stops.find((s) => s.id === activeStopId) || null,
    [stops, activeStopId]
  );

  const selectedStop = useMemo(
    () => stops.find((s) => s.id === selectedInfoStopId) || null,
    [stops, selectedInfoStopId]
  );

  // Keep OSM fallback container size synced on mount, window resize, and map height toggle
  useEffect(() => {
    if (hasUsableGoogleKey) return;
    const el = mapContainerRef.current;
    if (!el) return;
    const syncSize = () => {
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        setFbViewportSize((prev) =>
          Math.abs(prev.width - box.width) < 1 && Math.abs(prev.height - box.height) < 1
            ? prev
            : { width: Math.round(box.width), height: Math.round(box.height) }
        );
      }
    };
    syncSize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncSize);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', syncSize);
    return () => window.removeEventListener('resize', syncSize);
  }, [hasUsableGoogleKey]);

  // Sync fallback viewport to stops ONLY when route geometry actually changes (never reset user pan/zoom on status updates)
  const fbStopsSig = useMemo(
    () =>
      `${showOriginMarker ? `${origin.lat.toFixed(4)},${origin.lng.toFixed(4)}|` : ''}${stops
        .map((s) => `${s.lat.toFixed(4)},${s.lng.toFixed(4)}`)
        .join('|')}`,
    [stops, showOriginMarker, origin.lat, origin.lng]
  );
  useEffect(() => {
    if (hasUsableGoogleKey) return;
    if (prevFbStopsSigRef.current === fbStopsSig) return;
    prevFbStopsSigRef.current = fbStopsSig;
    if (stops.length === 0) {
      setFbCenter({ lat: origin.lat, lng: origin.lng });
      setFbZoom(14);
      return;
    }
    const lats = stops.map((s) => s.lat);
    const lngs = stops.map((s) => s.lng);
    if (showOriginMarker) {
      lats.push(origin.lat);
      lngs.push(origin.lng);
    }
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    setFbCenter({ lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2 });
    const span = Math.max(maxLat - minLat, maxLng - minLng);
    if (span < 0.008) setFbZoom(16);
    else if (span < 0.025) setFbZoom(15);
    else if (span < 0.06) setFbZoom(14);
    else if (span < 0.14) setFbZoom(13);
    else setFbZoom(12);
  }, [fbStopsSig, hasUsableGoogleKey, origin.lat, origin.lng, showOriginMarker, stops]);

  useEffect(() => {
    if (hasUsableGoogleKey || !activeStopId || !activeStop) return;
    if (prevFbActiveIdRef.current === activeStopId) return;
    prevFbActiveIdRef.current = activeStopId;
    setFbCenter({ lat: activeStop.lat, lng: activeStop.lng });
  }, [activeStopId, hasUsableGoogleKey, activeStop]);

  if (!hasUsableGoogleKey) {
    // Clean Interactive OpenStreetMap Route Map (Zero API Key Errors)
    const latToWorldY = (lat: number, z: number) => {
      const rad = (lat * Math.PI) / 180;
      const n = Math.pow(2, z) * 256;
      return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
    };
    const lngToWorldX = (lng: number, z: number) => {
      const n = Math.pow(2, z) * 256;
      return ((lng + 180) / 360) * n;
    };
    const worldToLatLng = (wx: number, wy: number, z: number) => {
      const n = Math.pow(2, z) * 256;
      const lng = (wx / n) * 360 - 180;
      const n2 = Math.PI - (2 * Math.PI * wy) / n;
      const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n2) - Math.exp(-n2)));
      return { lat, lng };
    };

    const width = fbViewportSize.width || 640;
    const height = fbViewportSize.height || 300;
    const cx = lngToWorldX(fbCenter.lng, fbZoom);
    const cy = latToWorldY(fbCenter.lat, fbZoom);
    const toScreen = (lat: number, lng: number) => ({
      x: width / 2 + (lngToWorldX(lng, fbZoom) - cx),
      y: height / 2 + (latToWorldY(lat, fbZoom) - cy),
    });

    const centerTileX = Math.floor(cx / 256);
    const centerTileY = Math.floor(cy / 256);
    const tilesX = Math.ceil(width / 256) + 2;
    const tilesY = Math.ceil(height / 256) + 2;
    const tileStartX = centerTileX - Math.floor(tilesX / 2);
    const tileStartY = centerTileY - Math.floor(tilesY / 2);
    const maxTile = Math.pow(2, fbZoom);

    const tileElements: Array<{ key: string; url: string; left: number; top: number }> = [];
    for (let tx = tileStartX; tx <= tileStartX + tilesX; tx++) {
      for (let ty = tileStartY; ty <= tileStartY + tilesY; ty++) {
        if (ty < 0 || ty >= maxTile) continue;
        const wrappedX = ((tx % maxTile) + maxTile) % maxTile;
        tileElements.push({
          key: `${fbZoom}-${tx}-${ty}`,
          url: `https://tile.openstreetmap.org/${fbZoom}/${wrappedX}/${ty}.png`,
          left: width / 2 + (tx * 256 - cx),
          top: height / 2 + (ty * 256 - cy),
        });
      }
    }

    const routeScreenPts = (
      showOriginMarker ? [{ lat: origin.lat, lng: origin.lng }, ...stops] : stops
    ).map((p) => toScreen(p.lat, p.lng));

    const polylinePoints = routeScreenPts.map((pt) => `${pt.x},${pt.y}`).join(' ');

    return (
      <div
        ref={mapContainerRef}
        className="relative w-full h-full min-h-[220px] overflow-hidden bg-slate-200 dark:bg-slate-900 select-none touch-none"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button,a')) return;
          dragRef.current = {
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            startLat: fbCenter.lat,
            startLng: fbCenter.lng,
          };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current.active) return;
          const clientX = e.clientX;
          const clientY = e.clientY;
          if (dragRafRef.current !== null) return;
          dragRafRef.current = window.requestAnimationFrame(() => {
            dragRafRef.current = null;
            if (!dragRef.current.active) return;
            const dx = clientX - dragRef.current.startX;
            const dy = clientY - dragRef.current.startY;
            const startWx = lngToWorldX(dragRef.current.startLng, fbZoom);
            const startWy = latToWorldY(dragRef.current.startLat, fbZoom);
            const next = worldToLatLng(startWx - dx, startWy - dy, fbZoom);
            setFbCenter(next);
          });
        }}
        onPointerUp={() => {
          dragRef.current.active = false;
        }}
        onPointerLeave={() => {
          dragRef.current.active = false;
        }}
        onClick={(e) => {
          if (!pickingStartMode || !onPickStartLocation || !mapContainerRef.current) return;
          if ((e.target as HTMLElement).closest('button,a')) return;
          const box = mapContainerRef.current.getBoundingClientRect();
          const px = e.clientX - box.left;
          const py = e.clientY - box.top;
          const worldPt = worldToLatLng(cx + (px - width / 2), cy + (py - height / 2), fbZoom);
          onPickStartLocation(worldPt);
        }}
      >
        {/* OSM Street Tiles */}
        <div className="absolute inset-0 pointer-events-none">
          {tileElements.map((t) => (
            <img
              key={t.key}
              src={t.url}
              alt=""
              draggable={false}
              className="absolute w-64 h-64 max-w-none"
              style={{ left: `${t.left}px`, top: `${t.top}px` }}
            />
          ))}
        </div>

        {/* SVG Route Polyline */}
        {routeScreenPts.length > 1 && (
          <svg className="absolute inset-0 w-full h-full pointer-events-none">
            <polyline
              points={polylinePoints}
              fill="none"
              stroke="#FFFFFF"
              strokeWidth={7}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.9}
            />
            <polyline
              points={polylinePoints}
              fill="none"
              stroke="#1D4ED8"
              strokeWidth={4}
              strokeDasharray="8 6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}

        {/* Top Toolbar */}
        <div className="absolute top-2.5 inset-x-2.5 z-20 pointer-events-none flex flex-col items-end gap-2">
          <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5 max-w-full">
            {onTogglePickingStart && (
              <button
                type="button"
                onClick={onTogglePickingStart}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border shadow-sm transition-colors cursor-pointer whitespace-nowrap ${
                  pickingStartMode
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700'
                }`}
              >
                <Flag className="w-3.5 h-3.5" />
                <span>{pickingStartMode ? 'Escolhendo...' : 'Mudar Início'}</span>
              </button>
            )}
            {liveGps && onPickStartLocation && (
              <button
                type="button"
                onClick={() => onPickStartLocation({ lat: liveGps.lat, lng: liveGps.lng })}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-emerald-50/95 text-emerald-800 border border-emerald-300 rounded-lg shadow-sm cursor-pointer whitespace-nowrap"
              >
                <Flag className="w-3.5 h-3.5" />
                <span>Iniciar do meu GPS</span>
              </button>
            )}
            {isCustomOrigin && onResetOrigin && (
              <button
                type="button"
                onClick={onResetOrigin}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-amber-50/95 text-amber-800 border border-amber-300 rounded-lg shadow-sm cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Início padrão</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => handleLocateHighAccuracyGps(null)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border shadow-sm transition-colors cursor-pointer whitespace-nowrap ${
                liveGps
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700'
              }`}
            >
              <Navigation className={`w-3.5 h-3.5 ${locatingGps ? 'animate-spin' : ''}`} />
              <span>
                {locatingGps
                  ? 'Buscando GPS...'
                  : liveGps
                  ? `GPS ±${Math.max(1, Math.round(liveGps.accuracy))}m`
                  : 'Meu GPS Exato'}
              </span>
            </button>
            {activeStop && (
              <button
                type="button"
                onClick={() => {
                  setFbCenter({ lat: activeStop.lat, lng: activeStop.lng });
                  setFbZoom((z) => Math.max(z, 16));
                }}
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-lg shadow-sm cursor-pointer whitespace-nowrap"
              >
                <Crosshair className="w-3.5 h-3.5 text-blue-600" />
                <span>Parada #{activeStop.stopNumber}</span>
              </button>
            )}
          </div>
        </div>

        {/* Zoom Controls */}
        <div className="absolute bottom-3 right-3 z-20 flex flex-col gap-1">
          <button
            type="button"
            onClick={() => setFbZoom((z) => Math.min(18, z + 1))}
            className="w-8 h-8 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 shadow flex items-center justify-center text-slate-800 dark:text-slate-100 cursor-pointer"
            aria-label="Aproximar mapa"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setFbZoom((z) => Math.max(10, z - 1))}
            className="w-8 h-8 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 shadow flex items-center justify-center text-slate-800 dark:text-slate-100 cursor-pointer"
            aria-label="Afastar mapa"
          >
            <Minus className="w-4 h-4" />
          </button>
        </div>

        {/* Live GPS Marker */}
        {liveGps && (() => {
          const p = toScreen(liveGps.lat, liveGps.lng);
          return (
            <div
              className="absolute z-20 -translate-x-1/2 -translate-y-1/2 pointer-events-none flex flex-col items-center"
              style={{ left: `${p.x}px`, top: `${p.y}px` }}
            >
              <span className="absolute w-7 h-7 rounded-full bg-blue-500/35 animate-ping" />
              <div className="w-4 h-4 rounded-full bg-blue-600 border-2 border-white shadow-md" />
              <div className="mt-0.5 px-1.5 py-0.5 rounded bg-slate-950/90 text-white text-[9px] font-mono font-bold shadow whitespace-nowrap">
                GPS ±{Math.max(1, Math.round(liveGps.accuracy))}m
              </div>
            </div>
          );
        })()}

        {/* Custom Origin Marker */}
        {showOriginMarker && isCustomOrigin && (() => {
          const p = toScreen(origin.lat, origin.lng);
          return (
            <div
              className="absolute z-10 -translate-x-1/2 -translate-y-1/2 pointer-events-none"
              style={{ left: `${p.x}px`, top: `${p.y}px` }}
            >
              <div className="h-7 px-2 rounded-lg bg-emerald-600 text-white border-2 border-white shadow-md flex items-center gap-1 text-[10px] font-extrabold font-mono">
                <Flag className="w-3 h-3" />
                <span>INÍCIO</span>
              </div>
            </div>
          );
        })()}

        {/* Stop Markers */}
        {stops.map((stop) => {
          const pos = displayCoords[stop.id] || { lat: stop.lat, lng: stop.lng };
          const scr = toScreen(pos.lat, pos.lng);
          const isCurrent = stop.id === activeStopId;
          const isCompleted = stop.status === 'completed';
          const zone = zoneLookup[stop.primaryZone];
          const bgColor = isCompleted
            ? '#059669'
            : stop.status === 'issue'
            ? '#D97706'
            : zone?.colorHex || '#1D4ED8';
          const textColor =
            isCompleted || stop.status === 'issue'
              ? '#FFFFFF'
              : zone?.textOnColor || '#FFFFFF';

          return (
            <button
              key={stop.id}
              type="button"
              onClick={() => {
                if (pickingStartMode && onPickStartStop) {
                  onPickStartStop(stop.id);
                  setSelectedInfoStopId(null);
                  return;
                }
                onSelectStop(stop.id);
                setSelectedInfoStopId(stop.id);
              }}
              className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center cursor-pointer focus:outline-none"
              style={{
                left: `${scr.x}px`,
                top: `${scr.y}px`,
                zIndex: isCurrent ? 30 : isCompleted ? 5 : 15,
              }}
              title={`Parada #${stop.stopNumber}: ${stop.primaryAddress}`}
            >
              <div
                className={`relative flex items-center justify-center rounded-full shadow-md border-2 font-mono font-bold ${
                  isCurrent
                    ? 'w-9 h-9 text-xs border-slate-950 ring-4 ring-blue-500/35'
                    : isCompleted
                    ? 'w-7 h-7 text-[11px] border-white opacity-85'
                    : 'w-8 h-8 text-xs border-white'
                }`}
                style={{ backgroundColor: bgColor, color: textColor }}
              >
                {isCompleted ? '✓' : stop.stopNumber}
              </div>
              {isCurrent && (
                <div className="mt-1 px-2 py-0.5 rounded bg-slate-950/90 text-white text-[10px] font-semibold shadow-md whitespace-nowrap max-w-[160px] truncate border border-white/20">
                  #{stop.stopNumber} · {stop.street}, {stop.packages[0]?.number || ''}
                </div>
              )}
            </button>
          );
        })}

        {/* Selected Stop Quick Info Card */}
        {selectedStop && (
          <div className="absolute bottom-3 left-3 z-30 max-w-[280px] p-3 rounded-xl bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 shadow-lg text-slate-900 dark:text-slate-100">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-blue-700 dark:text-blue-400">
                Parada #{selectedStop.stopNumber} · ETA {selectedStop.etaTime}
              </span>
              <button
                type="button"
                onClick={() => setSelectedInfoStopId(null)}
                className="text-xs text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                ✕
              </button>
            </div>
            <div className="text-sm font-bold mt-0.5">{selectedStop.primaryAddress}</div>
            <div className="text-xs text-slate-600 dark:text-slate-300 truncate">
              {selectedStop.packages.map((p) => p.buyerName).join(', ')}
            </div>
            <div className="mt-2 pt-2 border-t border-slate-200 dark:border-slate-700 flex flex-wrap items-center gap-2 text-xs">
              <a
                href={`https://www.google.com/maps/dir/?api=1&destination=${selectedStop.lat},${selectedStop.lng}&travelmode=driving`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-blue-700 dark:text-blue-400 hover:underline"
              >
                Google Maps
              </a>
              <span className="text-slate-300">·</span>
              <a
                href={`https://waze.com/ul?ll=${selectedStop.lat},${selectedStop.lng}&navigate=yes`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-slate-700 dark:text-slate-200 hover:underline"
              >
                Waze
              </a>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={mapContainerRef}
      className="relative w-full h-full min-h-[220px] overflow-hidden bg-slate-100 dark:bg-slate-900"
    >
      <APIProvider
        apiKey={apiKey}
        language="pt-BR"
        region="BR"
        libraries={['marker', 'routes']}
      >
        <GoogleMap
          mapId="DEMO_MAP_ID"
          defaultCenter={{ lat: origin.lat, lng: origin.lng }}
          defaultZoom={14}
          gestureHandling="greedy"
          clickableIcons={false}
          disableDefaultUI={false}
          streetViewControl={false}
          mapTypeControl={false}
          fullscreenControl={false}
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          onClick={(ev) => {
            if (pickingStartMode && ev.detail?.latLng && onPickStartLocation) {
              onPickStartLocation({
                lat: ev.detail.latLng.lat,
                lng: ev.detail.latLng.lng,
              });
              return;
            }
            setSelectedInfoStopId(null);
          }}
          style={{ width: '100%', height: '100%' }}
        >
          <TrafficLayerControl enabled={showTraffic} />

          <RoutePolylineOverlay
            origin={origin}
            showOriginMarker={showOriginMarker}
            stops={stops}
            encodedPolyline={encodedPolyline}
            activeStopId={activeStopId}
            onRouteMetricsFromSdk={onRouteMetricsFromSdk}
            onQuotaExceeded={onQuotaExceeded}
          />

          {/* Non-overlapping Top Overlay Stack (Toolbar + Optional Picking Banner) */}
          <div className="absolute top-2.5 inset-x-2.5 z-20 pointer-events-none flex flex-col items-end gap-2">
            {/* Compact Map Toolbar */}
            <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5 max-w-full">
              {onTogglePickingStart && (
                <button
                  type="button"
                  onClick={onTogglePickingStart}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border shadow-sm transition-colors cursor-pointer whitespace-nowrap ${
                    pickingStartMode
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                  title="Clicar em outro ponto no mapa ou parada para mudar o início da rota"
                >
                  <Flag className="w-3.5 h-3.5" />
                  <span>{pickingStartMode ? 'Escolhendo...' : 'Mudar Início'}</span>
                </button>
              )}

              {liveGps && onPickStartLocation && (
                <button
                  type="button"
                  onClick={() => onPickStartLocation({ lat: liveGps.lat, lng: liveGps.lng })}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-emerald-50/95 dark:bg-emerald-950/95 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 rounded-lg shadow-sm hover:bg-emerald-100 transition-colors cursor-pointer whitespace-nowrap"
                  title="Usar minha localização GPS exata como ponto inicial da rota"
                >
                  <Flag className="w-3.5 h-3.5" />
                  <span>Iniciar do meu GPS</span>
                </button>
              )}

              {isCustomOrigin && onResetOrigin && (
                <button
                  type="button"
                  onClick={onResetOrigin}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-amber-50/95 dark:bg-amber-950/95 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 rounded-lg shadow-sm hover:bg-amber-100 transition-colors cursor-pointer whitespace-nowrap"
                  title="Voltar para o ponto de início padrão"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Início padrão</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowTraffic((v) => !v)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border shadow-sm transition-colors cursor-pointer whitespace-nowrap ${
                  showTraffic
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white/95 dark:bg-slate-900/95 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Trânsito</span>
              </button>
              <MapCameraControls
                origin={origin}
                showOriginMarker={showOriginMarker}
                stops={stops}
                activeStop={activeStop}
                liveGps={liveGps}
                locatingGps={locatingGps}
                onLocateHighAccuracyGps={handleLocateHighAccuracyGps}
              />
            </div>

            {/* Picking Start Point Mode Banner (sits cleanly below toolbar — never overlaps) */}
            {pickingStartMode && (
              <div className="pointer-events-auto self-start max-w-full sm:max-w-md px-3 py-2 rounded-lg bg-emerald-700/95 backdrop-blur-xs text-white shadow-lg border border-emerald-500 text-xs flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Flag className="w-4 h-4 shrink-0" />
                  <span className="font-semibold leading-snug">
                    Clique em qualquer ponto do mapa ou em uma parada para iniciar a rota por lá
                  </span>
                </div>
                {onTogglePickingStart && (
                  <button
                    type="button"
                    onClick={onTogglePickingStart}
                    className="px-2 py-1 rounded bg-white/20 hover:bg-white/30 text-[11px] font-bold shrink-0 cursor-pointer"
                  >
                    Cancelar
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Live Driver High-Accuracy GPS Marker */}
          {liveGps && (
            <AdvancedMarker
              position={{ lat: liveGps.lat, lng: liveGps.lng }}
              zIndex={150}
              title={`Sua posição GPS exata (±${Math.round(liveGps.accuracy)}m)`}
            >
              <div className="relative flex flex-col items-center pointer-events-none">
                <span className="absolute w-7 h-7 rounded-full bg-blue-500/35 animate-ping" />
                <div className="w-4 h-4 rounded-full bg-blue-600 border-2 border-white shadow-md ring-2 ring-blue-500/40" />
                <div className="mt-0.5 px-1.5 py-0.5 rounded bg-slate-950/90 text-white text-[9px] font-mono font-bold shadow whitespace-nowrap">
                  GPS ±{Math.max(1, Math.round(liveGps.accuracy))}m
                </div>
              </div>
            </AdvancedMarker>
          )}

          {/* Custom Origin Marker (only rendered when user picks a custom start point — no CD pin) */}
          {showOriginMarker && isCustomOrigin && (
            <AdvancedMarker position={{ lat: origin.lat, lng: origin.lng }} title={origin.label}>
              <div className="h-8 px-2 rounded-lg bg-emerald-600 text-white border-2 border-white shadow-md flex items-center justify-center gap-1 text-[10px] font-extrabold font-mono">
                <Flag className="w-3 h-3" />
                <span>INÍCIO</span>
              </div>
            </AdvancedMarker>
          )}

          {/* Distributed Grouped Stop Markers colored by Vehicle Zone */}
          {stops.map((stop) => {
            const isCurrent = stop.id === activeStopId;
            const isCompleted = stop.status === 'completed';
            const zone = zoneLookup[stop.primaryZone];
            const pos = displayCoords[stop.id] || { lat: stop.lat, lng: stop.lng };

            const bgColor = isCompleted
              ? '#059669'
              : stop.status === 'issue'
              ? '#D97706'
              : zone?.colorHex || '#1D4ED8';
            const textColor =
              isCompleted || stop.status === 'issue'
                ? '#FFFFFF'
                : zone?.textOnColor || '#FFFFFF';

            return (
              <AdvancedMarker
                key={stop.id}
                position={pos}
                zIndex={isCurrent ? 120 : isCompleted ? 15 : 60 + (stops.length - stop.stopNumber)}
                title={`Parada ${stop.stopNumber}: ${stop.primaryAddress}`}
                onClick={() => {
                  if (pickingStartMode && onPickStartStop) {
                    onPickStartStop(stop.id);
                    setSelectedInfoStopId(null);
                    return;
                  }
                  onSelectStop(stop.id);
                  setSelectedInfoStopId(stop.id);
                }}
              >
                <div className="relative flex flex-col items-center cursor-pointer select-none group">
                  <div
                    className={`relative flex items-center justify-center font-mono font-bold transition-transform ${
                      isCurrent ? 'scale-115' : 'group-hover:scale-110'
                    }`}
                  >
                    {isCurrent && (
                      <span
                        className="absolute inset-0 rounded-full animate-ping opacity-35"
                        style={{ backgroundColor: bgColor }}
                      />
                    )}
                    <div
                      className={`relative flex items-center justify-center rounded-full shadow-md border-2 ${
                        isCurrent
                          ? 'w-9 h-9 text-xs border-slate-950 ring-4 ring-blue-500/35'
                          : isCompleted
                          ? 'w-7 h-7 text-[11px] border-white opacity-85'
                          : 'w-8 h-8 text-xs border-white'
                      }`}
                      style={{ backgroundColor: bgColor, color: textColor }}
                    >
                      {isCompleted ? '✓' : stop.stopNumber}
                    </div>
                    {stop.packages.length > 1 && !isCompleted && (
                      <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-slate-950 text-white text-[10px] font-mono font-bold flex items-center justify-center border border-white shadow-sm">
                        ×{stop.packages.length}
                      </span>
                    )}
                  </div>

                  {/* Compact label tag for the active stop so the driver instantly spots it on the map */}
                  {isCurrent && (
                    <div className="mt-1 px-2 py-0.5 rounded bg-slate-950/90 text-white text-[10px] font-semibold shadow-md whitespace-nowrap max-w-[170px] truncate border border-white/20">
                      #{stop.stopNumber} · {stop.street}, {stop.packages[0]?.number || ''}
                    </div>
                  )}
                </div>
              </AdvancedMarker>
            );
          })}

          {selectedStop && (
            <InfoWindow
              position={
                displayCoords[selectedStop.id] || {
                  lat: selectedStop.lat,
                  lng: selectedStop.lng,
                }
              }
              onCloseClick={() => setSelectedInfoStopId(null)}
              maxWidth={270}
            >
              <div className="p-1 text-slate-900">
                <div className="text-xs font-semibold text-blue-700">
                  Parada #{selectedStop.stopNumber} · ETA {selectedStop.etaTime}
                </div>
                <div className="text-sm font-bold mt-0.5">{selectedStop.primaryAddress}</div>
                <div className="text-xs text-slate-600 mt-0.5">
                  {[selectedStop.neighborhood, selectedStop.city].filter(Boolean).join(' · ')}
                  {selectedStop.neighborhood || selectedStop.city ? ' · ' : ''}
                  {selectedStop.packages.length}{' '}
                  {selectedStop.packages.length > 1 ? 'pacotes agrupados' : 'pacote'}
                </div>
                <div className="text-[11px] text-slate-700 font-medium mt-1 truncate">
                  {selectedStop.packages.map((p) => p.buyerName).join(', ')}
                </div>
                {selectedStop.packages.length > 1 && (
                  <div className="text-[11px] font-medium text-emerald-700 mt-0.5">
                    {selectedStop.isProximityGrouped
                      ? `Endereços próximos agrupados (até ${selectedStop.proximityMeters}m)`
                      : selectedStop.isMultiBuyer
                      ? 'Mesmo número · compradores diferentes'
                      : 'Mesmo número · múltiplos pacotes'}
                  </div>
                )}
                <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
                  Trecho: {formatDistance(selectedStop.legDistanceMeters)} ·{' '}
                  {formatDuration(selectedStop.legDurationSeconds)}
                </div>
                <div className="mt-2 pt-2 border-t border-slate-200 flex flex-wrap items-center gap-2">
                  {onPickStartStop && (
                    <button
                      type="button"
                      onClick={() => {
                        onPickStartStop(selectedStop.id);
                        setSelectedInfoStopId(null);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                    >
                      <Flag className="w-3 h-3" />
                      Iniciar por aqui
                    </button>
                  )}
                  <a
                    href={`https://www.google.com/maps/dir/?api=1&destination=${selectedStop.lat},${selectedStop.lng}&travelmode=driving`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline"
                  >
                    Google Maps
                  </a>
                  <span className="text-slate-300">·</span>
                  <a
                    href={`https://waze.com/ul?ll=${selectedStop.lat},${selectedStop.lng}&navigate=yes`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:underline"
                  >
                    Waze
                  </a>
                </div>
              </div>
            </InfoWindow>
          )}
        </GoogleMap>
      </APIProvider>
    </div>
  );
});
