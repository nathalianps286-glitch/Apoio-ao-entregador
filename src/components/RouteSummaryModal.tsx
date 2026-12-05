import React from 'react';
import {
  CheckCircle2,
  X,
  Package,
  Route as RouteIcon,
  Clock,
  Fuel,
  TrendingDown,
  Download,
  FileSpreadsheet,
  LogOut,
  History,
} from 'lucide-react';
import {
  FuelForecastResult,
  RouteFuelSavingsComparison,
} from '../utils/fuelCalculator';
import { formatDuration } from '../utils/groupingAndRouting';

interface RouteSummaryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onExitAndClearMap: () => void;
  onOpenHistory: () => void;
  onDownloadReport: () => void;
  onStartNewRoute: () => void;
  vehicleModel: string;
  deliveredPackagesCount: number;
  totalPackagesCount: number;
  absentPackagesCount: number;
  completedStopsCount: number;
  totalStopsCount: number;
  stopsSavedByGrouping: number;
  elapsedSeconds: number;
  estimatedDurationSeconds: number;
  fuelForecast: FuelForecastResult;
  fuelSavings: RouteFuelSavingsComparison;
}

function formatJourneyTime(seconds: number): string {
  if (seconds <= 0) return '0 min';
  if (seconds < 60) return `${seconds}s`;
  return formatDuration(seconds);
}

