import React, { useEffect, useMemo, useState } from 'react';
import {
  Fuel,
  AlertTriangle,
  CheckCircle2,
  Gauge,
  CalendarClock,
  RotateCcw,
  Search,
  Car,
  Home,
  Warehouse,
  MapPin,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import { PlaceSearchInput } from './PlaceSearchInput';
import {
  FuelForecastResult,
  FuelType,
  VehicleFuelProfile,
} from '../utils/fuelCalculator';
import {
  BRAZIL_VEHICLE_CATALOG,
  BrazilVehicleSpec,
  formatVehicleDisplayName,
  searchBrazilVehicles,
  VEHICLE_CATEGORY_LABELS,
  VehicleCategory,
} from '../data/brazilVehicles';
import { sanitizeUserFacingError } from '../utils/errorSanitizer';

interface FuelEstimatorPanelProps {
  profile: VehicleFuelProfile;
  forecast: FuelForecastResult;
  onChangeProfile: (next: VehicleFuelProfile) => void;
  onQuotaExceeded?: () => void;
}

const FUEL_LABELS: Record<FuelType, string> = {
  gasolina: 'Gasolina',
  etanol: 'Etanol',
  diesel: 'Diesel',
  gnv: 'GNV (m³)',
};

const DEFAULT_FUEL_PRICES: Record<FuelType, number> = {
  gasolina: 5.89,
  etanol: 3.99,
  diesel: 6.09,
  gnv: 4.59,
};

export const FuelEstimatorPanel: React.FC<FuelEstimatorPanelProps> = ({
  profile,
  forecast,
  onChangeProfile,
  onQuotaExceeded,
}) => {
  // Searchable car model picker state
  const [carSearch, setCarSearch] = useState('');
  const [carCategory, setCarCategory] = useState<VehicleCategory | 'all'>('all');
  const [showCarDropdown, setShowCarDropdown] = useState(false);
  const [lookingUpCar, setLookingUpCar] = useState(false);
  const [carLookupNote, setCarLookupNote] = useState('');
  const [customFuelSpecs, setCustomFuelSpecs] = useState<Partial<Record<FuelType, number>> | null>(
    null
  );

  // Home & Pickup geocoding state
  const [homeInput, setHomeInput] = useState(profile.homeAddress || '');
  const [pickupInput, setPickupInput] = useState(profile.pickupAddress || '');
  const [geocodingField, setGeocodingField] = useState<'home' | 'pickup' | 'both' | null>(null);
  const [legFeedback, setLegFeedback] = useState('');

  useEffect(() => {
    setHomeInput(profile.homeAddress || '');
  }, [profile.homeAddress]);

  useEffect(() => {
    setPickupInput(profile.pickupAddress || '');
  }, [profile.pickupAddress]);

  const filteredVehicles = useMemo(
    () => searchBrazilVehicles(carSearch, carCategory),
    [carSearch, carCategory]
  );

  const selectedCatalogVehicle = useMemo(
    () =>
      BRAZIL_VEHICLE_CATALOG.find(
        (v) => v.id === profile.vehicleId || formatVehicleDisplayName(v) === profile.vehicleModel
      ) || null,
    [profile.vehicleId, profile.vehicleModel]
  );

  const handleSelectCatalogVehicle = (v: BrazilVehicleSpec) => {
    const preferredFuel = v.consumptionByFuel[profile.fuelType]
      ? profile.fuelType
      : v.defaultFuel;
    const consumption =
      v.consumptionByFuel[preferredFuel] ||
      v.consumptionByFuel[v.defaultFuel] ||
      11.0;

    setCustomFuelSpecs(null);
    onChangeProfile({
      ...profile,
      vehicleId: v.id,
      vehicleModel: formatVehicleDisplayName(v),
      fuelType: preferredFuel,
      consumptionKmPerUnit: consumption,
      tankCapacityUnits: v.tankCapacityLiters,
      fuelPricePerUnit:
        preferredFuel === profile.fuelType
          ? profile.fuelPricePerUnit
          : DEFAULT_FUEL_PRICES[preferredFuel],
    });
    setCarSearch('');
    setShowCarDropdown(false);
    setCarLookupNote(
      `Modelo selecionado: ${v.brand} ${v.model} (${consumption} km/${
        preferredFuel === 'gnv' ? 'm³' : 'L'
      }, tanque ${v.tankCapacityLiters}L).`
    );
  };

  const handleFuelTypeChange = (nextFuel: FuelType) => {
    const specMap = selectedCatalogVehicle?.consumptionByFuel || customFuelSpecs;
    const matchedConsumption = specMap?.[nextFuel];

    onChangeProfile({
      ...profile,
      fuelType: nextFuel,
      consumptionKmPerUnit: matchedConsumption || profile.consumptionKmPerUnit,
      fuelPricePerUnit: DEFAULT_FUEL_PRICES[nextFuel],
    });
  };

  const handleLookupCustomCar = async () => {
    const q = carSearch.trim();
    if (q.length < 2) return;
    setLookingUpCar(true);
    setCarLookupNote('');
    try {
      const resp = await fetch('/api/vehicle/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: q }),
      });
      const json = (await resp.json()) as {
        error?: string;
        data?: {
          fullName?: string;
          tankCapacityLiters?: number;
          defaultFuel?: string;
          gasolinaKmL?: number;
          etanolKmL?: number;
          dieselKmL?: number;
          gnvKmM3?: number;
        };
      };
      if (!resp.ok || !json.data) {
        throw new Error(json.error || 'Não foi possível consultar a ficha técnica deste modelo.');
      }

      const d = json.data;
      const fuelMap: Partial<Record<FuelType, number>> = {};
      if (d.gasolinaKmL && d.gasolinaKmL > 1) fuelMap.gasolina = Number(d.gasolinaKmL.toFixed(1));
      if (d.etanolKmL && d.etanolKmL > 1) fuelMap.etanol = Number(d.etanolKmL.toFixed(1));
      if (d.dieselKmL && d.dieselKmL > 1) fuelMap.diesel = Number(d.dieselKmL.toFixed(1));
      if (d.gnvKmM3 && d.gnvKmM3 > 1) fuelMap.gnv = Number(d.gnvKmM3.toFixed(1));

      const rawDefault = (d.defaultFuel || 'gasolina').toLowerCase() as FuelType;
      const validFuel: FuelType =
        rawDefault in FUEL_LABELS && fuelMap[rawDefault]
          ? rawDefault
          : (Object.keys(fuelMap)[0] as FuelType) || 'gasolina';

      const consumption = fuelMap[validFuel] || 11.0;
      const tank =
        d.tankCapacityLiters && d.tankCapacityLiters >= 4 ? Math.round(d.tankCapacityLiters) : 50;

      setCustomFuelSpecs(fuelMap);
      onChangeProfile({
        ...profile,
        vehicleId: undefined,
        vehicleModel: d.fullName || q,
        fuelType: validFuel,
        consumptionKmPerUnit: consumption,
        tankCapacityUnits: tank,
        fuelPricePerUnit: DEFAULT_FUEL_PRICES[validFuel],
      });
      setCarSearch('');
      setShowCarDropdown(false);
      setCarLookupNote(
        `Ficha técnica carregada: ${d.fullName || q} (${consumption} km/${
          validFuel === 'gnv' ? 'm³' : 'L'
        } · tanque ${tank}L).`
      );
    } catch (err) {
      setCarLookupNote(
        sanitizeUserFacingError(
          err,
          'Consulta automática indisponível agora. Informe o consumo manualmente nos campos abaixo.'
        )
      );
    } finally {
      setLookingUpCar(false);
    }
  };

  const geocodeSingleAddress = async (
    rawAddress: string
  ): Promise<{ lat: number; lng: number; formattedAddress: string } | null> => {
    const clean = rawAddress.trim();
    if (!clean) return null;

    // 1. Try Places API (New) Text Search first so searching by name (e.g. "Shopee Hub Guarulhos") works accurately
    try {
      const placeResp = await fetch('/api/places/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: clean }),
      });
      if (placeResp.status === 429) {
        onQuotaExceeded?.();
        throw new Error('Limite de localização do Google Maps atingido.');
      }
      if (placeResp.ok) {
        const placeJson = (await placeResp.json()) as {
          places?: Array<{ lat: number; lng: number; label: string }>;
        };
        const firstPlace = placeJson.places?.[0];
        if (firstPlace && typeof firstPlace.lat === 'number' && typeof firstPlace.lng === 'number') {
          return {
            lat: firstPlace.lat,
            lng: firstPlace.lng,
            formattedAddress: firstPlace.label || clean,
          };
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Limite de localização')) {
        throw err;
      }
    }

    // 2. Fallback to Geocoding API
    const query = clean.toLowerCase().includes('brasil') ? clean : `${clean}, Brasil`;
    const resp = await fetch('/api/geocode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: query }),
    });
    if (resp.status === 429) {
      onQuotaExceeded?.();
      throw new Error('Limite de localização do Google Maps atingido.');
    }
    const json = (await resp.json()) as {
      lat?: number;
      lng?: number;
      formattedAddress?: string;
      error?: string;
    };
    if (!resp.ok || typeof json.lat !== 'number' || typeof json.lng !== 'number') {
      throw new Error(json.error || `Local "${clean}" não encontrado no mapa.`);
    }
    return {
      lat: json.lat,
      lng: json.lng,
      formattedAddress: json.formattedAddress || clean,
    };
  };

  const handleCalculateTransitLegs = async (target: 'home' | 'pickup' | 'both') => {
    setGeocodingField(target);
    setLegFeedback('');
    try {
      const nextProfile: VehicleFuelProfile = {
        ...profile,
        includeHomeAndPickupLegs: true,
      };
      const messages: string[] = [];

      if (target === 'home' || target === 'both') {
        const trimmed = homeInput.trim();
        nextProfile.homeAddress = trimmed;
        if (trimmed) {
          const geo = await geocodeSingleAddress(trimmed);
          nextProfile.homeCoords = geo;
          messages.push('Endereço de casa localizado');
        } else {
          nextProfile.homeCoords = null;
        }
      }

      if (target === 'pickup' || target === 'both') {
        const trimmed = pickupInput.trim();
        nextProfile.pickupAddress = trimmed;
        if (trimmed) {
          const geo = await geocodeSingleAddress(trimmed);
          nextProfile.pickupCoords = geo;
          messages.push('Local de retirada localizado');
        } else {
          nextProfile.pickupCoords = null;
        }
      }

      onChangeProfile(nextProfile);
      setLegFeedback(
        messages.length > 0
          ? `${messages.join(' e ')}. Distância e combustível recalculados automaticamente.`
          : 'Endereços limpos.'
      );
    } catch (err) {
      setLegFeedback(
        sanitizeUserFacingError(err, 'Erro ao localizar o endereço informado.')
      );
    } finally {
      setGeocodingField(null);
    }
  };

  const handleUseCurrentGpsFor = (which: 'home' | 'pickup') => {
    if (!navigator.geolocation) {
      setLegFeedback('Geolocalização não disponível neste navegador.');
      return;
    }
    setGeocodingField(which);
    setLegFeedback('Capturando sua localização GPS...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          formattedAddress: `Localização GPS (${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)})`,
        };
        if (which === 'home') {
          setHomeInput(coords.formattedAddress);
          onChangeProfile({
            ...profile,
            homeAddress: coords.formattedAddress,
            homeCoords: coords,
            includeHomeAndPickupLegs: true,
          });
        } else {
          setPickupInput(coords.formattedAddress);
          onChangeProfile({
            ...profile,
            pickupAddress: coords.formattedAddress,
            pickupCoords: coords,
            includeHomeAndPickupLegs: true,
          });
        }
        setLegFeedback(
          which === 'home'
            ? 'Localização atual salva como Casa.'
            : 'Localização atual salva como Local de Retirada.'
        );
        setGeocodingField(null);
      },
      () => {
        setLegFeedback('Permissão de GPS negada. Digite o endereço no campo.');
        setGeocodingField(null);
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const urgencyStyles =
    forecast.urgency === 'critical'
      ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
      : forecast.urgency === 'soon'
      ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
      : 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200';

  return (
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-950 dark:text-white flex items-center gap-2">
            <Fuel className="w-4 h-4 text-blue-600" />
            Calculadora de Combustível & Previsão de Abastecimento
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Pesquise o modelo do seu carro, informe o local de retirada da carga e sua casa para calcular o gasto completo do expediente e saber quando abastecer.
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            onChangeProfile({
              ...profile,
              currentTankPercent: 100,
            })
          }
          className="min-h-[38px] px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Abasteci Agora (Tanque 100%)</span>
        </button>
      </div>

      {/* Refuel Alert / Forecast Callout */}
      <div
        className={`p-4 rounded-xl border ${urgencyStyles} flex flex-col sm:flex-row sm:items-center justify-between gap-3`}
      >
        <div className="flex items-start gap-2.5 min-w-0">
          {forecast.urgency === 'ok' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-amber-400 shrink-0 mt-0.5" />
          )}
          <div>
            <div className="text-sm font-extrabold tracking-tight">
              {forecast.headlineMessage}
            </div>
            <p className="text-xs opacity-90 mt-0.5 leading-relaxed">
              {forecast.detailMessage}
            </p>
          </div>
        </div>

        <div className="shrink-0 flex items-center gap-2 text-xs font-mono font-bold tabular-nums">
          <CalendarClock className="w-4 h-4 shrink-0 opacity-75" />
          <span>{forecast.estimatedRefuelDateLabel}</span>
        </div>
      </div>

      {/* Live Daily Route Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            Gasto Total do Dia
          </div>
          <div className="mt-1 text-xl font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
            R$ {forecast.costTotalRouteBrl.toFixed(2).replace('.', ',')}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
            {forecast.litersTotalRoute.toFixed(2)} {forecast.unitLabel} ·{' '}
            {forecast.totalRouteKm.toFixed(1)} km
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            Custo por Parada / Pacote
          </div>
          <div className="mt-1 text-xl font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
            R$ {forecast.costPerStopBrl.toFixed(2).replace('.', ',')}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
            R$ {forecast.costPerPackageBrl.toFixed(2).replace('.', ',')} por pacote
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            Consumo em Entregas
          </div>
          <div className="mt-1 text-xl font-extrabold font-mono text-blue-700 dark:text-blue-400 tabular-nums">
            {forecast.effectiveKmPerUnit.toFixed(1)} km/{forecast.unitLabel}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {forecast.urbanPenaltyPercent > 0
              ? `Nominal ${forecast.nominalKmPerUnit} (-${forecast.urbanPenaltyPercent}% pára-e-anda)`
              : 'Consumo nominal direto'}
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
          <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            Autonomia até a Reserva
          </div>
          <div className="mt-1 text-xl font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
            {forecast.kmUntilRefuel} km
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
            Tanque no fim: {forecast.tankPercentAfterRoute}% (
            {forecast.litersAfterRoute.toFixed(1)}
            {forecast.unitLabel})
          </div>
        </div>
      </div>

      {/* TRAJETO RETIRADA DA CARGA + TRAJETO CASA */}
      <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-blue-600" />
              Trajeto Completo do Dia (Retirada da Carga + Casa)
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Pesquise pelo <strong>nome do CD / Hub SPX</strong> (ex: "Shopee Hub Guarulhos") ou pelo <strong>nome/endereço da sua casa</strong> para somar ida, retirada e volta no combustível.
            </p>
          </div>
          <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={profile.includeHomeAndPickupLegs !== false}
              onChange={(e) =>
                onChangeProfile({
                  ...profile,
                  includeHomeAndPickupLegs: e.target.checked,
                })
              }
              className="rounded accent-blue-600 w-3.5 h-3.5"
            />
            <span>Somar no cálculo</span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Pickup Location Search by Name or Address */}
          <PlaceSearchInput
            id="pickup-address-input"
            label={
              <>
                <Warehouse className="w-3.5 h-3.5 text-orange-600" />
                <span>CD / Local de Retirada (Pesquisar por nome ou endereço)</span>
              </>
            }
            placeholder="Ex: Shopee Hub Guarulhos, CD SPX Barueri ou Av. Mutinga, 4500"
            value={pickupInput}
            selectedCoords={profile.pickupCoords}
            isBusyExternal={geocodingField === 'pickup' || geocodingField === 'both'}
            onChangeValue={setPickupInput}
            onSelectPlace={({ address, coords }) => {
              onChangeProfile({
                ...profile,
                pickupAddress: address,
                pickupCoords: coords,
                includeHomeAndPickupLegs: true,
              });
              setLegFeedback('CD / Local de retirada selecionado. Distância e combustível recalculados.');
            }}
            onClear={() => {
              setPickupInput('');
              onChangeProfile({ ...profile, pickupAddress: '', pickupCoords: null });
              setLegFeedback('Local de retirada removido.');
            }}
            onUseGps={() => handleUseCurrentGpsFor('pickup')}
            onFeedback={setLegFeedback}
            onQuotaExceeded={onQuotaExceeded}
          />

          {/* Home Address Search by Name or Address */}
          <PlaceSearchInput
            id="home-address-input"
            label={
              <>
                <Home className="w-3.5 h-3.5 text-emerald-600" />
                <span>Endereço de Casa (Pesquisar por nome, condomínio ou rua)</span>
              </>
            }
            placeholder="Ex: Condomínio Parque das Flores ou Rua Voluntários da Pátria, 1200"
            value={homeInput}
            selectedCoords={profile.homeCoords}
            isBusyExternal={geocodingField === 'home' || geocodingField === 'both'}
            onChangeValue={setHomeInput}
            onSelectPlace={({ address, coords }) => {
              onChangeProfile({
                ...profile,
                homeAddress: address,
                homeCoords: coords,
                includeHomeAndPickupLegs: true,
              });
              setLegFeedback('Endereço de casa selecionado. Distância e combustível recalculados.');
            }}
            onClear={() => {
              setHomeInput('');
              onChangeProfile({ ...profile, homeAddress: '', homeCoords: null });
              setLegFeedback('Endereço de casa removido.');
            }}
            onUseGps={() => handleUseCurrentGpsFor('home')}
            onFeedback={setLegFeedback}
            onQuotaExceeded={onQuotaExceeded}
          />
        </div>

        {(homeInput.trim() || pickupInput.trim()) &&
          (homeInput.trim() !== (profile.homeAddress || '') ||
            pickupInput.trim() !== (profile.pickupAddress || '')) && (
            <div>
              <button
                type="button"
                onClick={() => handleCalculateTransitLegs('both')}
                disabled={geocodingField !== null}
                className="min-h-[36px] px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                {geocodingField === 'both' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <MapPin className="w-3.5 h-3.5" />
                )}
                <span>Calcular Trajeto Casa + Retirada</span>
              </button>
            </div>
          )}

        {legFeedback && (
          <p className="text-[11px] font-medium text-blue-700 dark:text-blue-400">{legFeedback}</p>
        )}

        {/* 4-Segment Journey Breakdown */}
        {(forecast.legs.hasHomeLeg || forecast.legs.hasPickupLeg) && (
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 lg:grid-cols-4 gap-2 text-[11px] tabular-nums">
            {forecast.legs.hasHomeLeg && forecast.legs.hasPickupLeg && (
              <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500 dark:text-slate-400 font-medium">
                  1. Casa → Retirada
                </div>
                <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                  {forecast.legs.homeToPickupKm.toFixed(1)} km
                </div>
              </div>
            )}
            {forecast.legs.hasPickupLeg && (
              <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500 dark:text-slate-400 font-medium">
                  {forecast.legs.hasHomeLeg ? '2.' : '1.'} Retirada → 1ª Parada
                </div>
                <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                  {forecast.legs.pickupToFirstStopKm.toFixed(1)} km
                </div>
              </div>
            )}
            {forecast.legs.hasHomeLeg && !forecast.legs.hasPickupLeg && (
              <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500 dark:text-slate-400 font-medium">
                  1. Casa → 1ª Parada
                </div>
                <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                  {forecast.legs.homeToFirstStopKm.toFixed(1)} km
                </div>
              </div>
            )}
            <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-900">
              <div className="text-blue-700 dark:text-blue-400 font-semibold">
                Rota de Entregas
              </div>
              <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                {forecast.legs.deliveryRouteKm.toFixed(1)} km · R${' '}
                {forecast.legs.costDeliveryRouteBrl.toFixed(2).replace('.', ',')}
              </div>
            </div>
            {forecast.legs.hasHomeLeg && (
              <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500 dark:text-slate-400 font-medium">
                  Última Parada → Casa
                </div>
                <div className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">
                  {forecast.legs.lastStopToHomeKm.toFixed(1)} km
                </div>
              </div>
            )}
            <div className="col-span-2 lg:col-span-4 text-[11px] text-slate-600 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2 pt-1">
              <span>
                Deslocamento Casa/Retirada:{' '}
                <strong className="font-mono text-slate-900 dark:text-white">
                  +{forecast.legs.extraTransitKm.toFixed(1)} km
                </strong>{' '}
                (
                <strong className="font-mono text-slate-900 dark:text-white">
                  +{forecast.legs.litersExtraTransit.toFixed(2)} {forecast.unitLabel} · +R${' '}
                  {forecast.legs.costExtraTransitBrl.toFixed(2).replace('.', ',')}
                </strong>
                )
              </span>
              <span>
                Total do dia:{' '}
                <strong className="font-mono text-slate-950 dark:text-white">
                  {forecast.totalRouteKm.toFixed(1)} km
                </strong>
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Visual Fuel Tank Level Bar */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
            <Gauge className="w-3.5 h-3.5 text-blue-600" />
            Nível Atual do Tanque:{' '}
            <strong className="font-mono">{profile.currentTankPercent}%</strong> (
            {forecast.currentTankLiters.toFixed(1)} / {profile.tankCapacityUnits}{' '}
            {forecast.unitLabel})
          </span>
          <div className="flex items-center gap-1.5">
            {[25, 50, 75, 100].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => onChangeProfile({ ...profile, currentTankPercent: pct })}
                className={`px-2 py-1 rounded text-[11px] font-mono font-bold transition-colors cursor-pointer ${
                  profile.currentTankPercent === pct
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200'
                }`}
              >
                {pct === 25 ? '1/4' : pct === 50 ? '1/2' : pct === 75 ? '3/4' : 'Cheio'}
              </button>
            ))}
          </div>
        </div>

        <div className="relative h-4 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div
            className="absolute inset-y-0 left-0 bg-blue-500/40 dark:bg-blue-500/35 transition-all"
            style={{ width: `${Math.min(100, profile.currentTankPercent)}%` }}
          />
          <div
            className={`absolute inset-y-0 left-0 transition-all ${
              forecast.tankPercentAfterRoute <= profile.reserveAlertPercent
                ? 'bg-rose-600'
                : forecast.tankPercentAfterRoute <= profile.reserveAlertPercent + 10
                ? 'bg-amber-500'
                : 'bg-emerald-600'
            }`}
            style={{ width: `${Math.min(100, forecast.tankPercentAfterRoute)}%` }}
          />
          <div
            className="absolute inset-y-0 w-0.5 bg-rose-700 dark:bg-rose-400 z-10"
            style={{ left: `${profile.reserveAlertPercent}%` }}
            title={`Reserva: ${profile.reserveAlertPercent}%`}
          />
        </div>

        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={profile.currentTankPercent}
          onChange={(e) =>
            onChangeProfile({ ...profile, currentTankPercent: Number(e.target.value) })
          }
          className="w-full accent-blue-600 cursor-pointer"
          aria-label="Ajustar nível atual do tanque"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <span>Linha vermelha: reserva ({profile.reserveAlertPercent}%)</span>
          <span>
            Barra clara: gasto completo do dia · Barra sólida: sobra no tanque ao chegar em casa
          </span>
        </div>
      </div>

      {/* SEARCHABLE CAR MODEL PICKER & VEHICLE SPECS */}
      <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
            <Car className="w-4 h-4 text-blue-600" />
            Pesquisar e Escolher o Modelo do Meu Carro
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            {BRAZIL_VEHICLE_CATALOG.length}+ modelos cadastrados + busca de ficha técnica
          </span>
        </div>

        {/* Search Input + Category Filter */}
        <div className="relative space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(Object.keys(VEHICLE_CATEGORY_LABELS) as Array<VehicleCategory | 'all'>).map(
              (cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setCarCategory(cat);
                    setShowCarDropdown(true);
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                    carCategory === cat
                      ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {VEHICLE_CATEGORY_LABELS[cat]}
                </button>
              )
            )}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={carSearch}
                onFocus={() => setShowCarDropdown(true)}
                onChange={(e) => {
                  setCarSearch(e.target.value);
                  setShowCarDropdown(true);
                }}
                placeholder="Digite marca ou modelo: Ex. Onix 1.0, Fiorino, HB20, Gol, Strada, Kwid, CG 160..."
                className="w-full min-h-[40px] pl-9 pr-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              {carSearch && (
                <button
                  type="button"
                  onClick={() => setCarSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Limpar busca de carro"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {showCarDropdown && (
              <button
                type="button"
                onClick={() => setShowCarDropdown(false)}
                className="min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 cursor-pointer"
              >
                Fechar
              </button>
            )}
          </div>

          {/* Search Results Dropdown */}
          {showCarDropdown && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden">
              <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {filteredVehicles.slice(0, 20).map((v) => {
                  const isSelected =
                    profile.vehicleId === v.id ||
                    profile.vehicleModel === formatVehicleDisplayName(v);
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => handleSelectCatalogVehicle(v)}
                      className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-blue-50 dark:bg-blue-950/50'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-950 dark:text-white truncate">
                          {v.brand} {v.model}{' '}
                          <span className="font-medium text-slate-500 dark:text-slate-400">
                            · {v.version}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono flex flex-wrap items-center gap-x-2 mt-0.5">
                          {v.consumptionByFuel.gasolina && (
                            <span>Gas: {v.consumptionByFuel.gasolina} km/L</span>
                          )}
                          {v.consumptionByFuel.etanol && (
                            <span>Eta: {v.consumptionByFuel.etanol} km/L</span>
                          )}
                          {v.consumptionByFuel.diesel && (
                            <span>Diesel: {v.consumptionByFuel.diesel} km/L</span>
                          )}
                          {v.consumptionByFuel.gnv && (
                            <span>GNV: {v.consumptionByFuel.gnv} km/m³</span>
                          )}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono font-semibold text-slate-600 dark:text-slate-300 shrink-0">
                        Tanque {v.tankCapacityLiters}L
                      </span>
                    </button>
                  );
                })}

                {filteredVehicles.length === 0 && (
                  <div className="p-3.5 text-xs text-slate-500 dark:text-slate-400">
                    Nenhum carro com "{carSearch}" na lista rápida. Clique abaixo para pesquisar a ficha técnica exata.
                  </div>
                )}
              </div>

              {/* AI Technical Lookup bar for any car model / year */}
              {carSearch.trim().length >= 2 && (
                <div className="p-2.5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">
                    Não achou a versão exata? Busque consumo urbano e tanque automaticamente:
                  </span>
                  <button
                    type="button"
                    onClick={handleLookupCustomCar}
                    disabled={lookingUpCar}
                    className="min-h-[34px] px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {lookingUpCar ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>Pesquisar ficha técnica de "{carSearch.trim()}"</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {carLookupNote && (
            <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
              {carLookupNote}
            </p>
          )}
        </div>

        {/* Fine-tune Editable Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Modelo Selecionado
            </label>
            <input
              type="text"
              value={profile.vehicleModel}
              onChange={(e) =>
                onChangeProfile({ ...profile, vehicleModel: e.target.value, vehicleId: undefined })
              }
              className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Combustível
            </label>
            <select
              value={profile.fuelType}
              onChange={(e) => handleFuelTypeChange(e.target.value as FuelType)}
              className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white"
            >
              {(Object.keys(FUEL_LABELS) as FuelType[]).map((ft) => (
                <option key={ft} value={ft}>
                  {FUEL_LABELS[ft]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Consumo (km/{forecast.unitLabel})
            </label>
            <input
              type="number"
              min={1}
              max={80}
              step={0.1}
              value={profile.consumptionKmPerUnit}
              onChange={(e) =>
                onChangeProfile({
                  ...profile,
                  consumptionKmPerUnit: Math.max(1, Number(e.target.value) || 1),
                })
              }
              className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold text-slate-900 dark:text-white"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Preço (R$/{forecast.unitLabel})
            </label>
            <input
              type="number"
              min={0.5}
              max={25}
              step={0.01}
              value={profile.fuelPricePerUnit}
              onChange={(e) =>
                onChangeProfile({
                  ...profile,
                  fuelPricePerUnit: Math.max(0, Number(e.target.value) || 0),
                })
              }
              className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold text-slate-900 dark:text-white"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Tanque ({forecast.unitLabel})
            </label>
            <input
              type="number"
              min={4}
              max={200}
              step={0.5}
              value={profile.tankCapacityUnits}
              onChange={(e) =>
                onChangeProfile({
                  ...profile,
                  tankCapacityUnits: Math.max(4, Number(e.target.value) || 45),
                })
              }
              className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold text-slate-900 dark:text-white"
            />
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer select-none pt-1">
          <input
            type="checkbox"
            checked={profile.applyUrbanStopPenalty}
            onChange={(e) =>
              onChangeProfile({ ...profile, applyUrbanStopPenalty: e.target.checked })
            }
            className="rounded accent-blue-600 w-3.5 h-3.5"
          />
          <span>
            Aplicar correção automática de entregas urbanas (pára-e-anda e marcha lenta na rota de entregas)
          </span>
        </label>
      </div>
    </section>
  );
};
