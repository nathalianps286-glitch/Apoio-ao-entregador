import { DeliveryPackage, GroupedStop } from '../types/logistics';
import { haversineMeters } from './groupingAndRouting';

export type FuelType = 'gasolina' | 'etanol' | 'diesel' | 'gnv';

export interface GeoPointRef {
  lat: number;
  lng: number;
  formattedAddress?: string;
}

export interface VehicleFuelProfile {
  vehicleId?: string;
  vehicleModel: string;
  fuelType: FuelType;
  consumptionKmPerUnit: number; // km/L (or km/m³ for GNV)
  fuelPricePerUnit: number; // R$ per L (or m³)
  tankCapacityUnits: number; // Liters (or m³)
  currentTankPercent: number; // 0 - 100
  reserveAlertPercent: number; // e.g., 15%
  applyUrbanStopPenalty: boolean; // adjusts consumption for stop-and-go deliveries
  // Home & Cargo Pickup legs
  homeAddress?: string;
  homeCoords?: GeoPointRef | null;
  pickupAddress?: string;
  pickupCoords?: GeoPointRef | null;
  includeHomeAndPickupLegs?: boolean;
}

export interface VehiclePreset {
  id: string;
  label: string;
  fuelType: FuelType;
  consumptionKmPerUnit: number;
  tankCapacityUnits: number;
}

export const BRAZIL_VEHICLE_PRESETS: VehiclePreset[] = [
  {
    id: 'fiat-fiorino-14',
    label: 'Fiat Fiorino 1.4 Flex Evo (2014–2024)',
    fuelType: 'gasolina',
    consumptionKmPerUnit: 11.2,
    tankCapacityUnits: 55,
  },
  {
    id: 'fiat-strada-13',
    label: 'Fiat Strada 1.3 Firefly Flex',
    fuelType: 'gasolina',
    consumptionKmPerUnit: 12.6,
    tankCapacityUnits: 55,
  },
  {
    id: 'chevrolet-onix-10',
    label: 'Chevrolet Onix 1.0 Aspirado Flex',
    fuelType: 'gasolina',
    consumptionKmPerUnit: 13.5,
    tankCapacityUnits: 44,
  },
  {
    id: 'hyundai-hb20-10',
    label: 'Hyundai HB20 1.0 Kappa Flex',
    fuelType: 'gasolina',
    consumptionKmPerUnit: 13.3,
    tankCapacityUnits: 50,
  },
  {
    id: 'renault-kangoo-16',
    label: 'Renault Kangoo 1.6 SCe Flex',
    fuelType: 'gasolina',
    consumptionKmPerUnit: 10.6,
    tankCapacityUnits: 50,
  },
  {
    id: 'renault-master-23',
    label: 'Renault Master 2.3 dCi Furgão Diesel',
    fuelType: 'diesel',
    consumptionKmPerUnit: 9.6,
    tankCapacityUnits: 80,
  },
  {
    id: 'honda-cg-160',
    label: 'Honda CG 160 Start / Fan / Titan / Cargo Flex',
    fuelType: 'gasolina',
    consumptionKmPerUnit: 38.0,
    tankCapacityUnits: 16.1,
  },
];

export const DEFAULT_VEHICLE_FUEL_PROFILE: VehicleFuelProfile = {
  vehicleId: 'fiat-fiorino-14',
  vehicleModel: 'Fiat Fiorino 1.4 Flex Evo (2014–2024)',
  fuelType: 'gasolina',
  consumptionKmPerUnit: 11.2,
  fuelPricePerUnit: 5.89,
  tankCapacityUnits: 55,
  currentTankPercent: 60,
  reserveAlertPercent: 15,
  applyUrbanStopPenalty: true,
  homeAddress: '',
  homeCoords: null,
  pickupAddress: '',
  pickupCoords: null,
  includeHomeAndPickupLegs: true,
};

