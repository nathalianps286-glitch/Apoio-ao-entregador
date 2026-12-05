import React, { useMemo, useState } from 'react';
import {
  History,
  CheckCircle2,
  Package,
  Route as RouteIcon,
  Clock,
  Fuel,
  TrendingDown,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { CompletedRouteHistoryEntry, DeliveryPackage } from '../types/logistics';
import { formatDuration } from '../utils/groupingAndRouting';

interface RouteHistoryPanelProps {
  history: CompletedRouteHistoryEntry[];
  onReloadRoute: (packages: DeliveryPackage[]) => void;
  onDeleteEntry: (id: string) => void;
  onClearHistory: () => void;
  onCloseModal?: () => void;
}

export const RouteHistoryPanel: React.FC<RouteHistoryPanelProps> = ({
  history,
  onReloadRoute,
  onDeleteEntry,
  onClearHistory,
  onCloseModal,
}) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const totals = useMemo(() => {
    return history.reduce(
      (acc, item) => {
        acc.routes += 1;
        acc.delivered += item.deliveredPackages;
        acc.totalPackages += item.totalPackages;
        acc.km += item.totalDistanceKm;
        acc.costBrl += item.fuelCostBrl;
        acc.savedBrl += item.savedFuelCostBrl;
        return acc;
      },
      { routes: 0, delivered: 0, totalPackages: 0, km: 0, costBrl: 0, savedBrl: 0 }
    );
  }, [history]);

  return (
    <div className="space-y-4">
      {/* Header & Cumulative Totals */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <History className="w-4 h-4 text-blue-600" />
              Histórico de Rotas Finalizadas ({history.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Todas as rotas concluídas ou encerradas ficam salvas automaticamente aqui, mantendo o mapa livre para a próxima jornada.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {history.length > 0 && (
              <button
                type="button"
                onClick={onClearHistory}
                className="min-h-[34px] px-3 rounded-lg border border-rose-200 dark:border-rose-900/70 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Limpar Histórico</span>
              </button>
            )}
            {onCloseModal && (
              <button
                type="button"
                onClick={onCloseModal}
                className="min-h-[34px] min-w-[34px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white flex items-center justify-center cursor-pointer"
                aria-label="Fechar histórico"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {history.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Rotas Concluídas
              </div>
              <div className="mt-1 text-lg font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
                {totals.routes}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Pacotes Entregues
              </div>
              <div className="mt-1 text-lg font-extrabold font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                {totals.delivered}/{totals.totalPackages}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Distância Acumulada
              </div>
              <div className="mt-1 text-lg font-extrabold font-mono text-slate-950 dark:text-white tabular-nums">
                {totals.km.toFixed(1).replace('.', ',')} km
              </div>
            </div>

            <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900">
              <div className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                Combustível Poupado
              </div>
              <div className="mt-1 text-lg font-extrabold font-mono text-emerald-800 dark:text-emerald-300 tabular-nums">
                R$ {totals.savedBrl.toFixed(2).replace('.', ',')}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Route History Entries */}
      {history.length === 0 ? (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center">
          <History className="w-9 h-9 text-slate-400 mx-auto mb-2" />
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Nenhuma rota finalizada no histórico ainda
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
            Assim que você concluir as paradas de uma rota ou clicar em <strong>Finalizar / Sair da Rota</strong>, ela será arquivada aqui com os dados de entregas e combustível.
          </p>
        </section>
      ) : (
        <div className="space-y-3">
          {history.map((entry) => {
            const isExpanded = expandedId === entry.id;
            return (
              <section
                key={entry.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {entry.finishedAtLabel}
                      </span>
                      {entry.cityLabel && (
                        <>
                          <span className="text-slate-300 dark:text-slate-700">·</span>
                          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                            {entry.cityLabel}
                          </span>
                        </>
                      )}
                      <span className="text-slate-300 dark:text-slate-700">·</span>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {entry.vehicleModel}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                      <span className="inline-flex items-center gap-1 font-medium">
                        <Package className="w-3.5 h-3.5 text-emerald-600" />
                        <strong className="font-mono text-slate-950 dark:text-white">
                          {entry.deliveredPackages}/{entry.totalPackages}
                        </strong>{' '}
                        entregues
                        {entry.absentPackages > 0 ? ` (${entry.absentPackages} ausentes)` : ''}
                      </span>

                      <span className="inline-flex items-center gap-1 font-medium">
                        <RouteIcon className="w-3.5 h-3.5 text-blue-600" />
                        <strong className="font-mono text-slate-950 dark:text-white">
                          {entry.totalDistanceKm.toFixed(1).replace('.', ',')} km
                        </strong>{' '}
                        ({entry.completedStops}/{entry.totalStops} paradas)
                      </span>

                      <span className="inline-flex items-center gap-1 font-medium">
                        <Clock className="w-3.5 h-3.5 text-indigo-600" />
                        <span className="font-mono">
                          {entry.journeySeconds > 0
                            ? formatDuration(entry.journeySeconds)
                            : '0 min'}
                        </span>
                      </span>

                      <span className="inline-flex items-center gap-1 font-medium">
                        <Fuel className="w-3.5 h-3.5 text-amber-600" />
                        <span className="font-mono">
                          R$ {entry.fuelCostBrl.toFixed(2).replace('.', ',')} (
                          {entry.fuelLitersUsed.toFixed(2).replace('.', ',')} {entry.fuelUnitLabel})
                        </span>
                      </span>

                      {entry.savedFuelCostBrl > 0 && (
                        <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                          <TrendingDown className="w-3.5 h-3.5" />
                          <span className="font-mono">
                            -R$ {entry.savedFuelCostBrl.toFixed(2).replace('.', ',')} poupados
                          </span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedId((prev) => (prev === entry.id ? null : entry.id))
                      }
                      className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
                    >
                      {isExpanded ? (
                        <>
                          <ChevronUp className="w-3.5 h-3.5" />
                          <span>Ocultar</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          <span>Ver Pacotes ({entry.packagesSnapshot.length})</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => onReloadRoute(entry.packagesSnapshot)}
                      className="min-h-[34px] px-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                      title="Reabrir esta rota no mapa"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reabrir no Mapa</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeleteEntry(entry.id)}
                      className="min-h-[34px] min-w-[34px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600 flex items-center justify-center cursor-pointer"
                      title="Excluir registro do histórico"
                      aria-label="Excluir registro do histórico"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {isExpanded && entry.packagesSnapshot.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                        <tr>
                          <th className="py-1.5 pr-2 font-semibold">Pedido</th>
                          <th className="py-1.5 px-2 font-semibold">Comprador</th>
                          <th className="py-1.5 px-2 font-semibold">Endereço</th>
                          <th className="py-1.5 pl-2 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                        {entry.packagesSnapshot.map((pkg) => (
                          <tr key={pkg.id} className="text-slate-700 dark:text-slate-300">
                            <td className="py-1.5 pr-2 font-mono text-[11px] whitespace-nowrap">
                              {pkg.orderNumber}
                            </td>
                            <td className="py-1.5 px-2 font-medium truncate max-w-[140px]">
                              {pkg.buyerName}
                            </td>
                            <td className="py-1.5 px-2 truncate max-w-[260px]">
                              {pkg.street}, {pkg.number}
                              {pkg.neighborhood ? ` · ${pkg.neighborhood}` : ''}
                            </td>
                            <td className="py-1.5 pl-2 whitespace-nowrap">
                              <span
                                className={`font-semibold ${
                                  pkg.status === 'delivered'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : pkg.status === 'absent'
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-slate-500'
                                }`}
                              >
                                {pkg.status === 'delivered'
                                  ? `Entregue ${pkg.deliveredAt || ''}`
                                  : pkg.status === 'absent'
                                  ? 'Ausente'
                                  : 'Pendente'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
