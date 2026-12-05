import React, { useMemo } from 'react';
import {
  CheckCircle2,
  XCircle,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Navigation,
  MessageCircle,
  Users,
  MapPin,
  Package,
  RotateCcw,
  ChevronRight,
  Radio,
  Smartphone,
  LogOut,
  History,
  FileSpreadsheet,
} from 'lucide-react';
import {
  DeliveryPackage,
  GroupedStop,
  VehicleZoneConfig,
  VehicleZoneId,
} from '../types/logistics';
import { formatDistance, formatDuration } from '../utils/groupingAndRouting';
import {
  buildWhatsAppUrl,
  getWhatsAppLinkTarget,
  renderWhatsAppMessage,
  validateWhatsAppPhone,
} from '../utils/whatsapp';
import { formatPhoneDisplay } from '../utils/spreadsheetParser';
import { copySpxOrderCodeForLaunch, getSpxAppLaunchUrl } from '../utils/spxPartnerBridge';

interface CurrentStopHeroProps {
  currentStop: GroupedStop | null;
  allStops: GroupedStop[];
  zones: VehicleZoneConfig[];
  whatsappTemplate: string;
  driverName: string;
  // Voice copilot props
  isListening: boolean;
  continuousMode: boolean;
  voiceEnabled: boolean;
  speakVehicleZone: boolean;
  isSpeaking: boolean;
  lastTranscript: string;
  lastFeedback: string;
  speechSupported: boolean;
  onToggleVoiceEnabled: () => void;
  onToggleSpeakVehicleZone: () => void;
  onStartVoiceOnce: () => void;
  onToggleContinuousVoice: () => void;
  onRepeatCurrentStop: () => void;
  onSimulateCommand: (cmd: string) => void;
  // Stop/Package actions
  onDeliverStop: (stopId: string) => void;
  onMarkStopAbsent: (stopId: string, reason?: string) => void;
  onUpdatePackageStatus: (pkgId: string, status: DeliveryPackage['status']) => void;
  onAssignPackageZone: (pkgId: string, zoneId: VehicleZoneId) => void;
  onMarkWhatsAppSent: (pkgId: string) => void;
  onSelectStop: (stopId: string) => void;
  onFinishRoute?: () => void;
  onExitFinishedRoute?: () => void;
  onOpenHistory?: () => void;
  onOpenImport?: () => void;
}