export interface FuelLegBreakdown {
  homeToPickupKm: number;
  pickupToFirstStopKm: number;
  homeToFirstStopKm: number;
  deliveryRouteKm: number;
  lastStopToHomeKm: number;
  extraTransitKm: number;
  preRouteTransitKm: number;
  hasHomeLeg: boolean;
  hasPickupLeg: boolean;
  litersDeliveryRoute: number;
  costDeliveryRouteBrl: number;
  litersExtraTransit: number;
  costExtraTransitBrl: number;
}

export interface FuelForecastResult {
  unitLabel: 'L' | 'm³';
  totalRouteKm: number; // Full day total km (Casa + Retirada + Entregas + Volta pra Casa)
  remainingRouteKm: number;
  nominalKmPerUnit: number;
  effectiveKmPerUnit: number;
  urbanPenaltyPercent: number;
  litersTotalRoute: number;
  litersRemainingRoute: number;
  costTotalRouteBrl: number;
  costRemainingRouteBrl: number;
  costPerStopBrl: number;
  costPerPackageBrl: number;
  currentTankLiters: number;
  reserveLiters: number;
  usableLitersBeforeReserve: number;
  currentTotalRangeKm: number;
  safeRangeBeforeReserveKm: number;
  litersAfterRoute: number;
  tankPercentAfterRoute: number;
  needsRefuelDuringTodayRoute: boolean;
  needsRefuelOnReturnHome: boolean;
  refuelBeforeStopNumber: number | null;
  refuelBeforeStopAddress: string | null;
  kmUntilRefuel: number;
  estimatedRoutesBeforeRefuel: number;
  estimatedRefuelDateLabel: string;
  urgency: 'ok' | 'soon' | 'critical';
  headlineMessage: string;
  detailMessage: string;
  legs: FuelLegBreakdown;
}

const URBAN_ROAD_TORTUOSITY = 1.28;

function roadKmBetween(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const straightMeters = haversineMeters(a, b);
  return Number(((straightMeters * URBAN_ROAD_TORTUOSITY) / 1000).toFixed(2));
}

/**
 * Delivery-aware Fuel Consumption & Refuel Forecast Algorithm.
 *
 * Models:
 * 1. Base vehicle consumption (km/L or km/m³).
 * 2. Complete driver day:
 *    - Casa -> Local de Retirada da Carga (nominal urban consumption)
 *    - Local de Retirada -> 1ª Parada da Rota (nominal urban consumption)
 *    - Rota de Entregas (with urban stop-and-go density penalty + per-stop idling)
 *    - Última Parada -> Volta para Casa (nominal urban consumption)
 * 3. Step-by-step traversal of remaining stops to identify the EXACT stop number where the
 *    tank crosses the driver's safety reserve threshold (or if the return trip home hits reserve).
 * 4. Multi-day route projection when today's full journey finishes with fuel to spare.
 */
