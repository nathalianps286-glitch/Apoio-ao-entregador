import React, { useMemo, useState } from 'react';
import { Mic, MicOff, Palette, Sparkles, Check, Car } from 'lucide-react';
import {
  DeliveryPackage,
  GroupedStop,
  VehicleZoneConfig,
  VehicleZoneId,
} from '../types/logistics';

interface VehicleOrganizerPanelProps {
  packages: DeliveryPackage[];
  stops: GroupedStop[];
  zones: VehicleZoneConfig[];
  isListening: boolean;
  lastTranscript: string;
  onAssignPackageZone: (pkgId: string, zoneId: VehicleZoneId) => void;
  onUpdateZoneColor: (zoneId: VehicleZoneId, colorHex: string, textOnColor: string) => void;
  onAutoOrganizeByRoute: () => void;
  onStartVoiceForPackage: (pkgId: string) => void;
  onStopVoice: () => void;
  activeVoicePackageId: string | null;
}

const SWATCH_PALETTE = [
  { hex: '#EAB308', text: '#1E293B', name: 'Amarelo' },
  { hex: '#0284C7', text: '#FFFFFF', name: 'Azul' },
  { hex: '#059669', text: '#FFFFFF', name: 'Verde' },
  { hex: '#EA580C', text: '#FFFFFF', name: 'Laranja' },
  { hex: '#7C3AED', text: '#FFFFFF', name: 'Roxo' },
  { hex: '#E11D48', text: '#FFFFFF', name: 'Vermelho' },
  { hex: '#0F766E', text: '#FFFFFF', name: 'Petróleo' },
  { hex: '#475569', text: '#FFFFFF', name: 'Grafite' },
];

