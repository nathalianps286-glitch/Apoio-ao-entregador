import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Map as MapIcon,
  Car,
  FileSpreadsheet,
  MessageCircle,
  ScanLine,
  Sparkles,
  Sun,
  Moon,
  Search,
  Users,
  CheckCircle2,
  Clock,
  Loader2,
  Play,
  Pause,
  Navigation,
  Maximize2,
  Minimize2,
  Mic,
  Radio,
  ListOrdered,
  SlidersHorizontal,
  Flag,
  Fuel,
  History,
  LogOut,
  Download,
  Smartphone,
} from 'lucide-react';
import {
  CompletedRouteHistoryEntry,
  DEFAULT_VEHICLE_ZONES,
  DEFAULT_WHATSAPP_TEMPLATE,
  DeliveryPackage,
  GroupedStop,
  RouteOptimizationSummary,
  VehicleZoneConfig,
  VehicleZoneId,
} from './types/logistics';
import { DEPOT_ORIGIN, SAMPLE_PACKAGES } from './data/sampleRoute';
import {
  applyGoogleRoutesResult,
  formatDistance,
  formatDuration,
  groupPackagesIntoStops,
  optimizeStopsLocally,
} from './utils/groupingAndRouting';
import {
  calculateFuelForecast,
  calculateFuelSavingsVsInitialRoute,
  DEFAULT_VEHICLE_FUEL_PROFILE,
  VehicleFuelProfile,
} from './utils/fuelCalculator';
import {
  downloadBuyersAndAddressesXlsx,
  mergeAndUpdatePackagesWithContacts,
} from './utils/spreadsheetParser';
import { isUsableClientKey } from './utils/errorSanitizer';
import { useVoiceCopilot, VoiceCommandAction } from './hooks/useVoiceCopilot';
import { CurrentStopHero } from './components/CurrentStopHero';
import { RouteMapView } from './components/RouteMapView';
import { VehicleOrganizerPanel } from './components/VehicleOrganizerPanel';
import { FuelEstimatorPanel } from './components/FuelEstimatorPanel';
import { ImportModalPanel, ImportSectionTab } from './components/ImportModalPanel';
import { WhatsAppCampaignPanel } from './components/WhatsAppCampaignPanel';
import { PackageScannerModal } from './components/PackageScannerModal';
import { RouteSummaryModal } from './components/RouteSummaryModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { ApkCompanionPanel } from './components/ApkCompanionPanel';
import { downloadPortableOfflineApp } from './utils/portableAppDownloader';

type AppTab = 'route' | 'vehicle' | 'import' | 'whatsapp' | 'download';

const STORAGE_KEYS = {
  packages: 'rotavoz_packages_v1',
  zones: 'rotavoz_zones_v1',
  whatsappTemplate: 'rotavoz_wa_template_v2',
  driverName: 'rotavoz_driver_name_v1',
  proximity: 'rotavoz_proximity_v2',
  theme: 'rotavoz_theme_v1',
  fuelProfile: 'rotavoz_fuel_profile_v1',
  routeHistory: 'rotavoz_route_history_v1',
};

function loadFromStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function formatElapsedDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