export function calculateFuelForecast(
  profile: VehicleFuelProfile,
  stops: GroupedStop[],
  totalDistanceMeters: number,
  totalPackages: number
): FuelForecastResult {
  const unitLabel: 'L' | 'm³' = profile.fuelType === 'gnv' ? 'm³' : 'L';
  const safeConsumption = Math.max(1, Number(profile.consumptionKmPerUnit) || 10);
  const safePrice = Math.max(0, Number(profile.fuelPricePerUnit) || 0);
  const safeTank = Math.max(1, Number(profile.tankCapacityUnits) || 45);
  const safeTankPct = Math.min(100, Math.max(0, Number(profile.currentTankPercent) || 0));
  const safeReservePct = Math.min(40, Math.max(5, Number(profile.reserveAlertPercent) || 15));

  const pendingStops = stops.filter((s) => s.status !== 'completed');
  const deliveryRouteKm = Math.max(0, totalDistanceMeters / 1000);

  // Sum remaining delivery legs accurately from pending stops
  const remainingDeliveryMeters = pendingStops.reduce(
    (sum, s) => sum + Math.max(0, s.legDistanceMeters || 0),
    0
  );
  const remainingDeliveryKm =
    pendingStops.length === stops.length
      ? deliveryRouteKm
      : Math.max(0, remainingDeliveryMeters / 1000);

  // Compute Home & Cargo Pickup transit legs when configured and enabled
  const includeExtra = profile.includeHomeAndPickupLegs !== false;
  const home = includeExtra ? profile.homeCoords ?? null : null;
  const pickup = includeExtra ? profile.pickupCoords ?? null : null;
  const firstStop = stops[0] ?? null;
  const lastStop = stops[stops.length - 1] ?? null;

  let homeToPickupKm = 0;
  let pickupToFirstStopKm = 0;
  let homeToFirstStopKm = 0;
  let lastStopToHomeKm = 0;

  if (home && pickup) {
    homeToPickupKm = roadKmBetween(home, pickup);
    if (firstStop) {
      pickupToFirstStopKm = roadKmBetween(pickup, firstStop);
    }
    if (lastStop) {
      lastStopToHomeKm = roadKmBetween(lastStop, home);
    }
  } else if (pickup && !home) {
    if (firstStop) {
      pickupToFirstStopKm = roadKmBetween(pickup, firstStop);
    }
  } else if (home && !pickup) {
    if (firstStop) {
      homeToFirstStopKm = roadKmBetween(home, firstStop);
    }
    if (lastStop) {
      lastStopToHomeKm = roadKmBetween(lastStop, home);
    }
  }

  const preRouteTransitKm = Number(
    (homeToPickupKm + pickupToFirstStopKm + homeToFirstStopKm).toFixed(2)
  );
  const extraTransitKm = Number((preRouteTransitKm + lastStopToHomeKm).toFixed(2));
  const totalRouteKm = Number((deliveryRouteKm + extraTransitKm).toFixed(2));

  // If the driver hasn't started completing stops yet, remaining day includes pre-route transit + deliveries + return home.
  // Once deliveries are underway, pre-route pickup is already done, so remaining day is remaining deliveries + return home.
  const routeNotStartedYet = pendingStops.length === stops.length;
  const remainingTransitKm =
    (routeNotStartedYet ? preRouteTransitKm : 0) + (stops.length > 0 ? lastStopToHomeKm : 0);
  const remainingRouteKm = Number((remainingDeliveryKm + remainingTransitKm).toFixed(2));

  // Urban stop-and-go delivery penalty applies specifically to the delivery route segment
  let urbanPenaltyPercent = 0;
  if (profile.applyUrbanStopPenalty && deliveryRouteKm > 0.2) {
    const stopsPerKm = stops.length / Math.max(1, deliveryRouteKm);
    urbanPenaltyPercent = Math.min(18, Math.max(5, Math.round(5 + stopsPerKm * 4.5)));
  }

  const effectiveKmPerUnit = Number(
    (safeConsumption * (1 - urbanPenaltyPercent / 100)).toFixed(2)
  );

  // Extra idling / restart fuel per delivery stop
  const idlePerStopLiters = profile.applyUrbanStopPenalty
    ? profile.fuelType === 'gnv'
      ? 0.015
      : 0.02
    : 0;

  // Delivery segment uses stop-and-go consumption; Home/Pickup transit legs use continuous nominal consumption
  const litersDeliveryRoute =
    deliveryRouteKm / Math.max(1, effectiveKmPerUnit) + stops.length * idlePerStopLiters;
  const litersExtraTransit = extraTransitKm / Math.max(1, safeConsumption);
  const litersTotalRoute = litersDeliveryRoute + litersExtraTransit;

  const litersRemainingDeliveries =
    remainingDeliveryKm / Math.max(1, effectiveKmPerUnit) +
    pendingStops.length * idlePerStopLiters;
  const litersRemainingTransit = remainingTransitKm / Math.max(1, safeConsumption);
  const litersRemainingRoute = litersRemainingDeliveries + litersRemainingTransit;

  const costDeliveryRouteBrl = litersDeliveryRoute * safePrice;
  const costExtraTransitBrl = litersExtraTransit * safePrice;
  const costTotalRouteBrl = litersTotalRoute * safePrice;
  const costRemainingRouteBrl = litersRemainingRoute * safePrice;
  const costPerStopBrl = stops.length > 0 ? costTotalRouteBrl / stops.length : 0;
  const costPerPackageBrl = totalPackages > 0 ? costTotalRouteBrl / totalPackages : 0;

  const currentTankLiters = (safeTank * safeTankPct) / 100;
  const reserveLiters = (safeTank * safeReservePct) / 100;
  const usableLitersBeforeReserve = Math.max(0, currentTankLiters - reserveLiters);

  // Blended effective km/L across the full day for range estimates
  const blendedKmPerUnit =
    totalRouteKm > 0.1 && litersTotalRoute > 0
      ? totalRouteKm / litersTotalRoute
      : effectiveKmPerUnit;

  const currentTotalRangeKm = currentTankLiters * blendedKmPerUnit;
  const safeRangeBeforeReserveKm = usableLitersBeforeReserve * blendedKmPerUnit;

  const litersAfterRoute = Math.max(0, currentTankLiters - litersRemainingRoute);
  const tankPercentAfterRoute = Math.round((litersAfterRoute / safeTank) * 100);

  // Walk pre-route transit -> pending stops -> return home to find exact refuel point
  let refuelBeforeStopNumber: number | null = null;
  let refuelBeforeStopAddress: string | null = null;
  let needsRefuelOnReturnHome = false;
  let cumulativeLiters = routeNotStartedYet ? preRouteTransitKm / Math.max(1, safeConsumption) : 0;
  let cumulativeKm = routeNotStartedYet ? preRouteTransitKm : 0;

  if (currentTankLiters <= reserveLiters && pendingStops.length > 0) {
    refuelBeforeStopNumber = pendingStops[0].stopNumber;
    refuelBeforeStopAddress = pendingStops[0].primaryAddress;
  } else if (cumulativeLiters > usableLitersBeforeReserve && pendingStops.length > 0) {
    refuelBeforeStopNumber = pendingStops[0].stopNumber;
    refuelBeforeStopAddress = pendingStops[0].primaryAddress;
  } else {
    for (const st of pendingStops) {
      const legKm = Math.max(0, (st.legDistanceMeters || 0) / 1000);
      const legLiters = legKm / Math.max(1, effectiveKmPerUnit) + idlePerStopLiters;
      if (cumulativeLiters + legLiters > usableLitersBeforeReserve) {
        refuelBeforeStopNumber = st.stopNumber;
        refuelBeforeStopAddress = st.primaryAddress;
        break;
      }
      cumulativeLiters += legLiters;
      cumulativeKm += legKm;
    }

    if (refuelBeforeStopNumber === null && lastStopToHomeKm > 0) {
      const returnLiters = lastStopToHomeKm / Math.max(1, safeConsumption);
      if (cumulativeLiters + returnLiters > usableLitersBeforeReserve) {
        needsRefuelOnReturnHome = true;
      }
    }
  }

  const needsRefuelDuringTodayRoute = refuelBeforeStopNumber !== null || needsRefuelOnReturnHome;
  const kmUntilRefuel = Math.max(0, Math.round(safeRangeBeforeReserveKm));

  // Estimate how many full days of this size the remaining fuel can cover
  const baselineDailyLiters = Math.max(litersTotalRoute, 0.5);
  const estimatedRoutesBeforeRefuel =
    usableLitersBeforeReserve > 0
      ? Math.max(0, Math.floor(usableLitersBeforeReserve / baselineDailyLiters))
      : 0;

  const refuelDate = new Date();
  const daysToAdd = needsRefuelDuringTodayRoute
    ? 0
    : Math.max(1, Math.min(30, estimatedRoutesBeforeRefuel));
  refuelDate.setDate(refuelDate.getDate() + daysToAdd);

  const estimatedRefuelDateLabel =
    daysToAdd === 0
      ? needsRefuelOnReturnHome
        ? 'Hoje (na volta para casa)'
        : 'Hoje (durante a rota)'
      : daysToAdd === 1
      ? 'Amanhã (após o trajeto de hoje)'
      : refuelDate.toLocaleDateString('pt-BR', {
          weekday: 'short',
          day: '2-digit',
          month: '2-digit',
        });

  let urgency: 'ok' | 'soon' | 'critical' = 'ok';
  let headlineMessage = '';
  let detailMessage = '';

  const transitSummaryNote =
    extraTransitKm > 0
      ? ` (incluindo ${extraTransitKm.toFixed(1)} km de retirada/casa)`
      : '';

  if (currentTankLiters <= reserveLiters) {
    urgency = 'critical';
    headlineMessage = 'Abastecer agora (na reserva)';
    detailMessage = `Seu tanque está em ${safeTankPct}% (${currentTankLiters.toFixed(
      1
    )}${unitLabel}), já no limite de reserva de ${safeReservePct}%. Abasteça antes de sair.`;
  } else if (refuelBeforeStopNumber !== null) {
    urgency = 'critical';
    headlineMessage = `Abastecer antes da Parada #${refuelBeforeStopNumber}`;
    detailMessage = `O tanque atingirá a reserva (${safeReservePct}%) após ~${Math.round(
      cumulativeKm
    )} km${transitSummaryNote}, perto da Parada #${refuelBeforeStopNumber} (${refuelBeforeStopAddress}).`;
  } else if (needsRefuelOnReturnHome) {
    urgency = 'critical';
    headlineMessage = 'Abastecer antes de voltar para casa';
    detailMessage = `Você conclui todas as entregas, mas o trajeto de volta para casa (${lastStopToHomeKm.toFixed(
      1
    )} km) fará o tanque entrar na reserva (${safeReservePct}%).`;
  } else if (tankPercentAfterRoute <= safeReservePct + 10 || estimatedRoutesBeforeRefuel <= 1) {
    urgency = 'soon';
    headlineMessage = `Abastecer amanhã (~${kmUntilRefuel} km restantes)`;
    detailMessage = `Você completa todo o trajeto de hoje${transitSummaryNote} com ${tankPercentAfterRoute}% (${litersAfterRoute.toFixed(
      1
    )}${unitLabel}) no tanque. Recomendado abastecer antes da próxima rota (${estimatedRefuelDateLabel}).`;
  } else {
    urgency = 'ok';
    headlineMessage = `Abastecer em ~${estimatedRoutesBeforeRefuel} dias (${estimatedRefuelDateLabel})`;
    detailMessage = `O trajeto completo de hoje consome ~${litersRemainingRoute.toFixed(
      1
    )}${unitLabel} (R$ ${costRemainingRouteBrl.toFixed(
      2
    )})${transitSummaryNote}. Ao chegar em casa, ainda restarão ${tankPercentAfterRoute}% no tanque (~${Math.round(
      Math.max(0, safeRangeBeforeReserveKm - remainingRouteKm)
    )} km até a reserva).`;
  }

  return {
    unitLabel,
    totalRouteKm,
    remainingRouteKm,
    nominalKmPerUnit: safeConsumption,
    effectiveKmPerUnit,
    urbanPenaltyPercent,
    litersTotalRoute,
    litersRemainingRoute,
    costTotalRouteBrl,
    costRemainingRouteBrl,
    costPerStopBrl,
    costPerPackageBrl,
    currentTankLiters,
    reserveLiters,
    usableLitersBeforeReserve,
    currentTotalRangeKm,
    safeRangeBeforeReserveKm,
    litersAfterRoute,
    tankPercentAfterRoute,
    needsRefuelDuringTodayRoute,
    needsRefuelOnReturnHome,
    refuelBeforeStopNumber,
    refuelBeforeStopAddress,
    kmUntilRefuel,
    estimatedRoutesBeforeRefuel,
    estimatedRefuelDateLabel,
    urgency,
    headlineMessage,
    detailMessage,
    legs: {
      homeToPickupKm,
      pickupToFirstStopKm,
      homeToFirstStopKm,
      deliveryRouteKm,
      lastStopToHomeKm,
      extraTransitKm,
      preRouteTransitKm,
      hasHomeLeg: Boolean(home),
      hasPickupLeg: Boolean(pickup),
      litersDeliveryRoute,
      costDeliveryRouteBrl,
      litersExtraTransit,
      costExtraTransitBrl,
    },
  };
}

