import React, { useEffect, useRef, useState } from 'react';
import { Loader2, LocateFixed, MapPin, Search, X } from 'lucide-react';
import { GeoPointRef } from '../utils/fuelCalculator';
import { sanitizeUserFacingError } from '../utils/errorSanitizer';

interface PlaceOption {
  placeId: string;
  mainText: string;
  secondaryText: string;
  fullText: string;
  lat?: number;
  lng?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _prediction?: any;
}

interface PlaceSearchInputProps {
  id: string;
  label: React.ReactNode;
  placeholder: string;
  value: string;
  selectedCoords?: GeoPointRef | null;
  isBusyExternal?: boolean;
  onChangeValue: (next: string) => void;
  onSelectPlace: (place: { address: string; coords: GeoPointRef }) => void;
  onClear: () => void;
  onUseGps: () => void;
  onFeedback?: (message: string) => void;
  onQuotaExceeded?: () => void;
}

function createSessionToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sess-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function tryJsPlacesAutocomplete(
  input: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  jsSessionTokenRef: React.MutableRefObject<any>
): Promise<PlaceOption[] | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g = (window as any).google;
    if (!g?.maps?.importLibrary) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const placesLib: any = await g.maps.importLibrary('places');
    if (!placesLib?.AutocompleteSuggestion?.fetchAutocompleteSuggestions) return null;
    if (!jsSessionTokenRef.current && placesLib.AutocompleteSessionToken) {
      jsSessionTokenRef.current = new placesLib.AutocompleteSessionToken();
    }
    const req: Record<string, unknown> = {
      input,
      language: 'pt-BR',
      includedRegionCodes: ['br'],
    };
    if (jsSessionTokenRef.current) {
      req.sessionToken = jsSessionTokenRef.current;
    }
    const { suggestions } = await placesLib.AutocompleteSuggestion.fetchAutocompleteSuggestions(req);
    if (!Array.isArray(suggestions)) return [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return suggestions
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((s: any) => s?.placePrediction)
      .filter(Boolean)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((p: any) => ({
        placeId: String(p.placeId || ''),
        mainText: String(p.mainText?.text || p.text?.text || ''),
        secondaryText: String(p.secondaryText?.text || ''),
        fullText: String(p.text?.text || p.mainText?.text || ''),
        _prediction: p,
      }));
  } catch {
    return null;
  }
}

async function tryJsPlacesTextSearch(query: string): Promise<PlaceOption[] | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g = (window as any).google;
    if (!g?.maps?.importLibrary) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const placesLib: any = await g.maps.importLibrary('places');
    if (!placesLib?.Place?.searchByText) return null;
    const { places } = await placesLib.Place.searchByText({
      textQuery: query,
      fields: ['id', 'displayName', 'formattedAddress', 'location'],
      language: 'pt-BR',
      region: 'BR',
      maxResultCount: 6,
    });
    if (!Array.isArray(places)) return [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return places
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .filter((p: any) => p?.location)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((p: any) => {
        const lat = typeof p.location.lat === 'function' ? p.location.lat() : p.location.lat;
        const lng = typeof p.location.lng === 'function' ? p.location.lng() : p.location.lng;
        const mainText = String(p.displayName || p.formattedAddress || '');
        const formatted = String(p.formattedAddress || mainText);
        const fullText =
          mainText && formatted && !formatted.toLowerCase().includes(mainText.toLowerCase())
            ? `${mainText} — ${formatted}`
            : formatted;
        return {
          placeId: String(p.id || ''),
          mainText,
          secondaryText: formatted,
          fullText,
          lat: Number(lat),
          lng: Number(lng),
        };
      });
  } catch {
    return null;
  }
}