export const CurrentStopHero: React.FC<CurrentStopHeroProps> = ({
  currentStop,
  allStops,
  zones,
  whatsappTemplate,
  driverName,
  isListening,
  continuousMode,
  voiceEnabled,
  speakVehicleZone,
  isSpeaking,
  lastTranscript,
  lastFeedback,
  speechSupported,
  onToggleVoiceEnabled,
  onToggleSpeakVehicleZone,
  onStartVoiceOnce,
  onToggleContinuousVoice,
  onRepeatCurrentStop,
  onSimulateCommand,
  onDeliverStop,
  onMarkStopAbsent,
  onUpdatePackageStatus,
  onAssignPackageZone,
  onMarkWhatsAppSent,
  onSelectStop,
  onFinishRoute,
  onExitFinishedRoute,
  onOpenHistory,
  onOpenImport,
}) => {
  const zoneMap = useMemo(() => {
    const rec: Record<string, VehicleZoneConfig> = {};
    for (const z of zones) rec[z.id] = z;
    return rec;
  }, [zones]);

  // Same-street upcoming stops shown right underneath the current stop
  const sameStreetUpcoming = useMemo(() => {
    if (!currentStop) return [];
    return allStops.filter(
      (s) =>
        s.id !== currentStop.id &&
        s.status !== 'completed' &&
        s.normalizedStreet === currentStop.normalizedStreet
    );
  }, [allStops, currentStop]);

  // Immediate next stops on OTHER streets (shown if no more stops on the same street)
  const immediateNextOtherStreet = useMemo(() => {
    if (!currentStop) return [];
    const currentIndex = allStops.findIndex((s) => s.id === currentStop.id);
    return allStops
      .slice(currentIndex + 1)
      .filter(
        (s) =>
          s.status !== 'completed' &&
          s.normalizedStreet !== currentStop.normalizedStreet
      )
      .slice(0, 3);
  }, [allStops, currentStop]);

  return (
    <div className="space-y-4">
      {/* Voice Copilot Control Bar */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Auxiliar de Bordo por Voz
              </h2>
              {isListening && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400">
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                  Ouvindo
                </span>
              )}
              {isSpeaking && !isListening && (
                <span className="text-xs font-medium text-blue-600 dark:text-blue-400">
                  Falando...
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              {lastFeedback ||
                'Diga "Entregue", "Ausente", "Próximo", "Repetir" ou "Porta-malas"'}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleVoiceEnabled}
              className="min-h-[44px] min-w-[44px] px-3 flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              title={voiceEnabled ? 'Silenciar voz' : 'Ativar voz'}
              aria-label={voiceEnabled ? 'Silenciar voz' : 'Ativar voz'}
            >
              {voiceEnabled ? (
                <Volume2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              ) : (
                <VolumeX className="w-4 h-4 text-slate-400" />
              )}
            </button>

            <button
              type="button"
              onClick={onRepeatCurrentStop}
              className="min-h-[44px] px-3 flex items-center gap-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
              title="Falar parada atual em voz alta"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Falar</span>
            </button>

            <button
              type="button"
              onClick={onToggleContinuousVoice}
              className={`min-h-[44px] px-3.5 flex items-center gap-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                continuousMode
                  ? 'bg-rose-600 text-white hover:bg-rose-700'
                  : 'bg-slate-900 dark:bg-blue-600 text-white hover:bg-slate-800 dark:hover:bg-blue-700'
              }`}
              title={
                speechSupported
                  ? 'Modo mãos-livres contínuo'
                  : 'Reconhecimento de voz indisponível neste navegador'
              }
            >
              {continuousMode ? (
                <>
                  <MicOff className="w-4 h-4" />
                  <span>Pausar Voz</span>
                </>
              ) : (
                <>
                  <Radio className="w-4 h-4" />
                  <span>Mãos-Livres</span>
                </>
              )}
            </button>

            {!continuousMode && (
              <button
                type="button"
                onClick={onStartVoiceOnce}
                className={`min-h-[44px] min-w-[44px] px-3 flex items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                  isListening
                    ? 'bg-rose-50 dark:bg-rose-950 border-rose-300 dark:border-rose-700 text-rose-600'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
                title="Falar um comando agora"
                aria-label="Falar um comando agora"
              >
                <Mic className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {lastTranscript && (
          <div className="mt-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-500 dark:text-slate-400">
              Último comando: <strong className="text-slate-800 dark:text-slate-200">“{lastTranscript}”</strong>
            </span>
          </div>
        )}

        {/* Opt-in setting for speaking vehicle compartment (OFF by default) */}
        <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={speakVehicleZone}
              onChange={onToggleSpeakVehicleZone}
              className="rounded accent-blue-600 w-3.5 h-3.5"
            />
            <span>Reproduzir local no carro na leitura de voz</span>
          </label>
          <span className="text-[11px] text-slate-400">
            {speakVehicleZone ? 'Ativado (lê apenas se definido)' : 'Desativado'}
          </span>
        </div>

        {/* Quick tap voice triggers for noisy cabins / testing */}
        <div className="mt-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-400 mr-1">Atalhos de voz:</span>
          {[
            { label: '“Iniciar rota”', cmd: 'iniciar rota' },
            { label: '“Dar baixa”', cmd: 'dar baixa' },
            { label: '“Ausente”', cmd: 'ausente' },
            { label: '“Próximo”', cmd: 'próximo' },
            { label: '“Porta-malas”', cmd: 'porta-malas' },
            { label: '“Banco frente”', cmd: 'banco da frente' },
          ].map((item) => (
            <button
              key={item.cmd}
              type="button"
              onClick={() => onSimulateCommand(item.cmd)}
              className="px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              {item.label}
            </button>
          ))}
        </div>
      </section>

      {/* PRIMARY FOCAL ANCHOR: Current / Next Package Stop on TOP */}
      {currentStop ? (
        <section className="bg-white dark:bg-slate-900 border-2 border-blue-600 dark:border-blue-500 rounded-xl overflow-hidden">
          {/* Top Zone Color Accent Bar (thin top strip — never thick left border) */}
          <div
            className="h-1.5 w-full"
            style={{
              backgroundColor:
                zoneMap[currentStop.primaryZone]?.colorHex || '#1D4ED8',
            }}
          />

          <div className="p-4 sm:p-5">
            {/* Clean unboxed metadata kicker */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
              <div className="flex items-center gap-2 font-medium">
                <span className="font-mono font-bold text-blue-700 dark:text-blue-400 tabular-nums">
                  Parada #{currentStop.stopNumber}
                </span>
                <span aria-hidden="true">·</span>
                <span>Próxima entrega</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  ETA {currentStop.etaTime || '--:--'}
                </span>
              </div>
              <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {formatDistance(currentStop.legDistanceMeters)} ·{' '}
                {formatDuration(currentStop.legDurationSeconds)}
              </div>
            </div>

            {/* Dominant Address Headline */}
            <div className="mt-2 flex items-start justify-between gap-3">
              <div>
                <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-950 dark:text-white leading-snug">
                  {currentStop.primaryAddress}
                </h1>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                  <span>{currentStop.neighborhood}</span>
                  <span aria-hidden="true">·</span>
                  <span>{currentStop.city}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                    {currentStop.packages.length}{' '}
                    {currentStop.packages.length > 1 ? 'pacotes nesta parada' : 'pacote'}
                  </span>
                </div>
              </div>
            </div>

            {/* Grouping insight callout (unboxed hairline strip) */}
            {currentStop.packages.length > 1 && (
              <div className="mt-3 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                  <Users className="w-3.5 h-3.5" />
                  {currentStop.isProximityGrouped
                    ? 'Agrupamento por Proximidade'
                    : currentStop.isMultiBuyer
                    ? 'Mesmo número · Multi-Comprador'
                    : 'Mesmo número · Múltiplos Pacotes'}
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  {currentStop.isProximityGrouped
                    ? `Endereços a até ${currentStop.proximityMeters}m — estacione 1 vez`
                    : `${currentStop.packages.length} pacotes agrupados no mesmo endereço/número`}
                </span>
              </div>
            )}

            {/* Package list inside the current stop (colored by vehicle zone) */}
            <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800 border-t border-b border-slate-100 dark:border-slate-800">
              {currentStop.packages.map((pkg) => {
                const zone = zoneMap[pkg.vehicleZone] || zoneMap.unassigned;
                const sameBuyerPkgs = currentStop.packages.filter(
                  (p) => p.buyerName.toLowerCase().trim() === pkg.buyerName.toLowerCase().trim()
                );
                const msg = renderWhatsAppMessage(whatsappTemplate, {
                  pkg,
                  etaTime: currentStop.etaTime,
                  packageCountForBuyer: sameBuyerPkgs.length,
                  driverName,
                  buyerPackages: sameBuyerPkgs,
                });
                const waUrl = buildWhatsAppUrl(pkg.phone, msg);

                return (
                  <div key={pkg.id} className="py-3 flex flex-col gap-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {/* Painted Color Swatch + Explicit Zone Text (no hue-only signaling) */}
                          <span
                            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-semibold shrink-0"
                            style={{
                              backgroundColor: zone?.colorHex || '#64748B',
                              color: zone?.textOnColor || '#FFFFFF',
                            }}
                          >
                            {zone?.label || 'A Organizar'}
                          </span>
                          <span className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                            {pkg.buyerName}
                          </span>
                          <span className="text-xs text-slate-400">·</span>
                          <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                            {pkg.platform}
                          </span>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                          <span className="font-mono font-semibold text-blue-700 dark:text-blue-400 tabular-nums">
                            Pedido: {pkg.orderNumber}
                          </span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            — Cliente: {pkg.buyerName}
                          </span>
                          {pkg.complement && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-slate-700 dark:text-slate-300">
                                {pkg.complement}
                              </span>
                            </>
                          )}
                          {pkg.number && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Nº {pkg.number}</span>
                            </>
                          )}
                        </div>

                        {pkg.notes && (
                          <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                            Obs: {pkg.notes}
                          </p>
                        )}
                      </div>

                      {/* Individual Status Indicator & Toggle */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdatePackageStatus(
                              pkg.id,
                              pkg.status === 'delivered' ? 'pending' : 'delivered'
                            )
                          }
                          className={`min-h-[38px] px-2.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                            pkg.status === 'delivered'
                              ? 'bg-emerald-600 border-emerald-600 text-white'
                              : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-emerald-500'
                          }`}
                        >
                          {pkg.status === 'delivered' ? 'Entregue ✓' : 'Entregar'}
                        </button>
                      </div>
                    </div>

                    {/* Package quick row: Car Zone Painter + WhatsApp with Order # */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor={`zone-${pkg.id}`}
                          className="text-[11px] text-slate-500 dark:text-slate-400"
                        >
                          Local no carro:
                        </label>
                        <select
                          id={`zone-${pkg.id}`}
                          value={pkg.vehicleZone}
                          onChange={(e) =>
                            onAssignPackageZone(
                              pkg.id,
                              e.target.value as VehicleZoneId
                            )
                          }
                          className="text-xs font-medium bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          {zones.map((z) => (
                            <option key={z.id} value={z.id}>
                              {z.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          {formatPhoneDisplay(pkg.phone)}
                        </span>
                        {(() => {
                          const phoneCheck = validateWhatsAppPhone(pkg.phone);
                          if (!phoneCheck.isValid) {
                            return (
                              <span
                                title={phoneCheck.reason}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800"
                              >
                                <MessageCircle className="w-3.5 h-3.5" />
                                <span>Sem WhatsApp</span>
                              </span>
                            );
                          }
                          return (
                            <a
                              href={waUrl}
                              target={getWhatsAppLinkTarget(waUrl)}
                              rel="noopener noreferrer"
                              onClick={() => onMarkWhatsAppSent(pkg.id)}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                                pkg.whatsappSentAt
                                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                                  : 'bg-emerald-600 text-white hover:bg-emerald-700'
                              }`}
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                              <span>
                                {pkg.whatsappSentAt
                                  ? `Avisado ${pkg.whatsappSentAt}`
                                  : 'WhatsApp (App)'}
                              </span>
                            </a>
                          );
                        })()}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Primary Driver Action Bar (Thumb-friendly >= 48px) */}
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() => onDeliverStop(currentStop.id)}
                className="sm:col-span-2 min-h-[48px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-bold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer whitespace-nowrap"
              >
                <CheckCircle2 className="w-5 h-5" />
                <span>
                  Dar Baixa ({currentStop.packages.length}{' '}
                  {currentStop.packages.length > 1 ? 'pacotes' : 'pacote'}) & Próximo
                </span>
              </button>

              <button
                type="button"
                onClick={() => onMarkStopAbsent(currentStop.id, 'Cliente ausente')}
                className="min-h-[48px] px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 font-semibold text-sm flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <XCircle className="w-4 h-4" />
                <span>Ausente</span>
              </button>
            </div>

            {/* External Turn-by-Turn Navigation & SPX Partner Bridge */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href={`https://www.google.com/maps/dir/?api=1&destination=${currentStop.lat},${currentStop.lng}&travelmode=driving`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-semibold text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  Google Maps
                </a>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <a
                  href={`https://waze.com/ul?ll=${currentStop.lat},${currentStop.lng}&navigate=yes`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300 hover:underline whitespace-nowrap"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  Waze
                </a>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <a
                  href={getSpxAppLaunchUrl()}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    const code = currentStop.packages[0]?.orderNumber;
                    copySpxOrderCodeForLaunch(code);
                  }}
                  className="inline-flex items-center gap-1 font-semibold text-orange-700 dark:text-orange-400 hover:underline cursor-pointer whitespace-nowrap"
                  title="Copiar código do pedido e abrir no app SPX Motorista Parceiro"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>Abrir SPX</span>
                </a>
              </div>
            </div>
          </div>
        </section>
      ) : (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 text-center space-y-4">
          <div>
            <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto mb-2" />
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              {allStops.length > 0 ? 'Rota Concluída' : 'Mapa Livre — Nenhuma Rota Ativa'}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              {allStops.length > 0
                ? 'Todas as paradas foram concluídas e salvas no histórico. Saia da rota para limpar os pinos do mapa ou inicie uma nova jornada.'
                : 'A rota anterior foi encerrada e salva no histórico. O mapa está limpo para a sua próxima rota.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2">
            {allStops.length > 0 && onExitFinishedRoute && (
              <button
                type="button"
                onClick={onExitFinishedRoute}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Sair da Rota (Limpar Mapa)</span>
              </button>
            )}
            {onOpenImport && (
              <button
                type="button"
                onClick={onOpenImport}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Importar Nova Rota</span>
              </button>
            )}
            {onOpenHistory && (
              <button
                type="button"
                onClick={onOpenHistory}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 text-slate-800 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <History className="w-4 h-4 text-blue-600" />
                <span>Ver Histórico de Rotas</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* RIGHT BELOW CURRENT STOP: "Próximos da Mesma Rua" */}
      {currentStop && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                {sameStreetUpcoming.length > 0
                  ? `Próximos na ${currentStop.street}`
                  : 'Próximas paradas da sequência'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {sameStreetUpcoming.length > 0
                  ? `${sameStreetUpcoming.length} ${
                      sameStreetUpcoming.length > 1
                        ? 'paradas restantes nesta mesma rua'
                        : 'parada restante nesta mesma rua'
                    } — já prepare os pacotes no banco`
                  : 'Última entrega nesta rua — próximas vias na sequência otimizada'}
              </p>
            </div>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {(sameStreetUpcoming.length > 0
              ? sameStreetUpcoming
              : immediateNextOtherStreet
            ).map((stop) => {
              const zone = zoneMap[stop.primaryZone] || zoneMap.unassigned;
              const buyersPreview = stop.packages
                .map((p) => p.buyerName.split(' ')[0])
                .join(', ');

              return (
                <button
                  key={stop.id}
                  type="button"
                  onClick={() => onSelectStop(stop.id)}
                  className="w-full py-2.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 px-2 -mx-2 rounded-lg transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className="w-8 h-8 rounded-lg font-mono text-xs font-bold flex items-center justify-center shrink-0 tabular-nums"
                      style={{
                        backgroundColor: zone?.colorHex || '#64748B',
                        color: zone?.textOnColor || '#FFFFFF',
                      }}
                    >
                      #{stop.stopNumber}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {stop.primaryAddress}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 truncate">
                        <Package className="w-3 h-3 shrink-0" />
                        <span>
                          {stop.packages.length}{' '}
                          {stop.packages.length > 1 ? 'pacotes' : 'pacote'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{buyersPreview}</span>
                        <span aria-hidden="true">·</span>
                        <span>{zone?.shortLabel}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>{stop.etaTime}</span>
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  </div>
                </button>
              );
            })}

            {sameStreetUpcoming.length === 0 &&
              immediateNextOtherStreet.length === 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                  Esta é a última parada pendente da sua rota atual.
                </p>
              )}
          </div>

          {onFinishRoute && (
            <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Concluiu suas entregas de hoje?
              </span>
              <button
                type="button"
                onClick={onFinishRoute}
                className="min-h-[40px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Rota Finalizada</span>
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