export interface RouteFuelSavingsComparison {
  unitLabel: 'L' | 'm³';
  initialDeliveryKm: number;
  optimizedDeliveryKm: number;
  savedKm: number;
  initialLiters: number;
  optimizedLiters: number;
  savedLiters: number;
  initialCostBrl: number;
  optimizedCostBrl: number;
  savedCostBrl: number;
  savedPercent: number;
}

/**
 * Compares the actual optimized & grouped delivery route against the initial raw/unoptimized
 * package sequence (as originally suggested/imported before grouping and TSP reordering).
 */
export function calculateFuelSavingsVsInitialRoute(
  profile: VehicleFuelProfile,
  originalPackages: DeliveryPackage[],
  origin: { lat: number; lng: number },
  forecast: FuelForecastResult
): RouteFuelSavingsComparison {
  const unitLabel: 'L' | 'm³' = profile.fuelType === 'gnv' ? 'm³' : 'L';
  const safeConsumption = Math.max(1, Number(profile.consumptionKmPerUnit) || 10);
  const safePrice = Math.max(0, Number(profile.fuelPricePerUnit) || 0);

  // Measure the initial unoptimized route walking every package in raw import order (same 1.32 road factor as optimizer)
  let rawMeters = 0;
  let prev = origin;
  for (const pkg of originalPackages) {
    rawMeters += Math.round(haversineMeters(prev, { lat: pkg.lat, lng: pkg.lng }) * 1.32);
    prev = { lat: pkg.lat, lng: pkg.lng };
  }

  const initialDeliveryKm = Math.max(
    forecast.legs.deliveryRouteKm,
    Number((rawMeters / 1000).toFixed(2))
  );
  const optimizedDeliveryKm = forecast.legs.deliveryRouteKm;
  const savedKm = Math.max(0, Number((initialDeliveryKm - optimizedDeliveryKm).toFixed(2)));

  let initialUrbanPenalty = 0;
  if (profile.applyUrbanStopPenalty && initialDeliveryKm > 0.2) {
    const stopsPerKm = originalPackages.length / Math.max(1, initialDeliveryKm);
    initialUrbanPenalty = Math.min(18, Math.max(5, Math.round(5 + stopsPerKm * 4.5)));
  }
  const initialEffectiveKmPerUnit = Math.max(
    1,
    safeConsumption * (1 - initialUrbanPenalty / 100)
  );
  const idlePerStopLiters = profile.applyUrbanStopPenalty
    ? profile.fuelType === 'gnv'
      ? 0.015
      : 0.02
    : 0;

  const initialLiters = Math.max(
    forecast.legs.litersDeliveryRoute,
    initialDeliveryKm / initialEffectiveKmPerUnit + originalPackages.length * idlePerStopLiters
  );
  const optimizedLiters = forecast.legs.litersDeliveryRoute;
  const savedLiters = Math.max(0, initialLiters - optimizedLiters);

  const initialCostBrl = initialLiters * safePrice;
  const optimizedCostBrl = optimizedLiters * safePrice;
  const savedCostBrl = Math.max(0, initialCostBrl - optimizedCostBrl);
  const savedPercent =
    initialLiters > 0.001 ? Math.min(95, Math.max(0, Math.round((savedLiters / initialLiters) * 100))) : 0;

  return {
    unitLabel,
    initialDeliveryKm,
    optimizedDeliveryKm,
    savedKm,
    initialLiters,
    optimizedLiters,
    savedLiters,
    initialCostBrl,
    optimizedCostBrl,
    savedCostBrl,
    savedPercent,
  };
}