export const VehicleOrganizerPanel: React.FC<VehicleOrganizerPanelProps> = ({
  packages,
  stops,
  zones,
  isListening,
  lastTranscript,
  onAssignPackageZone,
  onUpdateZoneColor,
  onAutoOrganizeByRoute,
  onStartVoiceForPackage,
  onStopVoice,
  activeVoicePackageId,
}) => {
  const [selectedZoneFilter, setSelectedZoneFilter] = useState<VehicleZoneId | 'all'>('all');
  const [editingColorZone, setEditingColorZone] = useState<VehicleZoneId | null>(null);

  const zoneCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const pkg of packages) {
      if (pkg.status === 'pending') {
        counts[pkg.vehicleZone] = (counts[pkg.vehicleZone] || 0) + 1;
      }
    }
    return counts;
  }, [packages]);

  const stopNumByPkgId = useMemo(() => {
    const rec: Record<string, number> = {};
    for (const s of stops) {
      for (const p of s.packages) {
        rec[p.id] = s.stopNumber;
      }
    }
    return rec;
  }, [stops]);

  const zoneLookup = useMemo(() => {
    const rec: Record<string, VehicleZoneConfig> = {};
    for (const z of zones) rec[z.id] = z;
    return rec;
  }, [zones]);

  const filteredPackages = useMemo(() => {
    const list = packages.filter((p) => p.status === 'pending');
    const filtered =
      selectedZoneFilter === 'all'
        ? list
        : list.filter((p) => p.vehicleZone === selectedZoneFilter);
    return filtered.sort((a, b) => (stopNumByPkgId[a.id] || 999) - (stopNumByPkgId[b.id] || 999));
  }, [packages, selectedZoneFilter, stopNumByPkgId]);

  const renderZoneBox = (zoneId: VehicleZoneId, className: string) => {
    const z = zoneLookup[zoneId];
    if (!z) return null;
    const count = zoneCounts[zoneId] || 0;
    const isSelected = selectedZoneFilter === zoneId;

    return (
      <button
        type="button"
        onClick={() =>
          setSelectedZoneFilter((prev) => (prev === zoneId ? 'all' : zoneId))
        }
        className={`relative rounded-xl p-3 text-left transition-all cursor-pointer border-2 ${
          isSelected
            ? 'border-slate-950 dark:border-white scale-[1.01]'
            : 'border-transparent hover:opacity-95'
        } ${className}`}
        style={{
          backgroundColor: z.colorHex,
          color: z.textOnColor,
        }}
      >
        <div className="text-[11px] font-semibold opacity-90 truncate">{z.shortLabel}</div>
        <div className="text-2xl font-extrabold font-mono tabular-nums mt-0.5">{count}</div>
        <div className="text-[10px] opacity-85 truncate">
          {count === 1 ? 'pacote' : 'pacotes'}
        </div>
      </button>
    );
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Visual Car Compartments + Color Painter */}
      <div className="lg:col-span-5 space-y-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Car className="w-4 h-4 text-blue-600" />
                Mapa de Carga do Veículo
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Toque em um compartimento para filtrar ou personalize as cores abaixo
              </p>
            </div>
            <button
              type="button"
              onClick={onAutoOrganizeByRoute}
              className="min-h-[40px] px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              title="Organiza automaticamente: primeiras paradas na frente, últimas no fundo do porta-malas"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Auto-Carregar</span>
            </button>
          </div>

          {/* Schematic Top-Down Vehicle Layout */}
          <div className="bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5 max-w-md mx-auto">
            <div className="text-center text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Frente do Veículo (Para-brisa)
            </div>

            {/* Row 1: Driver Seat (static) + Front Passenger Seat */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl p-3 bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-dashed border-slate-300 dark:border-slate-700 flex flex-col justify-center">
                <span className="text-[11px] font-semibold">Motorista</span>
                <span className="text-[10px] mt-0.5">Volante / Painel</span>
              </div>
              {renderZoneBox('front_seat', '')}
            </div>

            {/* Row 2: Floor */}
            <div>{renderZoneBox('floor', 'w-full')}</div>

            {/* Row 3: Back Seats Left & Right */}
            <div className="grid grid-cols-2 gap-2.5">
              {renderZoneBox('back_left', '')}
              {renderZoneBox('back_right', '')}
            </div>

            <div className="border-t border-dashed border-slate-300 dark:border-slate-700 my-1 pt-1 text-center text-[10px] text-slate-400">
              Divisória do Porta-Malas
            </div>

            {/* Row 4 & 5: Trunk Front & Trunk Back */}
            <div className="space-y-2.5">
              {renderZoneBox('trunk_front', 'w-full')}
              {renderZoneBox('trunk_back', 'w-full')}
            </div>

            <div className="text-center text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Tampa Traseira
            </div>
          </div>
        </div>

        {/* Color Customization per Compartment */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <Palette className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Cores das Etiquetas por Localização
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
            A cor escolhida pinta automaticamente todos os pacotes daquele compartimento na lista e no mapa.
          </p>

          <div className="space-y-2">
            {zones
              .filter((z) => z.id !== 'unassigned')
              .map((zone) => (
                <div
                  key={zone.id}
                  className="py-2 border-b border-slate-100 dark:border-slate-800 last:border-b-0"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-5 h-5 rounded-md shrink-0 border border-black/10"
                        style={{ backgroundColor: zone.colorHex }}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {zone.label}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          Voz: “{zone.voiceKeywords[0]}”
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setEditingColorZone((prev) => (prev === zone.id ? null : zone.id))
                      }
                      className="px-2.5 py-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 rounded-md cursor-pointer whitespace-nowrap"
                    >
                      {editingColorZone === zone.id ? 'Fechar' : 'Mudar cor'}
                    </button>
                  </div>

                  {editingColorZone === zone.id && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {SWATCH_PALETTE.map((swatch) => (
                        <button
                          key={swatch.hex}
                          type="button"
                          onClick={() => {
                            onUpdateZoneColor(zone.id, swatch.hex, swatch.text);
                            setEditingColorZone(null);
                          }}
                          className="w-7 h-7 rounded-lg flex items-center justify-center border border-black/15 cursor-pointer hover:scale-105 transition-transform"
                          style={{ backgroundColor: swatch.hex, color: swatch.text }}
                          title={swatch.name}
                        >
                          {zone.colorHex === swatch.hex && <Check className="w-4 h-4" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
          </div>
        </div>
      </div>

      {/* Right: Package Allocation List with Voice Assignment */}
      <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Organizar Pacotes por Voz ou Toque
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Toque no microfone de um pacote e fale o local (ex: “Porta-malas frente” ou “Banco traseiro esquerdo”).
            </p>
          </div>
          {selectedZoneFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setSelectedZoneFilter('all')}
              className="px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              Mostrar todos ({packages.filter((p) => p.status === 'pending').length})
            </button>
          )}
        </div>

        {isListening && activeVoicePackageId && (
          <div className="mt-3 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 flex items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300">
            <span>
              Ouvindo local no carro... Diga <strong>“Banco da frente”</strong>,{' '}
              <strong>“Traseiro esquerdo”</strong>, <strong>“Porta-malas fundo”</strong> ou{' '}
              <strong>“Assoalho”</strong>.
              {lastTranscript ? ` (Ouvido: “${lastTranscript}”)` : ''}
            </span>
            <button
              type="button"
              onClick={onStopVoice}
              className="px-2.5 py-1 bg-rose-600 text-white rounded-md font-semibold cursor-pointer shrink-0"
            >
              Parar
            </button>
          </div>
        )}

        <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800 flex-1 overflow-y-auto max-h-[680px]">
          {filteredPackages.map((pkg) => {
            const zone = zoneLookup[pkg.vehicleZone] || zoneLookup.unassigned;
            const stopNum = stopNumByPkgId[pkg.id];
            const isVoiceTarget = activeVoicePackageId === pkg.id && isListening;

            return (
              <div
                key={pkg.id}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className="w-9 h-9 rounded-lg font-mono text-xs font-bold flex items-center justify-center shrink-0 tabular-nums"
                    style={{
                      backgroundColor: zone.colorHex,
                      color: zone.textOnColor,
                    }}
                  >
                    #{stopNum || '-'}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                      {pkg.street}, {pkg.number}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {pkg.buyerName}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{pkg.orderNumber}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <select
                    value={pkg.vehicleZone}
                    onChange={(e) =>
                      onAssignPackageZone(pkg.id, e.target.value as VehicleZoneId)
                    }
                    className="min-h-[40px] text-xs font-semibold rounded-lg px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                  >
                    {zones.map((z) => (
                      <option key={z.id} value={z.id}>
                        {z.label}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() =>
                      isVoiceTarget ? onStopVoice() : onStartVoiceForPackage(pkg.id)
                    }
                    className={`min-h-[40px] min-w-[40px] px-2.5 rounded-lg flex items-center justify-center gap-1 text-xs font-semibold transition-colors cursor-pointer ${
                      isVoiceTarget
                        ? 'bg-rose-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-blue-600 hover:text-white'
                    }`}
                    title="Ditar localização deste pacote no carro"
                  >
                    {isVoiceTarget ? (
                      <MicOff className="w-4 h-4" />
                    ) : (
                      <Mic className="w-4 h-4" />
                    )}
                    <span className="hidden sm:inline">Voz</span>
                  </button>
                </div>
              </div>
            );
          })}

          {filteredPackages.length === 0 && (
            <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
              Nenhum pacote pendente neste compartimento.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