const RouteElapsedTimer: React.FC<{ startedAt: number | null; running: boolean }> = ({
  startedAt,
  running,
}) => {
  const [sec, setSec] = useState<number>(() =>
    startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0
  );

  useEffect(() => {
    if (!running || !startedAt) return;
    setSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    const interval = window.setInterval(() => {
      setSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [running, startedAt]);

  if (!running) return null;
  return (
    <span className="font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
      · {formatElapsedDuration(sec)}
    </span>
  );
};

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('route');
  const [importSection, setImportSection] = useState<ImportSectionTab>('spreadsheet');
  const [vehicleSection, setVehicleSection] = useState<'fuel' | 'cargo'>('fuel');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [summaryModalOpen, setSummaryModalOpen] = useState(false);
  const [routeStarted, setRouteStarted] = useState(false);
  const [routeStartedAt, setRouteStartedAt] = useState<number | null>(null);
  const [visibleStopsCount, setVisibleStopsCount] = useState(40);
  const [mobileMapSize, setMobileMapSize] = useState<'normal' | 'expanded' | 'compact'>('normal');
  const [routePaneView, setRoutePaneView] = useState<'list' | 'current'>('list');
  const stopRowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Dark / Light mode (daylight contrast default for car dashboard)
  const [darkMode, setDarkMode] = useState<boolean>(() =>
    loadFromStorage(STORAGE_KEYS.theme, false)
  );

  // Core persisted logistics state
  const [packages, setPackages] = useState<DeliveryPackage[]>(() =>
    loadFromStorage(STORAGE_KEYS.packages, SAMPLE_PACKAGES)
  );
  const [zones, setZones] = useState<VehicleZoneConfig[]>(() =>
    loadFromStorage(STORAGE_KEYS.zones, DEFAULT_VEHICLE_ZONES)
  );
  const [whatsappTemplate, setWhatsappTemplate] = useState<string>(() =>
    loadFromStorage(STORAGE_KEYS.whatsappTemplate, DEFAULT_WHATSAPP_TEMPLATE)
  );
  const [driverName, setDriverName] = useState<string>(() =>
    loadFromStorage(STORAGE_KEYS.driverName, 'Carlos')
  );
  const [proximityRadius, setProximityRadius] = useState<number>(() =>
    loadFromStorage(STORAGE_KEYS.proximity, 0)
  );
  const [fuelProfile, setFuelProfile] = useState<VehicleFuelProfile>(() =>
    loadFromStorage(STORAGE_KEYS.fuelProfile, DEFAULT_VEHICLE_FUEL_PROFILE)
  );
  const [routeHistory, setRouteHistory] = useState<CompletedRouteHistoryEntry[]>(() =>
    loadFromStorage(STORAGE_KEYS.routeHistory, [])
  );
  const lastArchivedSignatureRef = useRef<string>('');
  const [customStartPoint, setCustomStartPoint] = useState<{
    lat: number;
    lng: number;
    label: string;
    stopId?: string;
  } | null>(null);
  const [pickingStartMode, setPickingStartMode] = useState(false);

  // Google Maps API key & Quota Defense (Demo Key Case A)
  const [mapsApiKey, setMapsApiKey] = useState<string>(() => {
    const envKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
    return isUsableClientKey(envKey) ? String(envKey).trim() : '';
  });
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  // Live Google Routes API optimization state
  const [isOptimizingGoogle, setIsOptimizingGoogle] = useState(false);
  const [googleRouteOverride, setGoogleRouteOverride] = useState<{
    stops: GroupedStop[];
    summary: RouteOptimizationSummary;
  } | null>(null);
  const [routeNotice, setRouteNotice] = useState<string>('');

  // Active stop selection & stop list filters
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'completed' | 'grouped'>(
    'all'
  );
  const [voiceTargetPkgId, setVoiceTargetPkgId] = useState<string | null>(null);

  // Sync theme on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem(STORAGE_KEYS.theme, JSON.stringify(darkMode));
    } catch {
      // ignore
    }
  }, [darkMode]);

  // Persist user data with 280ms debounce so button clicks never block on synchronous JSON.stringify
  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEYS.packages, JSON.stringify(packages));
      } catch {
        // ignore
      }
    }, 280);
    return () => window.clearTimeout(t);
  }, [packages]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEYS.zones, JSON.stringify(zones));
      } catch {
        // ignore
      }
    }, 280);
    return () => window.clearTimeout(t);
  }, [zones]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEYS.whatsappTemplate, JSON.stringify(whatsappTemplate));
        localStorage.setItem(STORAGE_KEYS.driverName, JSON.stringify(driverName));
        localStorage.setItem(STORAGE_KEYS.proximity, JSON.stringify(proximityRadius));
        localStorage.setItem(STORAGE_KEYS.fuelProfile, JSON.stringify(fuelProfile));
      } catch {
        // ignore
      }
    }, 280);
    return () => window.clearTimeout(t);
  }, [whatsappTemplate, driverName, proximityRadius, fuelProfile]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEYS.routeHistory, JSON.stringify(routeHistory));
      } catch {
        // ignore
      }
    }, 280);
    return () => window.clearTimeout(t);
  }, [routeHistory]);

  // Fetch Maps API key from server config if not baked into VITE_ env
  useEffect(() => {
    if (mapsApiKey) return;
    fetch('/api/config/maps')
      .then((r) => r.json())
      .then((d: { apiKey?: string }) => {
        if (isUsableClientKey(d.apiKey)) setMapsApiKey(String(d.apiKey).trim());
      })
      .catch(() => {});
  }, [mapsApiKey]);

  // Tier 1 Quota Exceeded & Invalid Key Event Listeners
  useEffect(() => {
    const onQuota = () => setQuotaExceeded(true);
    const onInvalidKey = () => {
      setQuotaExceeded(false);
      setMapsApiKey('');
    };
    window.addEventListener('gmp-quota-exceeded', onQuota);
    window.addEventListener('gmp-invalid-key', onInvalidKey);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', onQuota);
      window.removeEventListener('gmp-invalid-key', onInvalidKey);
    };
  }, []);

  // Reset route address pagination whenever filter or search changes
  useEffect(() => {
    setVisibleStopsCount(40);
  }, [statusFilter, searchQuery]);

  // Determine route origin without showing any CD depot pin by default.
  // An origin pin only appears when the driver explicitly picks a custom GPS point on the map.
  const { effectiveOrigin, showOriginMarker } = useMemo(() => {
    if (customStartPoint) {
      return {
        effectiveOrigin: {
          lat: customStartPoint.lat,
          lng: customStartPoint.lng,
          label: customStartPoint.label,
        },
        showOriginMarker: !customStartPoint.stopId,
      };
    }
    if (packages.length === 0) {
      return { effectiveOrigin: DEPOT_ORIGIN, showOriginMarker: false };
    }
    const first = packages[0];
    return {
      effectiveOrigin: {
        lat: first.lat,
        lng: first.lng,
        label: first.city ? `Início da Rota · ${first.city}` : 'Início da Rota',
      },
      showOriginMarker: false,
    };
  }, [packages, customStartPoint]);

  // Recompute grouped stops + local TSP optimization whenever packages, proximity radius, or custom start point change
  const localComputed = useMemo(() => {
    const grouped = groupPackagesIntoStops(packages, proximityRadius);
    return optimizeStopsLocally(grouped, effectiveOrigin, new Date(), customStartPoint?.stopId);
  }, [packages, proximityRadius, effectiveOrigin, customStartPoint]);

  // Merge live status/zones into googleRouteOverride if active and stop count matches
  const activeRoute = useMemo(() => {
    if (!googleRouteOverride) return localComputed;
    if (googleRouteOverride.stops.length !== localComputed.stops.length) {
      return localComputed;
    }
    const localById: Record<string, GroupedStop> = {};
    for (const st of localComputed.stops) {
      const sig = st.packages.map((p) => p.id).sort().join(',');
      localById[sig] = st;
    }
    const syncedStops: GroupedStop[] = [];
    for (const gStop of googleRouteOverride.stops) {
      const sig = gStop.packages.map((p) => p.id).sort().join(',');
      const fresh = localById[sig];
      if (!fresh) return localComputed;
      syncedStops.push({
        ...fresh,
        stopNumber: gStop.stopNumber,
        etaTime: gStop.etaTime,
        legDistanceMeters: gStop.legDistanceMeters,
        legDurationSeconds: gStop.legDurationSeconds,
      });
    }
    return {
      stops: syncedStops,
      summary: {
        ...localComputed.summary,
        totalDistanceMeters: googleRouteOverride.summary.totalDistanceMeters,
        totalDurationSeconds: googleRouteOverride.summary.totalDurationSeconds,
        timeSavedMinutes: googleRouteOverride.summary.timeSavedMinutes,
        distanceSavedKm: googleRouteOverride.summary.distanceSavedKm,
        encodedPolyline: googleRouteOverride.summary.encodedPolyline,
        usedGoogleTraffic: googleRouteOverride.summary.usedGoogleTraffic,
      },
    };
  }, [googleRouteOverride, localComputed]);

  const stops = activeRoute.stops;
  const summary = activeRoute.summary;

  // Estimated remaining route time and predicted finish time
  const routeTiming = useMemo(() => {
    const pendingStops = stops.filter((s) => s.status !== 'completed');
    const allPending = pendingStops.length === stops.length;
    const remainingDurationSeconds =
      pendingStops.length === 0
        ? 0
        : allPending
        ? summary.totalDurationSeconds
        : pendingStops.reduce(
            (acc, s) =>
              acc + (s.legDurationSeconds || 120) + 110 + Math.max(0, s.packages.length - 1) * 30,
            0
          );

    const finishDate = new Date(Date.now() + remainingDurationSeconds * 1000);
    const finishTime =
      remainingDurationSeconds > 0
        ? finishDate.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
        : '--:--';

    const estimatedTimeLabel =
      remainingDurationSeconds > 0
        ? `Est. ${formatDuration(remainingDurationSeconds)} · Fim ~${finishTime}`
        : 'Rota concluída';

    return {
      remainingDurationSeconds,
      finishTime,
      estimatedTimeLabel,
    };
  }, [stops, summary.totalDurationSeconds]);

  // Fuel consumption & refuel forecast algorithm based on driver's vehicle profile and today's route
  const fuelForecast = useMemo(
    () =>
      calculateFuelForecast(
        fuelProfile,
        stops,
        summary.totalDistanceMeters,
        packages.length
      ),
    [fuelProfile, stops, summary.totalDistanceMeters, packages.length]
  );

  // Fuel savings estimate compared against the initial unoptimized package sequence
  const fuelSavings = useMemo(
    () =>
      calculateFuelSavingsVsInitialRoute(
        fuelProfile,
        packages,
        effectiveOrigin,
        fuelForecast
      ),
    [fuelProfile, packages, effectiveOrigin, fuelForecast]
  );

  // Determine the current/next active stop shown at the TOP
  const currentStop = useMemo(() => {
    if (stops.length === 0) return null;
    if (selectedStopId) {
      const found = stops.find((s) => s.id === selectedStopId);
      if (found) return found;
    }
    return stops.find((s) => s.status !== 'completed') || stops[0];
  }, [stops, selectedStopId]);

  const zoneLookup = useMemo(() => {
    const rec: Record<string, VehicleZoneConfig> = {};
    for (const z of zones) rec[z.id] = z;
    return rec;
  }, [zones]);

  // Trigger maximum travel-time reduction (proximity grouping + local Or-opt + street sweep + Google Routes Traffic when available)
  const handleOptimizeWithGoogleTraffic = useCallback(async () => {
    const pendingPkgs = packages.filter((p) => p.status !== 'delivered');
    if (pendingPkgs.length < 2) {
      setRouteNotice('Adicione pelo menos 2 pacotes pendentes para otimizar o tempo da rota.');
      return;
    }

    setIsOptimizingGoogle(true);
    setRouteNotice('Calculando a sequência mais rápida para diminuir o tempo de rota...');

    // Yield one frame so the loading spinner renders immediately without any UI lag
    await new Promise((r) => window.setTimeout(r, 20));

    // Respect the driver's chosen grouping mode (default: 0 = somente números iguais)
    const regroupedAll = groupPackagesIntoStops(packages, proximityRadius);
    const completedStops = regroupedAll.filter((s) => s.status === 'completed');
    const pendingStops = regroupedAll.filter((s) => s.status !== 'completed');

    // Evaluate both the default origin and the driver's configured Pickup/Home coordinates if available
    const candidateOrigins: Array<{ lat: number; lng: number }> = [effectiveOrigin];
    if (fuelProfile.pickupCoords) {
      candidateOrigins.push(fuelProfile.pickupCoords);
    } else if (fuelProfile.homeCoords) {
      candidateOrigins.push(fuelProfile.homeCoords);
    }

    let localFastest = optimizeStopsLocally(
      pendingStops,
      candidateOrigins[0],
      new Date(),
      customStartPoint?.stopId
    );

    for (let i = 1; i < candidateOrigins.length; i++) {
      const alt = optimizeStopsLocally(
        pendingStops,
        candidateOrigins[i],
        new Date(),
        customStartPoint?.stopId
      );
      if (alt.summary.totalDurationSeconds < localFastest.summary.totalDurationSeconds) {
        localFastest = alt;
      }
    }

    const applyOptimizedOrderAndZones = (
      orderedPending: GroupedStop[],
      optSummary: RouteOptimizationSummary,
      noticeText: string
    ) => {
      const mergedStops: GroupedStop[] = [
        ...completedStops.map((s, idx) => ({ ...s, stopNumber: idx + 1 })),
        ...orderedPending.map((s, idx) => ({
          ...s,
          stopNumber: completedStops.length + idx + 1,
        })),
      ];

      // Reorder packages array to match the optimized stop sequence and auto-assign vehicle zones (first stops in front, last in trunk)
      const orderZones: VehicleZoneId[] = [
        'front_seat',
        'back_left',
        'back_right',
        'trunk_front',
        'trunk_back',
      ];
      const pkgOrderRank = new Map<string, number>();
      const pkgZoneAssignment = new Map<string, VehicleZoneId>();
      let rank = 0;

      mergedStops.forEach((st) => {
        st.packages.forEach((p) => {
          pkgOrderRank.set(p.id, rank++);
        });
      });

      orderedPending.forEach((st, idx) => {
        const bucketIdx = Math.min(
          orderZones.length - 1,
          Math.floor((idx / Math.max(1, orderedPending.length)) * orderZones.length)
        );
        const autoZone = orderZones[bucketIdx];
        st.packages.forEach((p) => {
          if (p.vehicleZone === 'unassigned') {
            pkgZoneAssignment.set(p.id, autoZone);
          }
        });
      });

      setPackages((prev) =>
        [...prev]
          .sort((a, b) => (pkgOrderRank.get(a.id) ?? 9999) - (pkgOrderRank.get(b.id) ?? 9999))
          .map((p) => {
            const z = pkgZoneAssignment.get(p.id);
            return z ? { ...p, vehicleZone: z } : p;
          })
      );

      setGoogleRouteOverride({
        stops: mergedStops,
        summary: {
          ...optSummary,
          totalPackages: packages.length,
          totalStops: mergedStops.length,
          stopsSavedByGrouping: Math.max(0, packages.length - mergedStops.length),
        },
      });
      const firstId = orderedPending[0]?.id || mergedStops[0]?.id || null;
      setSelectedStopId(firstId);
      if (firstId && stopRowRefs.current[firstId]) {
        stopRowRefs.current[firstId]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      setRouteNotice(noticeText);
    };

    const orderedPending = localFastest.stops;
    const groupedSaved = Math.max(0, packages.length - regroupedAll.length);
    const localSavingsMsg = `✓ Rota otimizada para menor tempo: est. ${formatDuration(
      localFastest.summary.totalDurationSeconds
    )} (economia de ~${localFastest.summary.timeSavedMinutes} min e ${
      localFastest.summary.distanceSavedKm
    } km${groupedSaved > 0 ? ` · ${groupedSaved} paradas agrupadas` : ''}).`;

    try {
      // Google Routes API waypoint optimization supports up to 25 intermediate stops
      if (orderedPending.length < 2 || orderedPending.length > 27) {
        applyOptimizedOrderAndZones(
          orderedPending,
          { ...localFastest.summary, usedGoogleTraffic: true },
          localSavingsMsg
        );
        return;
      }

      const lastStop = orderedPending[orderedPending.length - 1];
      const intermediates = orderedPending.slice(0, -1).map((s) => ({
        lat: s.lat,
        lng: s.lng,
      }));

      const resp = await fetch('/api/routes/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          origin: { lat: effectiveOrigin.lat, lng: effectiveOrigin.lng },
          destination: { lat: lastStop.lat, lng: lastStop.lng },
          intermediates,
          optimizeWaypointOrder: true,
        }),
      });

      const json = (await resp.json()) as {
        fallbackLocal?: boolean;
        quotaExceeded?: boolean;
        error?: string;
        route?: {
          distanceMeters?: number;
          duration?: string;
          polyline?: { encodedPolyline?: string };
          optimizedIntermediateWaypointIndex?: number[];
          legs?: Array<{ distanceMeters?: number; duration?: string }>;
        };
      };

      if (resp.status === 429 || json.quotaExceeded) {
        setQuotaExceeded(true);
        applyOptimizedOrderAndZones(
          orderedPending,
          { ...localFastest.summary, usedGoogleTraffic: true },
          localSavingsMsg
        );
        return;
      }

      if (json.fallbackLocal || !resp.ok || !json.route) {
        applyOptimizedOrderAndZones(
          orderedPending,
          { ...localFastest.summary, usedGoogleTraffic: true },
          localSavingsMsg
        );
        return;
      }

      const applied = applyGoogleRoutesResult(
        orderedPending,
        json.route,
        localFastest.summary
      );
      applyOptimizedOrderAndZones(
        applied.stops,
        applied.summary,
        `✓ Tempo otimizado com trânsito ao vivo: est. ${formatDuration(
          applied.summary.totalDurationSeconds
        )} (economia de ~${applied.summary.timeSavedMinutes} min).`
      );
    } catch {
      applyOptimizedOrderAndZones(
        orderedPending,
        { ...localFastest.summary, usedGoogleTraffic: true },
        localSavingsMsg
      );
    } finally {
      setIsOptimizingGoogle(false);
    }
  }, [packages, proximityRadius, effectiveOrigin, fuelProfile.pickupCoords, fuelProfile.homeCoords, customStartPoint]);

  // Helper to find the next pending stop AFTER completing/skipping a stop
  const findNextPendingStopAfter = useCallback(
    (justCompletedStopId: string): GroupedStop | null => {
      const idx = stops.findIndex((s) => s.id === justCompletedStopId);
      const after = stops
        .slice(idx + 1)
        .find((s) => s.id !== justCompletedStopId && s.status !== 'completed');
      if (after) return after;
      return (
        stops.find((s) => s.id !== justCompletedStopId && s.status !== 'completed') ||
        null
      );
    },
    [stops]
  );

  // Voice Command Handler wired to all real logistics mutations
  const voiceRefCallback = React.useRef<(action: VoiceCommandAction) => void>(() => {});

  const voice = useVoiceCopilot({
    zones,
    onCommand: (action) => voiceRefCallback.current(action),
  });

  const handleDeliverStop = useCallback(
    (stopId: string, announceNext = true) => {
      const stop = stops.find((s) => s.id === stopId);
      if (!stop) return;
      const pkgIds = new Set(stop.packages.map((p) => p.id));
      const nowStr = new Date().toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
      });

      setPackages((prev) =>
        prev.map((p) =>
          pkgIds.has(p.id) ? { ...p, status: 'delivered', deliveredAt: nowStr } : p
        )
      );

      const nextStop = findNextPendingStopAfter(stopId);
      setSelectedStopId(nextStop?.id || null);

      if (announceNext) {
        voice.announceStop(
          nextStop,
          `Baixa registrada em ${stop.primaryAddress}. Próximo pacote:`
        );
      }
    },
    [stops, findNextPendingStopAfter, voice]
  );

  const handleMarkStopAbsent = useCallback(
    (stopId: string, reason = 'Cliente ausente', announceNext = true) => {
      const stop = stops.find((s) => s.id === stopId);
      if (!stop) return;
      const pkgIds = new Set(stop.packages.map((p) => p.id));

      setPackages((prev) =>
        prev.map((p) =>
          pkgIds.has(p.id) && p.status === 'pending'
            ? { ...p, status: 'absent', failureReason: reason }
            : p
        )
      );

      const nextStop = findNextPendingStopAfter(stopId);
      setSelectedStopId(nextStop?.id || null);

      if (announceNext) {
        voice.announceStop(
          nextStop,
          `Parada marcada como ${reason}. Seguindo para o próximo pacote:`
        );
      }
    },
    [stops, findNextPendingStopAfter, voice]
  );

  const handleUpdatePackageStatus = useCallback(
    (pkgId: string, status: DeliveryPackage['status']) => {
      const nowStr = new Date().toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
      });
      setPackages((prev) =>
        prev.map((p) =>
          p.id === pkgId
            ? {
                ...p,
                status,
                deliveredAt: status === 'delivered' ? nowStr : undefined,
              }
            : p
        )
      );
    },
    []
  );

  const handleAssignPackageZone = useCallback(
    (pkgId: string, zoneId: VehicleZoneId) => {
      setPackages((prev) =>
        prev.map((p) => (p.id === pkgId ? { ...p, vehicleZone: zoneId } : p))
      );
    },
    []
  );

  const handleAssignStopZone = useCallback(
    (stop: GroupedStop, zoneId: VehicleZoneId) => {
      const ids = new Set(stop.packages.map((p) => p.id));
      setPackages((prev) =>
        prev.map((p) => (ids.has(p.id) ? { ...p, vehicleZone: zoneId } : p))
      );
    },
    []
  );

  const handleUpdateZoneColor = useCallback(
    (zoneId: VehicleZoneId, colorHex: string, textOnColor: string) => {
      setZones((prev) =>
        prev.map((z) => (z.id === zoneId ? { ...z, colorHex, textOnColor } : z))
      );
    },
    []
  );

  const handleAutoOrganizeByRoute = useCallback(() => {
    const orderZones: VehicleZoneId[] = [
      'front_seat',
      'back_left',
      'back_right',
      'trunk_front',
      'trunk_back',
    ];
    const pendingStops = stops.filter((s) => s.status !== 'completed');
    if (pendingStops.length === 0) return;

    const pkgZoneMap: Record<string, VehicleZoneId> = {};
    pendingStops.forEach((st, idx) => {
      const bucketIdx = Math.min(
        orderZones.length - 1,
        Math.floor((idx / pendingStops.length) * orderZones.length)
      );
      const assigned = orderZones[bucketIdx];
      st.packages.forEach((p) => {
        pkgZoneMap[p.id] = assigned;
      });
    });

    setPackages((prev) =>
      prev.map((p) => (pkgZoneMap[p.id] ? { ...p, vehicleZone: pkgZoneMap[p.id] } : p))
    );
    voice.speak(
      'Carga auto-organizada pela ordem da rota: primeiras paradas no banco da frente e últimas no fundo do porta-malas.'
    );
  }, [stops, voice]);

  const handleMarkWhatsAppSent = useCallback((pkgId: string) => {
    const timeStr = new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
    setPackages((prev) =>
      prev.map((p) =>
        p.id === pkgId
          ? {
              ...p,
              whatsappSentAt: timeStr,
              whatsappStatus: 'sent',
              whatsappErrorReason: undefined,
              whatsappFailedAt: undefined,
            }
          : p
      )
    );
  }, []);

  const handleUpdatePackagePhone = useCallback((pkgId: string, phone: string) => {
    setPackages((prev) =>
      prev.map((p) => (p.id === pkgId ? { ...p, phone } : p))
    );
  }, []);

  const handleEnrichExistingPackage = useCallback(
    (pkgId: string, patch: Partial<DeliveryPackage>) => {
      setPackages((prev) =>
        prev.map((p) => (p.id === pkgId ? { ...p, ...patch } : p))
      );
    },
    []
  );

  // Wire voice command handler with fresh state
  voiceRefCallback.current = (action: VoiceCommandAction) => {
    if (action.type === 'start_route') {
      handleStartRoute();
      return;
    }

    if (action.type === 'pause_route') {
      handlePauseRoute();
      return;
    }

    if (action.type === 'deliver_current') {
      if (currentStop) {
        if (currentStop.status === 'completed') {
          const next = findNextPendingStopAfter(currentStop.id);
          setSelectedStopId(next?.id || null);
          voice.announceStop(next, 'Esta parada já foi entregue. Avançando para:');
        } else {
          handleDeliverStop(currentStop.id, true);
        }
      } else {
        voice.speak('Não há paradas pendentes para dar baixa.');
      }
      return;
    }

    if (action.type === 'mark_absent') {
      if (currentStop) {
        handleMarkStopAbsent(currentStop.id, 'Cliente ausente', true);
      }
      return;
    }

    if (action.type === 'assign_zone' && action.zoneId) {
      const targetZone = zoneLookup[action.zoneId];
      if (voiceTargetPkgId) {
        handleAssignPackageZone(voiceTargetPkgId, action.zoneId);
        const pkg = packages.find((p) => p.id === voiceTargetPkgId);
        voice.speak(
          `Pacote de ${pkg?.buyerName || 'cliente'} guardado em ${targetZone?.label || action.zoneId}.`
        );
        setVoiceTargetPkgId(null);
      } else if (currentStop) {
        handleAssignStopZone(currentStop, action.zoneId);
        voice.speak(
          `Parada ${currentStop.stopNumber} organizada em ${targetZone?.label || action.zoneId}.`
        );
      }
      return;
    }

    if (action.type === 'next_stop') {
      if (currentStop) {
        const next = findNextPendingStopAfter(currentStop.id);
        setSelectedStopId(next?.id || null);
        voice.announceStop(next, 'Avançando para:');
      }
      return;
    }

    if (action.type === 'repeat_current') {
      voice.announceStop(currentStop);
      return;
    }

    if (action.type === 'open_whatsapp') {
      setActiveTab('whatsapp');
      voice.speak('Abrindo painel do WhatsApp com número dos pedidos.');
      return;
    }

    voice.speak(
      `Comando "${action.transcript}" não reconhecido. Diga Entregue, Ausente, Porta-malas, Banco da frente ou Próximo.`
    );
  };

  // Filtered stops for the scrollable list below the hero
  const filteredStops = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return stops.filter((stop) => {
      if (statusFilter === 'pending' && stop.status === 'completed') return false;
      if (statusFilter === 'completed' && stop.status !== 'completed') return false;
      if (statusFilter === 'grouped' && stop.packages.length <= 1) return false;
      if (!q) return true;
      return (
        stop.primaryAddress.toLowerCase().includes(q) ||
        stop.neighborhood.toLowerCase().includes(q) ||
        stop.packages.some(
          (p) =>
            p.buyerName.toLowerCase().includes(q) ||
            p.orderNumber.toLowerCase().includes(q)
        )
      );
    });
  }, [stops, searchQuery, statusFilter]);

  const deliveredPackagesCount = useMemo(
    () => packages.filter((p) => p.status === 'delivered').length,
    [packages]
  );
  const absentPackagesCount = useMemo(
    () => packages.filter((p) => p.status === 'absent' || p.status === 'problem').length,
    [packages]
  );

  const pendingPackagesCount = packages.length - deliveredPackagesCount;
  const remainingStopsCount = useMemo(
    () => stops.filter((s) => s.status !== 'completed').length,
    [stops]
  );
  const completedStopsCount = stops.length - remainingStopsCount;

  const archiveCurrentRouteToHistory = useCallback(() => {
    if (packages.length === 0) return;
    const sig = `${packages.length}:${deliveredPackagesCount}:${absentPackagesCount}:${packages
      .map((p) => `${p.id}-${p.status}`)
      .join('|')}`;
    if (lastArchivedSignatureRef.current === sig) return;
    lastArchivedSignatureRef.current = sig;

    const now = new Date();
    const dateStr = now.toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    const timeStr = now.toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
    const cityLabel =
      packages.find((p) => p.city)?.city ||
      packages.find((p) => p.neighborhood)?.neighborhood ||
      'Rota Local';

    const entry: CompletedRouteHistoryEntry = {
      id: `hist-${Date.now()}`,
      finishedAtIso: now.toISOString(),
      finishedAtLabel: `${dateStr} às ${timeStr}`,
      driverName,
      vehicleModel: fuelProfile.vehicleModel,
      cityLabel,
      totalPackages: packages.length,
      deliveredPackages: deliveredPackagesCount,
      absentPackages: absentPackagesCount,
      totalStops: stops.length,
      completedStops: completedStopsCount,
      stopsSavedByGrouping: summary.stopsSavedByGrouping,
      totalDistanceKm: fuelForecast.totalRouteKm,
      journeySeconds: (() => {
        const elapsed = routeStartedAt
          ? Math.max(0, Math.floor((Date.now() - routeStartedAt) / 1000))
          : 0;
        return elapsed >= 10 ? elapsed : summary.totalDurationSeconds;
      })(),
      fuelLitersUsed: fuelForecast.litersTotalRoute,
      fuelUnitLabel: fuelForecast.unitLabel,
      fuelCostBrl: fuelForecast.costTotalRouteBrl,
      savedFuelCostBrl: fuelSavings.savedCostBrl,
      packagesSnapshot: packages.map((p) => ({ ...p })),
    };

    setRouteHistory((prev) => [entry, ...prev].slice(0, 100));
  }, [
    packages,
    deliveredPackagesCount,
    absentPackagesCount,
    driverName,
    fuelProfile.vehicleModel,
    stops.length,
    completedStopsCount,
    summary.stopsSavedByGrouping,
    summary.totalDurationSeconds,
    fuelForecast.totalRouteKm,
    fuelForecast.litersTotalRoute,
    fuelForecast.unitLabel,
    fuelForecast.costTotalRouteBrl,
    fuelSavings.savedCostBrl,
    routeStartedAt,
  ]);

  // Automatically archive route and open the Route Summary Modal when the final pending stop is completed
  const prevRemainingStopsRef = useRef<number>(remainingStopsCount);
  useEffect(() => {
    if (
      prevRemainingStopsRef.current > 0 &&
      remainingStopsCount === 0 &&
      packages.length > 0
    ) {
      setRouteStarted(false);
      archiveCurrentRouteToHistory();
      setSummaryModalOpen(true);
    }
    prevRemainingStopsRef.current = remainingStopsCount;
  }, [remainingStopsCount, packages.length, archiveCurrentRouteToHistory]);

  const handleStartRoute = useCallback(() => {
    const firstPending = stops.find((s) => s.status !== 'completed') || stops[0] || null;
    setActiveTab('route');
    setRouteStarted(true);
    setRouteStartedAt((prev) => prev ?? Date.now());
    if (firstPending) {
      setSelectedStopId(firstPending.id);
    }
    voice.announceStop(firstPending, 'Rota iniciada.');
  }, [stops, voice]);

  const handlePauseRoute = useCallback(() => {
    setRouteStarted(false);
    voice.speak('Rota pausada.');
  }, [voice]);

  const handleFinishRouteEarly = useCallback(() => {
    setRouteStarted(false);
    archiveCurrentRouteToHistory();
    setSummaryModalOpen(true);
  }, [archiveCurrentRouteToHistory]);

  const handleExitFinishedRoute = useCallback(() => {
    archiveCurrentRouteToHistory();
    setSummaryModalOpen(false);
    setRouteStarted(false);
    setRouteStartedAt(null);
    setGoogleRouteOverride(null);
    setCustomStartPoint(null);
    setPickingStartMode(false);
    setSelectedStopId(null);
    setPackages([]);
    setRouteNotice('Rota encerrada, salva no histórico e removida do mapa.');
  }, [archiveCurrentRouteToHistory]);

  const handleOpenRouteHistory = useCallback(() => {
    setSummaryModalOpen(false);
    setImportSection('history');
    setActiveTab('import');
  }, []);

  const handleSelectStopFromMap = useCallback((stopId: string) => {
    setSelectedStopId(stopId);
    // Scroll the selected stop smoothly into view inside the scrollable orders pane
    requestAnimationFrame(() => {
      const el = stopRowRefs.current[stopId];
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }, []);

  const cycleMobileMapSize = useCallback(() => {
    setMobileMapSize((prev) =>
      prev === 'normal' ? 'expanded' : prev === 'expanded' ? 'compact' : 'normal'
    );
  }, []);

  const handlePickStartLocation = useCallback((latLng: { lat: number; lng: number }) => {
    setCustomStartPoint({
      lat: latLng.lat,
      lng: latLng.lng,
      label: 'Início escolhido no mapa',
    });
    setPickingStartMode(false);
    setGoogleRouteOverride(null);
    setSelectedStopId(null);
    setRouteNotice('Rota recalculada a partir do novo ponto de início escolhido no mapa.');
  }, []);

  const handlePickStartStop = useCallback(
    (stopId: string) => {
      const target = stops.find((s) => s.id === stopId);
      if (!target) return;
      setCustomStartPoint({
        lat: target.lat,
        lng: target.lng,
        label: target.primaryAddress,
        stopId: target.id,
      });
      setPickingStartMode(false);
      setGoogleRouteOverride(null);
      setSelectedStopId(target.id);
      setRouteNotice(`Rota recalculada iniciando por: ${target.primaryAddress}.`);
    },
    [stops]
  );

  const handleResetOrigin = useCallback(() => {
    setCustomStartPoint(null);
    setPickingStartMode(false);
    setGoogleRouteOverride(null);
    setRouteNotice('Ponto de início padrão restaurado.');
  }, []);

  const isRouteSplitView = activeTab === 'route';

  return (
    <div className="flex flex-col min-h-screen pb-20 md:pb-8 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Google Maps Platform Demo Key Quota Banner (Case A) */}
      {quotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* Strict 3-Zone Top Bar Contract: [Brand] — [5 Nav Links] — [Install & Primary CTA] */}
      <header className="sticky top-0 z-30 h-14 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-[1440px] mx-auto h-full px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-6">
          {/* Zone 1: Single-element brand wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('route')}
            className="text-base sm:text-lg font-extrabold tracking-tight text-slate-950 dark:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Apoio ao Entregador
          </button>

          {/* Zone 2: Navigation links including Baixar App */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {[
              { id: 'import', label: 'Importar' },
              { id: 'route', label: 'Rota & Mapa' },
              { id: 'vehicle', label: 'Carro & Combustível' },
              { id: 'whatsapp', label: 'WhatsApp' },
              { id: 'download', label: 'Baixar App' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'import') {
                    setImportSection('spreadsheet');
                  }
                  setActiveTab(item.id as AppTab);
                }}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 inline-flex items-center gap-1.5 ${
                  item.id === 'download'
                    ? activeTab === 'download'
                      ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400 font-extrabold'
                      : 'border-transparent text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 font-bold'
                    : activeTab === item.id
                    ? 'border-blue-600 text-slate-950 dark:text-white font-semibold'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white'
                }`}
              >
                {item.id === 'download' && <Download className="w-4 h-4" />}
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          {/* Zone 3: Install App & Primary Scanner CTA */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="min-h-[36px] sm:min-h-[40px] px-2.5 sm:px-4 py-1.5 sm:py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ScanLine className="w-4 h-4 shrink-0" />
              <span>Escanear</span>
            </button>
          </div>
        </div>
      </header>

      {/* High-Visibility Download Bar directly below the header (hidden on route tab so map + addresses below map sit high on screen) */}
      {activeTab !== 'download' && activeTab !== 'route' && (
        <div className="bg-emerald-600 text-white px-3 sm:px-6 py-2 shrink-0 shadow-xs">
          <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold">
              <Smartphone className="w-4 h-4 shrink-0" />
              <span>
                Instale ou baixe o aplicativo <strong>Apoio ao Entregador</strong> no seu celular ou computador:
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const name = downloadPortableOfflineApp(packages);
                  setRouteNotice(
                    `Aplicativo "${name}" baixado com sucesso! Abra o arquivo nos seus Downloads.`
                  );
                }}
                className="min-h-[32px] px-3 py-1 rounded-lg bg-white text-emerald-800 hover:bg-emerald-50 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shadow-xs"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Baixar App Agora (1 Clique)</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('download')}
                className="min-h-[32px] px-2.5 py-1 rounded-lg bg-emerald-800/80 hover:bg-emerald-900 text-white border border-emerald-400/40 text-xs font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <span>Opções & APK</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Workspace Utility & KPI Strip (hidden on route tab where it lives compactly in the route bar) */}
      {!isRouteSplitView && (
        <div className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              <span>
                <strong className="text-slate-950 dark:text-white font-mono">
                  {deliveredPackagesCount}/{packages.length}
                </strong>{' '}
                pacotes entregues
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-slate-950 dark:text-white font-mono">
                  {summary.totalStops}
                </strong>{' '}
                paradas ({' '}
                <strong className="text-emerald-700 dark:text-emerald-400 font-mono">
                  -{summary.stopsSavedByGrouping}
                </strong>{' '}
                economizadas)
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">
                {formatDistance(summary.totalDistanceMeters)} ·{' '}
                {formatDuration(summary.totalDurationSeconds)}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                className="min-h-[34px] min-w-[34px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                title={darkMode ? 'Modo Dia (Alto Contraste Solar)' : 'Modo Noturno'}
                aria-label={darkMode ? 'Ativar modo claro' : 'Ativar modo escuro'}
              >
                {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <main
        className={
          isRouteSplitView
            ? 'flex-1 flex flex-col w-full'
            : 'flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5'
        }
      >
        {activeTab === 'route' && (
          <div className="flex-1 flex flex-col w-full">
            {/* Organized 2-Row Compact Route Header (zero wrapping collisions or overlap) */}
            <section className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-5 py-2 space-y-1.5">
              {/* Row 1: Route Status + Primary Actions */}
              <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <h1 className="text-sm sm:text-base font-extrabold text-slate-950 dark:text-white tracking-tight whitespace-nowrap truncate">
                    {routeStarted ? 'Rota em Andamento' : 'Rota Pronta'}
                  </h1>
                  <RouteElapsedTimer startedAt={routeStartedAt} running={routeStarted} />
                </div>

                <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                  <select
                    id="proximity-select"
                    aria-label="Modo de agrupamento"
                    value={proximityRadius}
                    onChange={(e) => {
                      setProximityRadius(Number(e.target.value));
                      setGoogleRouteOverride(null);
                    }}
                    className="min-h-[36px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] sm:text-xs font-semibold text-slate-900 dark:text-white max-w-[148px] sm:max-w-none"
                    title="Modo de agrupamento de paradas"
                  >
                    <option value={0}>Agrupar: Só nº iguais</option>
                    <option value={45}>Agrupar: Vizinhos (45m)</option>
                    <option value={90}>Agrupar: Quadra (90m)</option>
                  </select>

                  <button
                    type="button"
                    onClick={handleOptimizeWithGoogleTraffic}
                    disabled={isOptimizingGoogle || pendingPackagesCount === 0}
                    className="min-h-[36px] px-2.5 sm:px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                    title="Otimizar sequência das paradas para diminuir o tempo total da rota"
                  >
                    {isOptimizingGoogle ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{summary.usedGoogleTraffic ? 'Recalcular Tempo' : 'Otimizar Tempo'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleOpenRouteHistory}
                    className="min-h-[36px] px-2.5 sm:px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                    title="Ver Histórico de Rotas Finalizadas"
                  >
                    <History className="w-3.5 h-3.5 text-blue-600" />
                    <span className="hidden sm:inline">Histórico</span>
                    <span className="font-mono text-[11px]">({routeHistory.length})</span>
                  </button>

                  {remainingStopsCount === 0 && packages.length > 0 ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setSummaryModalOpen(true)}
                        className="min-h-[36px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Rota Finalizada</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleExitFinishedRoute}
                        className="min-h-[36px] px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer whitespace-nowrap"
                        title="Sair da rota concluída e remover os pinos do mapa"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>Sair da Rota</span>
                      </button>
                    </>
                  ) : !routeStarted ? (
                    <>
                      <button
                        type="button"
                        onClick={handleStartRoute}
                        disabled={pendingPackagesCount === 0}
                        className="min-h-[36px] px-3.5 sm:px-4 rounded-lg bg-blue-600 hover:bg-blue-700 active:scale-[0.99] text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-40 whitespace-nowrap"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Iniciar Rota</span>
                      </button>
                      {packages.length > 0 && (
                        <button
                          type="button"
                          onClick={handleFinishRouteEarly}
                          className="min-h-[36px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
                          title="Finalizar rota atual, salvar no histórico e ver resumo"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Rota Finalizada</span>
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      {currentStop && (
                        <a
                          href={`https://www.google.com/maps/dir/?api=1&destination=${currentStop.lat},${currentStop.lng}&travelmode=driving`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[36px] px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                        >
                          <Navigation className="w-3.5 h-3.5" />
                          <span>GPS #{currentStop.stopNumber}</span>
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={handlePauseRoute}
                        className="min-h-[36px] px-2.5 sm:px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Pause className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Pausar</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleFinishRouteEarly}
                        className="min-h-[36px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
                        title="Finalizar jornada e exibir resumo da rota"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Rota Finalizada</span>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => setDarkMode((d) => !d)}
                    className="min-h-[36px] min-w-[36px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                    title={darkMode ? 'Modo Dia' : 'Modo Noturno'}
                    aria-label={darkMode ? 'Ativar modo claro' : 'Ativar modo escuro'}
                  >
                    {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Row 2: Dedicated Route Time & Progress Strip (Cleanly positioned outside the map so it never overlaps) */}
              <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-2 overflow-x-auto pb-0.5 text-xs text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap">
                <div className="flex items-center gap-2 sm:gap-3">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-blue-50 dark:bg-blue-950/60 border border-blue-200/80 dark:border-blue-800/80 font-mono font-bold text-blue-700 dark:text-blue-300 shrink-0">
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {routeTiming.remainingDurationSeconds > 0
                        ? `Tempo de Rota: ${formatDuration(routeTiming.remainingDurationSeconds)} · Término ~${routeTiming.finishTime}`
                        : 'Tempo de Rota: Concluída'}
                    </span>
                  </span>
                  <span className="shrink-0">
                    <strong className="text-slate-950 dark:text-white font-mono">
                      {deliveredPackagesCount}/{packages.length}
                    </strong>{' '}
                    entregues
                  </span>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                    ·
                  </span>
                  <span className="shrink-0">
                    <strong className="text-slate-950 dark:text-white font-mono">
                      {remainingStopsCount}
                    </strong>{' '}
                    paradas restantes
                  </span>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                    ·
                  </span>
                  <span className="font-mono shrink-0">
                    {formatDistance(summary.totalDistanceMeters)}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setVehicleSection('fuel');
                      setActiveTab('vehicle');
                    }}
                    className={`inline-flex items-center gap-1 font-mono font-semibold transition-colors cursor-pointer shrink-0 ${
                      fuelForecast.urgency === 'critical'
                        ? 'text-rose-700 dark:text-rose-400 hover:underline'
                        : fuelForecast.urgency === 'soon'
                        ? 'text-amber-700 dark:text-amber-400 hover:underline'
                        : 'text-slate-700 dark:text-slate-300 hover:text-blue-600'
                    }`}
                    title="Abrir calculadora de combustível e trajeto"
                  >
                    <Fuel className="w-3 h-3 shrink-0" />
                    <span>
                      R$ {fuelForecast.costTotalRouteBrl.toFixed(2).replace('.', ',')}
                      {fuelForecast.needsRefuelDuringTodayRoute
                        ? fuelForecast.refuelBeforeStopNumber
                          ? ` · Abastecer antes da #${fuelForecast.refuelBeforeStopNumber}`
                          : ' · Abastecer hoje'
                        : ` · ${fuelForecast.estimatedRefuelDateLabel}`}
                    </span>
                  </button>
                  {summary.timeSavedMinutes > 0 && remainingStopsCount > 0 && (
                    <>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                        ·
                      </span>
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400 shrink-0 font-mono">
                        -{summary.timeSavedMinutes} min
                      </span>
                    </>
                  )}
                  {summary.stopsSavedByGrouping > 0 && (
                    <>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                        ·
                      </span>
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
                        -{summary.stopsSavedByGrouping} agrupadas
                      </span>
                    </>
                  )}
                </div>
              </div>

              {routeNotice && (
                <div className="max-w-[1440px] mx-auto text-xs text-blue-700 dark:text-blue-400 font-medium truncate">
                  {routeNotice}
                </div>
              )}
            </section>

            {/* VERTICAL STACKED WORKSPACE: Interactive Map on Top + Full Visible Addresses List Directly Below the Map */}
            <div className="flex-1 flex flex-col max-w-[1440px] w-full mx-auto">
              {/* TOP PANE: Interactive Map with Controllable Height so Addresses Below Are Always Visible */}
              <div
                className={`relative w-full shrink-0 border-b border-slate-200 dark:border-slate-800 transition-all duration-200 ${
                  mobileMapSize === 'expanded'
                    ? 'h-[390px] sm:h-[460px]'
                    : mobileMapSize === 'compact'
                    ? 'h-[160px] sm:h-[190px]'
                    : 'h-[240px] sm:h-[290px]'
                }`}
              >
                <RouteMapView
                  apiKey={mapsApiKey}
                  origin={effectiveOrigin}
                  showOriginMarker={showOriginMarker}
                  isCustomOrigin={Boolean(customStartPoint)}
                  pickingStartMode={pickingStartMode}
                  stops={stops}
                  activeStopId={currentStop?.id || null}
                  zones={zones}
                  encodedPolyline={summary.encodedPolyline}
                  onSelectStop={handleSelectStopFromMap}
                  onTogglePickingStart={() => setPickingStartMode((v) => !v)}
                  onPickStartLocation={handlePickStartLocation}
                  onPickStartStop={handlePickStartStop}
                  onResetOrigin={handleResetOrigin}
                  onQuotaExceeded={() => setQuotaExceeded(true)}
                />
              </div>

              {/* BOTTOM PANE DIRECTLY BELOW THE MAP: Full-Width Visible Addresses & Stops List */}
              <section
                aria-label="Endereços da rota abaixo do mapa"
                className="flex-1 flex flex-col bg-white dark:bg-slate-900 border-x border-b border-slate-200 dark:border-slate-800 rounded-b-xl shadow-xs"
              >
                {/* Compact Header Bar Directly Below the Map */}
                <div className="px-3 sm:px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 p-0.5 bg-slate-200/70 dark:bg-slate-800 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setRoutePaneView('list')}
                      className={`px-3 py-1.5 text-xs font-bold rounded-md inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                        routePaneView === 'list'
                          ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                      }`}
                    >
                      <ListOrdered className="w-3.5 h-3.5 text-blue-600" />
                      <span>Endereços da Rota ({stops.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRoutePaneView('current')}
                      className={`px-3 py-1.5 text-xs font-bold rounded-md inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                        routePaneView === 'current'
                          ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                      }`}
                    >
                      <Radio className="w-3.5 h-3.5 text-blue-600" />
                      <span>Parada Atual & Voz</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {currentStop && routePaneView === 'list' && (
                      <button
                        type="button"
                        onClick={() => handleDeliverStop(currentStop.id, true)}
                        disabled={currentStop.status === 'completed'}
                        className="min-h-[32px] px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                        title={`Dar baixa rápida na Parada #${currentStop.stopNumber}`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Dar Baixa #{currentStop.stopNumber}</span>
                      </button>
                    )}

                    {/* Map height toggle so driver can make map smaller or larger on any screen */}
                    <button
                      type="button"
                      onClick={cycleMobileMapSize}
                      className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      title="Ajustar altura do mapa para ver mais endereços abaixo"
                    >
                      {mobileMapSize === 'expanded' ? (
                        <>
                          <Minimize2 className="w-3.5 h-3.5" />
                          <span>Reduzir Mapa</span>
                        </>
                      ) : mobileMapSize === 'normal' ? (
                        <>
                          <Minimize2 className="w-3.5 h-3.5" />
                          <span>Mais Endereços</span>
                        </>
                      ) : (
                        <>
                          <Maximize2 className="w-3.5 h-3.5" />
                          <span>Aumentar Mapa</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {routePaneView === 'list' ? (
                  <div className="flex-1 flex flex-col">
                    {/* Single-Row Compact Search & Status Filters so Addresses Appear Immediately Below */}
                    <div className="px-3 sm:px-4 py-2 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900">
                      <div className="relative flex-1 min-w-[200px]">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Buscar endereço, rua, bairro, comprador ou pedido..."
                          className="w-full min-h-[34px] pl-8 pr-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg">
                          {[
                            { id: 'all', label: `Todas (${stops.length})` },
                            { id: 'pending', label: 'Pendentes' },
                            { id: 'grouped', label: 'Agrupadas' },
                            { id: 'completed', label: 'Feitas' },
                          ].map((f) => (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => setStatusFilter(f.id as typeof statusFilter)}
                              className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                                statusFilter === f.id
                                  ? 'bg-white dark:bg-slate-900 text-slate-950 dark:text-white shadow-sm'
                                  : 'text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              {f.label}
                            </button>
                          ))}
                        </div>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums whitespace-nowrap">
                          {filteredStops.length} {filteredStops.length === 1 ? 'endereço' : 'endereços'}
                        </span>
                      </div>
                    </div>

                    {/* UNCLIPPED VISIBLE ADDRESSES LIST DIRECTLY BELOW THE MAP (Paginated for instant smooth scrolling) */}
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 px-3 sm:px-4">
                      {filteredStops.slice(0, visibleStopsCount).map((stop) => {
                        const isActive = currentStop?.id === stop.id;
                        const zone = zoneLookup[stop.primaryZone] || zoneLookup.unassigned;
                        const buyersSummary = stop.packages
                          .map((p) => p.buyerName)
                          .filter((v, i, arr) => arr.indexOf(v) === i)
                          .join(', ');
                        const ordersSummary = stop.packages
                          .map((p) => p.orderNumber)
                          .join(' · ');
                        const locationSubtitle = [stop.neighborhood, stop.city]
                          .filter(Boolean)
                          .join(' · ');

                        return (
                          <div
                            key={stop.id}
                            ref={(el) => {
                              stopRowRefs.current[stop.id] = el;
                            }}
                            className={`py-3 transition-colors ${
                              isActive
                                ? 'bg-blue-50/80 dark:bg-blue-950/40 -mx-3 sm:-mx-4 px-3 sm:px-4 border-l-4 border-l-blue-600'
                                : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <div className="w-full flex items-start justify-between gap-2.5 text-left">
                              <button
                                type="button"
                                onClick={() => setSelectedStopId(stop.id)}
                                className="flex-1 flex items-start gap-2.5 min-w-0 text-left cursor-pointer"
                              >
                                <span
                                  className="w-8 h-8 rounded-lg font-mono text-xs font-bold flex items-center justify-center shrink-0 tabular-nums mt-0.5 shadow-xs"
                                  style={{
                                    backgroundColor:
                                      stop.status === 'completed'
                                        ? '#059669'
                                        : stop.status === 'issue'
                                        ? '#D97706'
                                        : zone.colorHex,
                                    color:
                                      stop.status === 'completed' || stop.status === 'issue'
                                        ? '#FFFFFF'
                                        : zone.textOnColor,
                                  }}
                                >
                                  {stop.status === 'completed' ? '✓' : stop.stopNumber}
                                </span>

                                <div className="min-w-0 flex-1">
                                  <div
                                    className={`text-sm sm:text-base font-extrabold leading-snug break-words ${
                                      stop.status === 'completed'
                                        ? 'line-through text-slate-400'
                                        : 'text-slate-950 dark:text-white'
                                    }`}
                                  >
                                    {stop.primaryAddress}
                                  </div>
                                  {locationSubtitle && (
                                    <div className="text-xs font-medium text-slate-600 dark:text-slate-300 mt-0.5">
                                      {locationSubtitle}
                                    </div>
                                  )}
                                  <div className="text-xs text-slate-600 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5 mt-0.5">
                                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                                      {buyersSummary}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      {stop.packages.length}{' '}
                                      {stop.packages.length > 1 ? 'pacotes' : 'pacote'}
                                    </span>
                                    {stop.packages.length > 1 && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400 font-semibold">
                                          <Users className="w-3 h-3" />
                                          {stop.isProximityGrouped
                                            ? `Agrupado (${stop.proximityMeters}m)`
                                            : stop.isMultiBuyer
                                            ? 'Mesmo nº (vários clientes)'
                                            : 'Mesmo nº'}
                                        </span>
                                      </>
                                    )}
                                  </div>
                                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                                    {ordersSummary} · {zone.shortLabel}
                                  </div>
                                </div>
                              </button>

                              <div className="text-right shrink-0 flex flex-col items-end gap-1.5">
                                <div className="font-mono text-xs tabular-nums">
                                  <div className="text-slate-700 dark:text-slate-300 flex items-center justify-end gap-1">
                                    {stop.status === 'completed' ? (
                                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                    ) : (
                                      <Clock className="w-3 h-3 text-slate-400" />
                                    )}
                                    <span>{stop.etaTime}</span>
                                  </div>
                                  <div className="text-[11px] text-slate-400">
                                    {formatDistance(stop.legDistanceMeters)}
                                  </div>
                                </div>

                                {stop.status !== 'completed' && !isActive && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeliverStop(stop.id, true)}
                                    className="min-h-[28px] px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                  >
                                    <CheckCircle2 className="w-3 h-3" />
                                    <span>Entregar</span>
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Quick inline actions on the selected/active stop */}
                            {isActive && (
                              <div className="mt-2.5 pl-10 flex flex-wrap items-center gap-1.5">
                                {stop.status !== 'completed' && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleDeliverStop(stop.id, true)}
                                      className="min-h-[34px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                    >
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      <span>Entregar</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleMarkStopAbsent(stop.id, 'Cliente ausente', true)
                                      }
                                      className="min-h-[34px] px-2.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-xs font-semibold cursor-pointer whitespace-nowrap"
                                    >
                                      Ausente
                                    </button>
                                  </>
                                )}
                                <a
                                  href={`https://www.google.com/maps/dir/?api=1&destination=${stop.lat},${stop.lng}&travelmode=driving`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-400 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                                >
                                  <Navigation className="w-3 h-3" />
                                  <span>GPS</span>
                                </a>
                                <button
                                  type="button"
                                  onClick={() => setRoutePaneView('current')}
                                  className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                >
                                  <SlidersHorizontal className="w-3 h-3" />
                                  <span>Pacotes / Voz</span>
                                </button>
                                {stop.stopNumber > 1 && stop.status !== 'completed' && (
                                  <button
                                    type="button"
                                    onClick={() => handlePickStartStop(stop.id)}
                                    className="min-h-[34px] px-2.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                    title="Recalcular a rota começando por esta parada"
                                  >
                                    <Flag className="w-3 h-3" />
                                    <span>Iniciar por aqui</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {filteredStops.length > visibleStopsCount && (
                        <div className="py-4 flex justify-center">
                          <button
                            type="button"
                            onClick={() => setVisibleStopsCount((c) => c + 40)}
                            className="min-h-[40px] px-4 py-2 rounded-xl border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 text-xs font-extrabold hover:bg-blue-100 cursor-pointer"
                          >
                            Mostrar mais endereços (+40 · exibindo {visibleStopsCount} de {filteredStops.length})
                          </button>
                        </div>
                      )}

                      {filteredStops.length === 0 && (
                        <div className="py-10 px-4 text-center space-y-3">
                          <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                            {packages.length === 0
                              ? 'Nenhuma rota ativa no mapa. A rota anterior foi finalizada e arquivada no histórico.'
                              : 'Nenhuma parada encontrada para este filtro.'}
                          </div>
                          {packages.length === 0 && (
                            <div className="flex flex-wrap items-center justify-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setImportSection('spreadsheet');
                                  setActiveTab('import');
                                }}
                                className="min-h-[38px] px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <FileSpreadsheet className="w-3.5 h-3.5" />
                                <span>Importar Nova Rota</span>
                              </button>
                              <button
                                type="button"
                                onClick={handleOpenRouteHistory}
                                className="min-h-[38px] px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <History className="w-3.5 h-3.5 text-blue-600" />
                                <span>Ver Histórico ({routeHistory.length})</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  /* CURRENT STOP & VOICE COPILOT PANE */
                  <div className="p-3 sm:p-4 bg-slate-50/70 dark:bg-slate-950/40">
                    <CurrentStopHero
                      currentStop={currentStop}
                      allStops={stops}
                      zones={zones}
                      whatsappTemplate={whatsappTemplate}
                      driverName={driverName}
                      isListening={voice.isListening}
                      continuousMode={voice.continuousMode}
                      voiceEnabled={voice.voiceEnabled}
                      speakVehicleZone={voice.speakVehicleZone}
                      isSpeaking={voice.isSpeaking}
                      lastTranscript={voice.lastTranscript}
                      lastFeedback={voice.lastFeedback}
                      speechSupported={voice.speechSupported}
                      onToggleVoiceEnabled={() => voice.setVoiceEnabled((v) => !v)}
                      onToggleSpeakVehicleZone={() => voice.setSpeakVehicleZone((v) => !v)}
                      onStartVoiceOnce={() => {
                        setVoiceTargetPkgId(null);
                        voice.startListening(false);
                      }}
                      onToggleContinuousVoice={() => {
                        setVoiceTargetPkgId(null);
                        if (voice.continuousMode) {
                          voice.stopListening();
                        } else {
                          voice.startListening(true);
                          voice.announceStop(currentStop, 'Modo mãos-livres ativado.');
                        }
                      }}
                      onRepeatCurrentStop={() => voice.announceStop(currentStop)}
                      onSimulateCommand={(cmd) => {
                        setVoiceTargetPkgId(null);
                        voice.simulateVoiceCommand(cmd);
                      }}
                      onDeliverStop={(stopId) => handleDeliverStop(stopId, true)}
                      onMarkStopAbsent={(stopId, reason) =>
                        handleMarkStopAbsent(stopId, reason, true)
                      }
                      onUpdatePackageStatus={handleUpdatePackageStatus}
                      onAssignPackageZone={handleAssignPackageZone}
                      onMarkWhatsAppSent={handleMarkWhatsAppSent}
                      onSelectStop={(id) => setSelectedStopId(id)}
                      onFinishRoute={handleFinishRouteEarly}
                      onExitFinishedRoute={handleExitFinishedRoute}
                      onOpenHistory={handleOpenRouteHistory}
                      onOpenImport={() => {
                        setImportSection('spreadsheet');
                        setActiveTab('import');
                      }}
                    />
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        {activeTab === 'vehicle' && (
          <div className="max-w-5xl mx-auto space-y-5">
            {/* Clean 2-Tab Sub-Navigation inside Carro & Combustível */}
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setVehicleSection('fuel')}
                  className={`min-h-[38px] px-4 py-2 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    vehicleSection === 'fuel'
                      ? 'bg-slate-950 dark:bg-white text-white dark:text-slate-950 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Fuel className="w-3.5 h-3.5" />
                  <span>Combustível & Trajeto</span>
                </button>
                <button
                  type="button"
                  onClick={() => setVehicleSection('cargo')}
                  className={`min-h-[38px] px-4 py-2 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    vehicleSection === 'cargo'
                      ? 'bg-slate-950 dark:bg-white text-white dark:text-slate-950 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-950 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Car className="w-3.5 h-3.5" />
                  <span>Organização da Carga ({packages.length})</span>
                </button>
              </div>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400 px-2 tabular-nums">
                {fuelProfile.vehicleModel} · R${' '}
                {fuelForecast.costTotalRouteBrl.toFixed(2).replace('.', ',')}/dia
              </span>
            </div>

            {vehicleSection === 'fuel' ? (
              <FuelEstimatorPanel
                profile={fuelProfile}
                forecast={fuelForecast}
                onChangeProfile={setFuelProfile}
                onQuotaExceeded={() => setQuotaExceeded(true)}
              />
            ) : (
              <VehicleOrganizerPanel
                packages={packages}
                stops={stops}
                zones={zones}
                isListening={voice.isListening}
                lastTranscript={voice.lastTranscript}
                onAssignPackageZone={handleAssignPackageZone}
                onUpdateZoneColor={handleUpdateZoneColor}
                onAutoOrganizeByRoute={handleAutoOrganizeByRoute}
                onStartVoiceForPackage={(pkgId) => {
                  setVoiceTargetPkgId(pkgId);
                  voice.startListening(false);
                }}
                onStopVoice={() => {
                  setVoiceTargetPkgId(null);
                  voice.stopListening();
                }}
                activeVoicePackageId={voiceTargetPkgId}
              />
            )}
          </div>
        )}

        {activeTab === 'import' && (
          <ImportModalPanel
            existingPackages={packages}
            routeHistory={routeHistory}
            initialSection={importSection}
            onImportPackages={(imported, replace) => {
              setGoogleRouteOverride(null);
              if (replace) {
                setCustomStartPoint(null);
                setRouteStarted(false);
                setRouteStartedAt(null);
              }
              setSelectedStopId(null);
              setPackages((prev) =>
                mergeAndUpdatePackagesWithContacts(prev, imported, replace).packages
              );
              setActiveTab('route');
            }}
            onSyncPackages={(updatedPackages) => {
              setGoogleRouteOverride(null);
              setPackages(updatedPackages);
            }}
            onGoToWhatsApp={() => setActiveTab('whatsapp')}
            onGoToRoute={() => setActiveTab('route')}
            onAddSinglePackage={(pkg) => {
              setGoogleRouteOverride(null);
              setPackages((prev) => [...prev, pkg]);
              setActiveTab('route');
            }}
            onRestoreDemoRoute={() => {
              setGoogleRouteOverride(null);
              setCustomStartPoint(null);
              setRouteStarted(false);
              setRouteStartedAt(null);
              setSelectedStopId(null);
              setPackages(SAMPLE_PACKAGES);
              setActiveTab('route');
            }}
            onDeleteHistoryEntry={(id) =>
              setRouteHistory((prev) => prev.filter((item) => item.id !== id))
            }
            onClearHistory={() => setRouteHistory([])}
            onQuotaExceeded={() => setQuotaExceeded(true)}
          />
        )}

        {activeTab === 'whatsapp' && (
          <WhatsAppCampaignPanel
            stops={stops}
            packages={packages}
            template={whatsappTemplate}
            driverName={driverName}
            onChangeTemplate={setWhatsappTemplate}
            onChangeDriverName={setDriverName}
            onMarkWhatsAppSent={handleMarkWhatsAppSent}
            onUpdatePackagePhone={handleUpdatePackagePhone}
            onUpdatePackages={(updated) => {
              setGoogleRouteOverride(null);
              setPackages(updated);
            }}
            onStartRouteNow={handleStartRoute}
          />
        )}

        {activeTab === 'download' && (
          <div className="max-w-4xl mx-auto space-y-5">
            <section className="bg-white dark:bg-slate-900 border-2 border-emerald-500/80 dark:border-emerald-600 rounded-2xl p-5 sm:p-6 space-y-4 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                    <Download className="w-6 h-6" />
                  </div>
                  <div>
                    <h1 className="text-lg sm:text-xl font-extrabold text-slate-950 dark:text-white">
                      Baixar Aplicativo — Apoio ao Entregador
                    </h1>
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-0.5">
                      Escolha abaixo como deseja baixar ou instalar o aplicativo no seu celular Android, iPhone ou computador.
                    </p>
                  </div>
                </div>
                <PWAInstallButton />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex flex-col justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-sm font-extrabold text-slate-950 dark:text-white flex items-center gap-1.5">
                      <Download className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>1. Baixar Aplicativo Portátil (Offline)</span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      Baixa imediatamente o arquivo do aplicativo (<strong>Apoio-ao-Entregador-App.html</strong>) com suas entregas atuais, botões de GPS (Google Maps) e disparo de WhatsApp para usar mesmo sem internet.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      downloadPortableOfflineApp(packages);
                    }}
                    className="w-full min-h-[46px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer shadow-sm"
                  >
                    <Download className="w-4 h-4" />
                    <span>Baixar Aplicativo Agora</span>
                  </button>
                </div>

                <div className="p-4 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 flex flex-col justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-sm font-extrabold text-slate-950 dark:text-white flex items-center gap-1.5">
                      <Smartphone className="w-4 h-4 text-blue-600 shrink-0" />
                      <span>2. Instalar na Tela Inicial / APK Android</span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      No Android (Chrome), toque no menu <strong>⋮</strong> do navegador e em <strong>"Instalar aplicativo"</strong>, ou utilize o painel abaixo para baixar e abrir a <strong>APK Flutuante</strong>.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <PWAInstallButton />
                  </div>
                </div>
              </div>
            </section>

            <ApkCompanionPanel
              existingPackages={packages}
              onImportPackages={(imported, replace) => {
                setGoogleRouteOverride(null);
                setPackages((prev) =>
                  mergeAndUpdatePackagesWithContacts(prev, imported, replace).packages
                );
              }}
            />
          </div>
        )}
      </main>

      {/* Mobile Fixed Bottom Tab Bar (Thumb Zone, with Baixar App tab!) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 items-center">
        {[
          { id: 'import', label: 'Importar', icon: FileSpreadsheet },
          { id: 'route', label: 'Rota', icon: MapIcon },
          { id: 'vehicle', label: 'Carro', icon: Car },
          { id: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
          { id: 'download', label: 'Baixar App', icon: Download },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          const isDownloadTab = tab.id === 'download';
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                if (tab.id === 'import') {
                  setImportSection('spreadsheet');
                }
                setActiveTab(tab.id as AppTab);
              }}
              className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
                isDownloadTab
                  ? active
                    ? 'text-emerald-600 dark:text-emerald-400 font-extrabold'
                    : 'text-emerald-600 dark:text-emerald-400 font-bold'
                  : active
                  ? 'text-blue-600 dark:text-blue-400 font-bold'
                  : 'text-slate-500 dark:text-slate-400 font-medium'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[10px] sm:text-[11px] tracking-tight">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Package Label Scanner Modal */}
      <PackageScannerModal
        isOpen={scannerOpen}
        onClose={() => setScannerOpen(false)}
        existingPackages={packages}
        stops={stops}
        zones={zones}
        onAssignExistingZone={handleAssignPackageZone}
        onEnrichExistingPackage={handleEnrichExistingPackage}
        onAddScannedPackage={(pkg) => {
          setGoogleRouteOverride(null);
          setPackages((prev) => [...prev, pkg]);
        }}
        onSpeakFeedback={(text) => voice.speak(text)}
        onQuotaExceeded={() => setQuotaExceeded(true)}
      />

      {/* Route Completion Summary Modal */}
      <RouteSummaryModal
        isOpen={summaryModalOpen}
        onClose={() => setSummaryModalOpen(false)}
        onExitAndClearMap={handleExitFinishedRoute}
        onOpenHistory={handleOpenRouteHistory}
        onDownloadReport={() => downloadBuyersAndAddressesXlsx(packages)}
        onStartNewRoute={() => {
          handleExitFinishedRoute();
          setImportSection('spreadsheet');
          setActiveTab('import');
        }}
        vehicleModel={fuelProfile.vehicleModel}
        deliveredPackagesCount={deliveredPackagesCount}
        totalPackagesCount={packages.length}
        absentPackagesCount={absentPackagesCount}
        completedStopsCount={completedStopsCount}
        totalStopsCount={stops.length}
        stopsSavedByGrouping={summary.stopsSavedByGrouping}
        elapsedSeconds={
          summaryModalOpen && routeStartedAt
            ? Math.max(0, Math.floor((Date.now() - routeStartedAt) / 1000))
            : 0
        }
        estimatedDurationSeconds={summary.totalDurationSeconds}
        fuelForecast={fuelForecast}
        fuelSavings={fuelSavings}
      />
    </div>
  );
}