export const PlaceSearchInput: React.FC<PlaceSearchInputProps> = ({
  id,
  label,
  placeholder,
  value,
  selectedCoords,
  isBusyExternal = false,
  onChangeValue,
  onSelectPlace,
  onClear,
  onUseGps,
  onFeedback,
  onQuotaExceeded,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const sessionTokenRef = useRef<string>(createSessionToken());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jsSessionTokenRef = useRef<any>(null);
  const suppressAutocompleteRef = useRef<boolean>(false);

  const [suggestions, setSuggestions] = useState<PlaceOption[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [isResolving, setIsResolving] = useState(false);
  const [localHint, setLocalHint] = useState('');

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Debounced Places API (New) Autocomplete as the user types a place name or street address
  useEffect(() => {
    const q = value.trim();
    if (suppressAutocompleteRef.current) {
      suppressAutocompleteRef.current = false;
      return;
    }
    if (q.length < 3) {
      setSuggestions([]);
      setLocalHint('');
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsSearching(true);
      setLocalHint('');
      try {
        const resp = await fetch('/api/places/autocomplete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            input: q,
            sessionToken: sessionTokenRef.current,
          }),
          signal: controller.signal,
        });
        if (resp.status === 429) {
          onQuotaExceeded?.();
          setSuggestions([]);
          return;
        }
        if (resp.ok) {
          const json = (await resp.json()) as { suggestions?: PlaceOption[] };
          const items = Array.isArray(json.suggestions) ? json.suggestions : [];
          setSuggestions(items);
          if (items.length > 0) {
            setDropdownOpen(true);
          }
          return;
        }

        // Fallback to client-side Places API (New) JS SDK if server key is HTTP-referrer restricted
        const jsItems = await tryJsPlacesAutocomplete(q, jsSessionTokenRef);
        if (jsItems && jsItems.length > 0) {
          setSuggestions(jsItems);
          setDropdownOpen(true);
        } else {
          setSuggestions([]);
        }
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          const jsItems = await tryJsPlacesAutocomplete(q, jsSessionTokenRef);
          if (jsItems && jsItems.length > 0) {
            setSuggestions(jsItems);
            setDropdownOpen(true);
          } else {
            setSuggestions([]);
          }
        }
      } finally {
        setIsSearching(false);
      }
    }, 320);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [value, onQuotaExceeded]);

  const handleChooseOption = async (opt: PlaceOption) => {
    setDropdownOpen(false);
    setLocalHint('');

    // If coordinates already came from Text Search / Nominatim, apply immediately without another API call
    if (typeof opt.lat === 'number' && typeof opt.lng === 'number') {
      const formatted = opt.fullText || opt.mainText;
      if (formatted !== value) {
        suppressAutocompleteRef.current = true;
      }
      onChangeValue(formatted);
      onSelectPlace({
        address: formatted,
        coords: {
          lat: opt.lat,
          lng: opt.lng,
          formattedAddress: formatted,
        },
      });
      sessionTokenRef.current = createSessionToken();
      jsSessionTokenRef.current = null;
      return;
    }

    setIsResolving(true);
    try {
      // If option came from Places JS SDK AutocompleteSuggestion, resolve via place.fetchFields()
      if (opt._prediction && typeof opt._prediction.toPlace === 'function') {
        const place = opt._prediction.toPlace();
        await place.fetchFields({
          fields: ['id', 'displayName', 'formattedAddress', 'location'],
        });
        jsSessionTokenRef.current = null;
        if (place.location) {
          const lat =
            typeof place.location.lat === 'function' ? place.location.lat() : place.location.lat;
          const lng =
            typeof place.location.lng === 'function' ? place.location.lng() : place.location.lng;
          const name = String(place.displayName || opt.mainText || '');
          const addr = String(place.formattedAddress || opt.fullText || name);
          const formatted =
            name && addr && !addr.toLowerCase().includes(name.toLowerCase())
              ? `${name} — ${addr}`
              : addr;
          suppressAutocompleteRef.current = true;
          onChangeValue(formatted);
          onSelectPlace({
            address: formatted,
            coords: { lat: Number(lat), lng: Number(lng), formattedAddress: formatted },
          });
          return;
        }
      }

      const resp = await fetch('/api/places/details', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          placeId: opt.placeId,
          sessionToken: sessionTokenRef.current,
        }),
      });
      sessionTokenRef.current = createSessionToken();

      if (resp.status === 429) {
        onQuotaExceeded?.();
        onFeedback?.('Limite de localização do Google Maps atingido.');
        return;
      }
      const json = (await resp.json()) as {
        lat?: number;
        lng?: number;
        formattedAddress?: string;
        error?: string;
      };
      if (!resp.ok || typeof json.lat !== 'number' || typeof json.lng !== 'number') {
        throw new Error(json.error || 'Não foi possível obter as coordenadas deste local.');
      }

      const formatted = json.formattedAddress || opt.fullText || opt.mainText;
      suppressAutocompleteRef.current = true;
      onChangeValue(formatted);
      onSelectPlace({
        address: formatted,
        coords: {
          lat: json.lat,
          lng: json.lng,
          formattedAddress: formatted,
        },
      });
    } catch (err) {
      onFeedback?.(
        sanitizeUserFacingError(err, 'Não foi possível selecionar o local informado.')
      );
    } finally {
      setIsResolving(false);
    }
  };

  // Explicit "Pesquisar" button or Enter key: Text Search by place name (e.g. "Shopee Hub Guarulhos", "Condomínio X")
  // with fallback to Places JS SDK & Geocoding API
  const handleManualSearch = async () => {
    const q = value.trim();
    if (q.length < 2) return;

    setIsResolving(true);
    setLocalHint('');
    try {
      const resp = await fetch('/api/places/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: q }),
      });

      if (resp.status === 429) {
        onQuotaExceeded?.();
        onFeedback?.('Limite de pesquisa do Google Maps atingido.');
        return;
      }

      if (resp.ok) {
        const json = (await resp.json()) as {
          places?: Array<{
            placeId: string;
            displayName: string;
            formattedAddress: string;
            label: string;
            lat: number;
            lng: number;
          }>;
        };
        const places = Array.isArray(json.places) ? json.places : [];

        if (places.length === 1) {
          const p = places[0];
          suppressAutocompleteRef.current = true;
          onChangeValue(p.label);
          onSelectPlace({
            address: p.label,
            coords: { lat: p.lat, lng: p.lng, formattedAddress: p.label },
          });
          setSuggestions([]);
          setDropdownOpen(false);
          return;
        }

        if (places.length > 1) {
          setSuggestions(
            places.map((p) => ({
              placeId: p.placeId,
              mainText: p.displayName || p.formattedAddress,
              secondaryText: p.formattedAddress,
              fullText: p.label,
              lat: p.lat,
              lng: p.lng,
            }))
          );
          setDropdownOpen(true);
          setLocalHint(`${places.length} locais encontrados — selecione o correto abaixo:`);
          return;
        }
      }

      // Fallback 1: Places API (New) JS SDK Text Search
      const jsPlaces = await tryJsPlacesTextSearch(q);
      const firstJsPlace = jsPlaces?.[0];
      if (
        jsPlaces &&
        jsPlaces.length === 1 &&
        firstJsPlace &&
        typeof firstJsPlace.lat === 'number' &&
        typeof firstJsPlace.lng === 'number'
      ) {
        suppressAutocompleteRef.current = true;
        onChangeValue(firstJsPlace.fullText);
        onSelectPlace({
          address: firstJsPlace.fullText,
          coords: {
            lat: firstJsPlace.lat,
            lng: firstJsPlace.lng,
            formattedAddress: firstJsPlace.fullText,
          },
        });
        setSuggestions([]);
        setDropdownOpen(false);
        return;
      }
      if (jsPlaces && jsPlaces.length > 1) {
        setSuggestions(jsPlaces);
        setDropdownOpen(true);
        setLocalHint(`${jsPlaces.length} locais encontrados — selecione o correto abaixo:`);
        return;
      }

      // Fallback 2: Geocoding API
      const geoQuery = q.toLowerCase().includes('brasil') ? q : `${q}, Brasil`;
      const geoResp = await fetch('/api/geocode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: geoQuery }),
      });
      if (geoResp.status === 429) {
        onQuotaExceeded?.();
        onFeedback?.('Limite de localização do Google Maps atingido.');
        return;
      }
      const geo = (await geoResp.json()) as {
        lat?: number;
        lng?: number;
        formattedAddress?: string;
        error?: string;
      };
      if (!geoResp.ok || typeof geo.lat !== 'number' || typeof geo.lng !== 'number') {
        setLocalHint(`Nenhum local encontrado para "${q}". Tente incluir a cidade ou bairro.`);
        return;
      }

      const formatted = geo.formattedAddress || q;
      suppressAutocompleteRef.current = true;
      onChangeValue(formatted);
      onSelectPlace({
        address: formatted,
        coords: { lat: geo.lat, lng: geo.lng, formattedAddress: formatted },
      });
      setSuggestions([]);
      setDropdownOpen(false);
    } catch {
      setLocalHint('Erro de conexão ao pesquisar o endereço. Tente novamente.');
    } finally {
      setIsResolving(false);
    }
  };

  const busy = isResolving || isBusyExternal;

  return (
    <div ref={containerRef} className="space-y-1 relative">
      <label
        htmlFor={id}
        className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5"
      >
        {label}
      </label>

      <div className="flex items-center gap-1.5">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id={id}
            type="text"
            value={value}
            autoComplete="off"
            onFocus={() => {
              if (suggestions.length > 0) setDropdownOpen(true);
            }}
            onChange={(e) => {
              onChangeValue(e.target.value);
              if (e.target.value.trim().length >= 3) {
                setDropdownOpen(true);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleManualSearch();
              } else if (e.key === 'Escape') {
                setDropdownOpen(false);
              }
            }}
            placeholder={placeholder}
            className="w-full min-h-[38px] pl-8 pr-7 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          {isSearching ? (
            <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          ) : value ? (
            <button
              type="button"
              onClick={() => {
                setSuggestions([]);
                setDropdownOpen(false);
                setLocalHint('');
                onClear();
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              aria-label="Limpar endereço"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onUseGps}
          disabled={busy}
          className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer disabled:opacity-40"
          title="Usar minha localização GPS atual"
        >
          <LocateFixed className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={handleManualSearch}
          disabled={busy || value.trim().length < 2}
          className="min-h-[38px] px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:bg-slate-800 dark:hover:bg-white cursor-pointer disabled:opacity-40 whitespace-nowrap inline-flex items-center gap-1"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <span>Pesquisar</span>}
        </button>
      </div>

      {/* Autocomplete / Place Name Search Dropdown */}
      {dropdownOpen && suggestions.length > 0 && (
        <div className="absolute left-0 right-0 top-full mt-1 z-50 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
          {localHint && (
            <div className="px-3 py-1.5 bg-blue-50 dark:bg-blue-950/50 text-[11px] font-semibold text-blue-800 dark:text-blue-300 border-b border-slate-200 dark:border-slate-800">
              {localHint}
            </div>
          )}
          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {suggestions.map((opt, idx) => (
              <button
                key={`${opt.placeId || opt.fullText}-${idx}`}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  void handleChooseOption(opt);
                }}
                className="w-full px-3 py-2.5 text-left hover:bg-blue-50/70 dark:hover:bg-slate-800 flex items-start gap-2 transition-colors cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                    {opt.mainText}
                  </div>
                  {opt.secondaryText && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {opt.secondaryText}
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
          <div className="px-3 py-1 bg-slate-50 dark:bg-slate-950 border-t border-slate-100 dark:border-slate-800 text-[10px] text-slate-400 flex items-center justify-between">
            <span>Pesquisa por nome de local ou endereço</span>
            <span>Toque para selecionar</span>
          </div>
        </div>
      )}

      {localHint && !dropdownOpen && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400">{localHint}</p>
      )}

      {selectedCoords?.formattedAddress && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-emerald-700 dark:text-emerald-400">
          <span className="truncate">✓ {selectedCoords.formattedAddress}</span>
          <button
            type="button"
            onClick={onClear}
            className="text-slate-400 hover:text-rose-600 shrink-0 cursor-pointer"
            title="Remover endereço salvo"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