export const RouteSummaryModal: React.FC<RouteSummaryModalProps> = ({
  isOpen,
  onClose,
  onExitAndClearMap,
  onOpenHistory,
  onDownloadReport,
  onStartNewRoute,
  vehicleModel,
  deliveredPackagesCount,
  totalPackagesCount,
  absentPackagesCount,
  completedStopsCount,
  totalStopsCount,
  stopsSavedByGrouping,
  elapsedSeconds,
  estimatedDurationSeconds,
  fuelForecast,
  fuelSavings,
}) => {
  if (!isOpen) return null;

  const usedStopwatch = elapsedSeconds >= 10;
  const journeySeconds = usedStopwatch ? elapsedSeconds : estimatedDurationSeconds;
  const deliveryRate =
    totalPackagesCount > 0
      ? Math.round((deliveredPackagesCount / totalPackagesCount) * 100)
      : 100;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="route-summary-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 pt-5 pb-4 border-b border-slate-100 dark:border-slate-800 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <h2
                id="route-summary-title"
                className="text-base font-extrabold text-slate-950 dark:text-white tracking-tight"
              >
                Resumo da Rota Finalizada
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {vehicleModel} · {completedStopsCount}/{totalStopsCount} paradas concluídas
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            aria-label="Fechar resumo da rota"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Primary 3 KPI Grid */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <Package className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span className="truncate">Entregues</span>
              </div>
              <div className="mt-1 text-lg font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
                {deliveredPackagesCount}/{totalPackagesCount}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                {absentPackagesCount > 0
                  ? `${absentPackagesCount} ausente${absentPackagesCount > 1 ? 's' : ''}`
                  : `${deliveryRate}% sucesso`}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <RouteIcon className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="truncate">km Rodados</span>
              </div>
              <div className="mt-1 text-lg font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
                {fuelForecast.totalRouteKm.toFixed(1).replace('.', ',')} km
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                {fuelForecast.legs.extraTransitKm > 0
                  ? `+${fuelForecast.legs.extraTransitKm.toFixed(1)} km casa/hub`
                  : `${totalStopsCount} paradas`}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <Clock className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span className="truncate">Jornada</span>
              </div>
              <div className="mt-1 text-lg font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
                {formatJourneyTime(journeySeconds)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                {usedStopwatch ? 'Cronometrado' : 'Tempo estimado'}
              </div>
            </div>
          </div>

          {/* Fuel Economy vs Initial Unoptimized Route */}
          <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-900 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-emerald-900 dark:text-emerald-300 flex items-center gap-1.5">
                  <TrendingDown className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>Economia de Combustível vs. Rota Inicial</span>
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-2xl font-extrabold font-mono text-emerald-800 dark:text-emerald-300 tabular-nums">
                    R$ {fuelSavings.savedCostBrl.toFixed(2).replace('.', ',')}
                  </span>
                  {fuelSavings.savedPercent > 0 && (
                    <span className="text-xs font-bold font-mono text-emerald-700 dark:text-emerald-400">
                      (-{fuelSavings.savedPercent}%)
                    </span>
                  )}
                </div>
              </div>

              <div className="text-right font-mono text-xs tabular-nums text-emerald-900 dark:text-emerald-300">
                <div className="font-bold">
                  {fuelSavings.savedLiters.toFixed(2).replace('.', ',')} {fuelSavings.unitLabel}{' '}
                  poupados
                </div>
                <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                  -{fuelSavings.savedKm.toFixed(1).replace('.', ',')} km evitados
                </div>
              </div>
            </div>

            {/* Side-by-side comparison */}
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-emerald-200/70 dark:border-emerald-900/70 text-[11px] tabular-nums">
              <div className="p-2 rounded-lg bg-white/80 dark:bg-slate-900/70">
                <div className="text-slate-500 dark:text-slate-400 font-medium">
                  Rota inicial (sem otimizar)
                </div>
                <div className="font-mono font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                  {fuelSavings.initialDeliveryKm.toFixed(1).replace('.', ',')} km · R${' '}
                  {fuelSavings.initialCostBrl.toFixed(2).replace('.', ',')}
                </div>
              </div>

              <div className="p-2 rounded-lg bg-white/80 dark:bg-slate-900/70">
                <div className="text-emerald-700 dark:text-emerald-400 font-semibold">
                  Rota otimizada (realizada)
                </div>
                <div className="font-mono font-bold text-slate-950 dark:text-white mt-0.5">
                  {fuelSavings.optimizedDeliveryKm.toFixed(1).replace('.', ',')} km · R${' '}
                  {fuelSavings.optimizedCostBrl.toFixed(2).replace('.', ',')}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-900/85 dark:text-emerald-300/90">
              <span className="inline-flex items-center gap-1 font-medium">
                <Fuel className="w-3.5 h-3.5 shrink-0" />
                Gasto total do dia: R${' '}
                {fuelForecast.costTotalRouteBrl.toFixed(2).replace('.', ',')} (
                {fuelForecast.litersTotalRoute.toFixed(2).replace('.', ',')}{' '}
                {fuelForecast.unitLabel})
              </span>
              {stopsSavedByGrouping > 0 && (
                <span className="font-semibold">
                  -{stopsSavedByGrouping}{' '}
                  {stopsSavedByGrouping === 1 ? 'parada agrupada' : 'paradas agrupadas'}
                </span>
              )}
            </div>
          </div>

          {/* Next Refuel Status Line */}
          <div className="px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
            <span className="text-slate-600 dark:text-slate-400">
              Tanque estimado ao final:{' '}
              <strong className="font-mono text-slate-950 dark:text-white">
                {fuelForecast.tankPercentAfterRoute}%
              </strong>
            </span>
            <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
              Próx. abastecimento: {fuelForecast.estimatedRefuelDateLabel}
            </span>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950/70 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onOpenHistory}
              className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <History className="w-3.5 h-3.5 text-blue-600" />
              <span>Ver Histórico</span>
            </button>
            <button
              type="button"
              onClick={onDownloadReport}
              className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Relatório (.xlsx)</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onStartNewRoute}
              className="min-h-[38px] px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Nova Rota</span>
            </button>
            <button
              type="button"
              onClick={onExitAndClearMap}
              className="min-h-[38px] px-3.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              title="Salva no histórico e remove a rota concluída do mapa"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sair da Rota (Limpar Mapa)</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
