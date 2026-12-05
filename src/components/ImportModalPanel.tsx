import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  Upload,
  Download,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RotateCcw,
  ClipboardPaste,
  MessageCircle,
  Map as MapIcon,
  History,
  ArrowLeft,
  Link2,
  Phone,
  MapPin,
  Hash,
  UserCheck,
} from 'lucide-react';
import { CompletedRouteHistoryEntry, DeliveryPackage } from '../types/logistics';
import {
  buildWhatsAppContactsFromInspectedSheet,
  cleanPhone,
  downloadBuyersAndAddressesXlsx,
  downloadShopeeTemplateXlsx,
  formatPhoneDisplay,
  InspectedSpreadsheet,
  inspectRouteSpreadsheet,
  mergeAndUpdatePackagesWithContacts,
  parseRawRouteText,
  RouteColumnMapping,
} from '../utils/spreadsheetParser';
import { extractContactsAcrossSheets } from '../utils/shopeeContactExtractor';
import { validateWhatsAppPhone } from '../utils/whatsapp';
import { RouteHistoryPanel } from './RouteHistoryPanel';
import { sanitizeUserFacingError } from '../utils/errorSanitizer';

export type ImportSectionTab = 'spreadsheet' | 'history';

interface ImportModalPanelProps {
  existingPackages: DeliveryPackage[];
  routeHistory: CompletedRouteHistoryEntry[];
  initialSection?: ImportSectionTab;
  onImportPackages: (packages: DeliveryPackage[], replaceExisting: boolean) => void;
  onSyncPackages: React.Dispatch<React.SetStateAction<DeliveryPackage[]>>;
  onGoToWhatsApp: () => void;
  onGoToRoute: () => void;
  onAddSinglePackage?: (pkg: DeliveryPackage) => void;
  onRestoreDemoRoute: () => void;
  onDeleteHistoryEntry: (id: string) => void;
  onClearHistory: () => void;
  onQuotaExceeded?: () => void;
}

export const ImportModalPanel: React.FC<ImportModalPanelProps> = ({
  existingPackages,
  routeHistory,
  initialSection = 'spreadsheet',
  onImportPackages,
  onSyncPackages,
  onGoToWhatsApp,
  onGoToRoute,
  onRestoreDemoRoute,
  onDeleteHistoryEntry,
  onClearHistory,
  onQuotaExceeded,
}) => {
  const routeFileRef = useRef<HTMLInputElement>(null);

  const [activeSection, setActiveSection] = useState<ImportSectionTab>(initialSection);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);

  // Preserve all valid route orders (with real addresses, names, and codes) so attaching a phone spreadsheet never loses route orders
  const [baselineRouteOrders, setBaselineRouteOrders] = useState<DeliveryPackage[]>(() =>
    existingPackages.filter((p) => p.street && p.street !== 'Endereço da Planilha')
  );

  useEffect(() => {
    const validFromCurrent = existingPackages.filter(
      (p) => p.street && p.street !== 'Endereço da Planilha'
    );
    if (validFromCurrent.length > 0) {
      setBaselineRouteOrders((prev) => {
        const byId = new Map<string, DeliveryPackage>();
        prev.forEach((p) => byId.set(p.id, p));
        validFromCurrent.forEach((p) => byId.set(p.id, p));
        return Array.from(byId.values());
      });
    }
  }, [existingPackages]);

  // Combined pool of route orders (active route + preserved baseline route)
  const routeOrdersPool = useMemo(() => {
    const byId = new Map<string, DeliveryPackage>();
    baselineRouteOrders.forEach((p) => byId.set(p.id, p));
    existingPackages.forEach((p) => {
      if (p.street && p.street !== 'Endereço da Planilha') {
        byId.set(p.id, p);
      } else if (!byId.has(p.id)) {
        byId.set(p.id, p);
      }
    });
    return Array.from(byId.values());
  }, [baselineRouteOrders, existingPackages]);

  const [importStatus, setImportStatus] = useState<{
    type: 'idle' | 'loading' | 'success' | 'error';
    message: string;
  }>({ type: 'idle', message: '' });

  // Inspected spreadsheet state for live column association (Código do Pedido + Telefone + Endereço + Nome na Rota)
  const [inspectedFile, setInspectedFile] = useState<InspectedSpreadsheet | null>(null);
  const [selectedSheetIdx, setSelectedSheetIdx] = useState(0);
  const [customMapping, setCustomMapping] = useState<RouteColumnMapping | null>(null);
  const [replaceRouteMode, setReplaceRouteMode] = useState(false);

  // Paste raw route text mode
  const [showPasteRoute, setShowPasteRoute] = useState(false);
  const [pastedRouteText, setPastedRouteText] = useState('');

  const activeSheet = useMemo(() => {
    if (!inspectedFile) return null;
    return inspectedFile.sheets[selectedSheetIdx] || inspectedFile.sheets[0] || null;
  }, [inspectedFile, selectedSheetIdx]);

  const activeMapping = useMemo(() => {
    if (customMapping) return customMapping;
    return activeSheet?.autoMapping || null;
  }, [customMapping, activeSheet]);

  const geocodeNewPackagesInBackground = async (
    pkgsToCheck: DeliveryPackage[],
    existingIds: Set<string>,
    hasSheetCoords: boolean
  ) => {
    if (hasSheetCoords) return;
    const candidates = pkgsToCheck
      .filter(
        (p) =>
          !existingIds.has(p.id) &&
          p.street &&
          p.street !== 'Endereço da Planilha' &&
          p.street !== 'Endereço capturado via APK'
      )
      .slice(0, 40);

    if (candidates.length === 0) return;

    const addressCache = new Map<string, { lat: number; lng: number }>();

    for (const pkg of candidates) {
      const numPart = pkg.number && !/^s\/?n$/i.test(pkg.number) ? `, ${pkg.number}` : '';
      const query = [
        `${pkg.street}${numPart}`,
        pkg.neighborhood,
        pkg.city,
        pkg.cep,
        'Brasil',
      ]
        .filter(Boolean)
        .join(', ');

      const cacheKey = query.toLowerCase();
      if (addressCache.has(cacheKey)) {
        const cached = addressCache.get(cacheKey)!;
        onSyncPackages((prev) =>
          prev.map((p) => (p.id === pkg.id ? { ...p, lat: cached.lat, lng: cached.lng } : p))
        );
        continue;
      }

      try {
        const resp = await fetch('/api/geocode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            address: query,
            street: pkg.street,
            number: pkg.number,
            neighborhood: pkg.neighborhood,
            city: pkg.city,
            cep: pkg.cep,
          }),
        });
        if (resp.status === 429) {
          onQuotaExceeded?.();
          break;
        }
        if (!resp.ok) continue;
        const data = (await resp.json()) as { lat?: number; lng?: number };
        if (typeof data.lat === 'number' && typeof data.lng === 'number') {
          const coords = { lat: data.lat, lng: data.lng };
          addressCache.set(cacheKey, coords);
          onSyncPackages((prev) =>
            prev.map((p) => (p.id === pkg.id ? { ...p, lat: coords.lat, lng: coords.lng } : p))
          );
        }
      } catch {
        // Ignore single geocode errors and continue with remaining addresses
      }
    }
  };

  // Immediately read spreadsheet, associate Address + Phone + Order Code + Route Customer Name, and update packages!
  const processRouteFile = async (file: File) => {
    setImportStatus({
      type: 'loading',
      message: `Lendo "${file.name}" e associando Endereço, Telefone, Código do Pedido e Nome do Cliente...`,
    });
    try {
      const inspected = await inspectRouteSpreadsheet(file);
      const sheet = inspected.sheets[inspected.selectedSheetIndex];
      if (!sheet || sheet.dataRows.length === 0) {
        throw new Error('A planilha está vazia ou não possui linhas de dados.');
      }

      const crossContacts =
        inspected.sheets.length > 1 ? extractContactsAcrossSheets(inspected.sheets) : undefined;

      // Detect if current packages are solely the 12 built-in demo stops
      const isOnlyDemoRoute =
        routeOrdersPool.length > 0 &&
        routeOrdersPool.every((p) => /^pkg-\d+$/.test(p.id));

      let result = buildWhatsAppContactsFromInspectedSheet(
        sheet,
        routeOrdersPool,
        replaceRouteMode,
        file.name,
        undefined,
        crossContacts
      );

      // If uploading a brand-new real route spreadsheet over demo stops with 0 matches, replace demo stops cleanly
      const hasRealNewAddresses = result.packages.some(
        (p) =>
          !/^pkg-\d+$/.test(p.id) &&
          p.street &&
          p.street !== 'Endereço da Planilha' &&
          p.street !== 'Endereço capturado via APK'
      );

      let effectiveReplace = replaceRouteMode;
      if (!replaceRouteMode && isOnlyDemoRoute && result.matchedExistingCount === 0 && hasRealNewAddresses) {
        effectiveReplace = true;
        setReplaceRouteMode(true);
        result = buildWhatsAppContactsFromInspectedSheet(
          sheet,
          [],
          true,
          file.name,
          undefined,
          crossContacts
        );
      }

      if (effectiveReplace) {
        const validNew = result.packages.filter(
          (p) => p.street && p.street !== 'Endereço da Planilha'
        );
        if (validNew.length > 0) {
          setBaselineRouteOrders(validNew);
        }
      }

      const existingIds = new Set(routeOrdersPool.map((p) => p.id));
      const hasSheetCoords = sheet.autoMapping.lat >= 0 && sheet.autoMapping.lng >= 0;

      setInspectedFile(inspected);
      setSelectedSheetIdx(inspected.selectedSheetIndex);
      setCustomMapping({ ...result.usedMapping });

      // Immediately sync the associated packages into the app state so WhatsApp and Route have them right away!
      onSyncPackages(result.packages);

      const withPhoneCount = result.packages.filter(
        (p) => cleanPhone(p.phone).length >= 10
      ).length;

      setImportStatus({
        type: 'success',
        message: effectiveReplace
          ? `Nova rota carregada com sucesso! ${result.packages.length} pedido(s) importados com Endereço, Código e Nome (${withPhoneCount} com WhatsApp pronto).`
          : `Lista telefônica gerada com sucesso! ${result.importedOrdersCount} linha(s) lida(s), ${result.matchedExistingCount} pedido(s) em rota vinculado(s) com Nome, Endereço e Código do Pedido (${withPhoneCount} com WhatsApp pronto).`,
      });

      // Geocode newly imported addresses in the background so map pins land on the real streets
      void geocodeNewPackagesInBackground(result.packages, existingIds, hasSheetCoords);
    } catch (err) {
      setImportStatus({
        type: 'error',
        message: sanitizeUserFacingError(
          err,
          'Não foi possível ler a planilha. Verifique se o arquivo é .xlsx, .xls ou .csv.'
        ),
      });
    } finally {
      if (routeFileRef.current) routeFileRef.current.value = '';
    }
  };

  const handleRouteFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processRouteFile(file);
  };

  const handleDropFile = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await processRouteFile(file);
    }
  };

  // Re-apply whenever the user changes any of the 4 column selectors (Código do Pedido, Telefone, Endereço, Nome)
  const handleUpdateColumnMapping = (
    field: 'orderNumber' | 'phone' | 'buyerName' | 'address',
    colIndex: number
  ) => {
    if (!inspectedFile || !activeSheet || !activeMapping) return;
    const nextMapping: RouteColumnMapping = {
      ...activeMapping,
      [field]: colIndex,
    };
    setCustomMapping(nextMapping);

    const crossContacts =
      inspectedFile.sheets.length > 1
        ? extractContactsAcrossSheets(inspectedFile.sheets)
        : undefined;

    const recomputed = buildWhatsAppContactsFromInspectedSheet(
      activeSheet,
      replaceRouteMode ? [] : routeOrdersPool,
      replaceRouteMode,
      inspectedFile.fileName,
      {
        orderNumber: nextMapping.orderNumber,
        phone: nextMapping.phone,
        buyerName: nextMapping.buyerName,
        address: nextMapping.address,
      },
      crossContacts
    );
    onSyncPackages(recomputed.packages);

    const withPhoneCount = recomputed.packages.filter(
      (p) => cleanPhone(p.phone).length >= 10
    ).length;

    setImportStatus({
      type: 'success',
      message: `Colunas atualizadas! ${recomputed.matchedExistingCount} pedido(s) em rota vinculados por Código/Endereço e ${withPhoneCount} telefone(s) associados na lista telefônica.`,
    });
  };

  // Link a specific row in the generated phone list directly to a route order (pulls Name, Order Code, and Address from route)
  const handleLinkRowToRouteOrder = (targetPkgId: string, routeOrderId: string) => {
    if (!routeOrderId) return;
    const routeOrder = routeOrdersPool.find((p) => p.id === routeOrderId);
    if (!routeOrder) return;

    onSyncPackages((prev) => {
      const targetPkg = prev.find((p) => p.id === targetPkgId);
      if (!targetPkg) return prev;

      const inheritedPhone = cleanPhone(targetPkg.phone) || cleanPhone(routeOrder.phone);
      const validation = validateWhatsAppPhone(inheritedPhone);

      return prev
        .map((p) => {
          if (p.id === routeOrder.id) {
            return {
              ...p,
              orderNumber: routeOrder.orderNumber,
              buyerName: routeOrder.buyerName,
              street: routeOrder.street,
              number: routeOrder.number,
              neighborhood: routeOrder.neighborhood || p.neighborhood,
              city: routeOrder.city || p.city,
              phone: inheritedPhone || p.phone,
              whatsappStatus: validation.isValid ? ('pending' as const) : ('no_whatsapp' as const),
              whatsappErrorReason: validation.isValid ? undefined : validation.reason,
              whatsappFailedAt: validation.isValid ? undefined : p.whatsappFailedAt,
            };
          }
          if (p.id === targetPkg.id && targetPkg.id !== routeOrder.id) {
            return {
              ...p,
              orderNumber: routeOrder.orderNumber,
              buyerName: routeOrder.buyerName,
              street:
                routeOrder.street && routeOrder.street !== 'Endereço da Planilha'
                  ? routeOrder.street
                  : p.street,
              number:
                routeOrder.street && routeOrder.street !== 'Endereço da Planilha'
                  ? routeOrder.number
                  : p.number,
              neighborhood: routeOrder.neighborhood || p.neighborhood,
              city: routeOrder.city || p.city,
              lat: routeOrder.lat || p.lat,
              lng: routeOrder.lng || p.lng,
              phone: inheritedPhone || p.phone,
              whatsappStatus: validation.isValid ? ('pending' as const) : ('no_whatsapp' as const),
              whatsappErrorReason: validation.isValid ? undefined : validation.reason,
              whatsappFailedAt: validation.isValid ? undefined : p.whatsappFailedAt,
            };
          }
          return p;
        })
        .filter((pkg, idx, arr) => {
          if (targetPkg.id !== routeOrder.id && pkg.id === targetPkg.id) {
            const alreadyHasRoutePkg = arr.some(
              (other, oIdx) => oIdx !== idx && other.id === routeOrder.id
            );
            if (alreadyHasRoutePkg) return false;
          }
          return true;
        });
    });

    const numSuffix =
      routeOrder.number && !/^s\/?n$/i.test(routeOrder.number) ? `, ${routeOrder.number}` : '';
    setImportStatus({
      type: 'success',
      message: `Vinculado ao pedido em rota: ${routeOrder.buyerName} (${routeOrder.orderNumber}) — ${routeOrder.street}${numSuffix}.`,
    });
  };

  // Inline edit of order code, customer name, address, or phone in the generated phone list
  const handleUpdatePackageField = (
    pkgId: string,
    field: 'orderNumber' | 'buyerName' | 'address' | 'phone',
    value: string
  ) => {
    onSyncPackages((prev) =>
      prev.map((p) => {
        if (p.id !== pkgId) return p;
        if (field === 'phone') {
          const validation = validateWhatsAppPhone(value);
          return {
            ...p,
            phone: value,
            whatsappStatus: validation.isValid ? 'pending' : 'no_whatsapp',
            whatsappErrorReason: validation.isValid ? undefined : validation.reason,
            whatsappFailedAt: validation.isValid ? undefined : p.whatsappFailedAt,
          };
        }
        if (field === 'address') {
          const commaMatch = value.match(/^(.+?),\s*([0-9]+[A-Za-z]?|s\/?n)\s*$/i);
          if (commaMatch) {
            return {
              ...p,
              street: commaMatch[1].trim(),
              number: commaMatch[2].trim(),
            };
          }
          return { ...p, street: value, number: '' };
        }
        if (field === 'orderNumber') {
          return { ...p, orderNumber: value };
        }
        return { ...p, buyerName: value };
      })
    );
  };

  const handleNormalizeInlinePhone = (pkgId: string, rawPhone: string) => {
    const cleaned = cleanPhone(rawPhone);
    const validation = validateWhatsAppPhone(cleaned || rawPhone);
    onSyncPackages((prev) =>
      prev.map((p) =>
        p.id === pkgId
          ? {
              ...p,
              phone: cleaned || rawPhone.trim(),
              whatsappStatus: validation.isValid ? 'pending' : 'no_whatsapp',
              whatsappErrorReason: validation.isValid ? undefined : validation.reason,
              whatsappFailedAt: validation.isValid ? undefined : p.whatsappFailedAt,
            }
          : p
      )
    );
  };

  const handleOrderNumberBlur = (pkgId: string, rawCode: string) => {
    const trimmed = rawCode.trim();
    if (!trimmed) return;
    const matchedRoute = routeOrdersPool.find(
      (ro) => ro.orderNumber.toLowerCase() === trimmed.toLowerCase() && ro.id !== pkgId
    );
    if (matchedRoute) {
      handleLinkRowToRouteOrder(pkgId, matchedRoute.id);
    }
  };

  const handleImportPastedRoute = async () => {
    if (!pastedRouteText.trim()) return;
    setImportStatus({
      type: 'loading',
      message: 'Lendo lista colada e associando Endereço, Telefone e Código do Pedido...',
    });
    try {
      const parsed = parseRawRouteText(pastedRouteText, undefined, routeOrdersPool);
      if (parsed.packages.length === 0) {
        throw new Error('Nenhum endereço, código de pedido ou telefone encontrado no texto colado.');
      }
      const merged = mergeAndUpdatePackagesWithContacts(
        routeOrdersPool,
        parsed.packages,
        false
      );
      onSyncPackages(merged.packages);
      setPastedRouteText('');
      setShowPasteRoute(false);
      setImportStatus({
        type: 'success',
        message: `${parsed.packages.length} linha(s) associada(s) à lista telefônica e vinculadas aos pedidos em rota!`,
      });
    } catch (err) {
      setImportStatus({
        type: 'error',
        message: sanitizeUserFacingError(err, 'Não foi possível interpretar o texto colado.'),
      });
    }
  };

  const packagesWithValidPhone = useMemo(
    () => existingPackages.filter((p) => cleanPhone(p.phone).length >= 10).length,
    [existingPackages]
  );

  if (activeSection === 'history') {
    return (
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="flex items-center justify-between bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
          <button
            type="button"
            onClick={() => setActiveSection('spreadsheet')}
            className="min-h-[38px] px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Voltar para Importar Planilha</span>
          </button>
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Histórico de Rotas Finalizadas ({routeHistory.length})
          </span>
        </div>

        <RouteHistoryPanel
          history={routeHistory}
          onReloadRoute={(pkgs) => onImportPackages(pkgs, true)}
          onDeleteEntry={onDeleteHistoryEntry}
          onClearHistory={onClearHistory}
        />
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      {/* Direct & Clean Spreadsheet Import + Phone List Generator */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <FileSpreadsheet className="w-5 h-5 text-blue-600" />
              Importar Planilha e Gerar Lista Telefônica (Endereço + Telefone + Código do Pedido)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Anexe sua planilha (<strong>.xlsx, .xls, .csv</strong>). O sistema associa automaticamente o{' '}
              <strong>Endereço</strong>, o <strong>Telefone / WhatsApp</strong>, o{' '}
              <strong>Código do Pedido</strong> e puxa o <strong>Nome do Cliente do pedido em rota</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onGoToWhatsApp}
              className="min-h-[38px] px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>Enviar Mensagens no WhatsApp ({packagesWithValidPhone}/{existingPackages.length})</span>
            </button>

            <button
              type="button"
              onClick={onGoToRoute}
              className="min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <MapIcon className="w-3.5 h-3.5 text-blue-600" />
              <span>Ver no Mapa ({existingPackages.length})</span>
            </button>

            {routeHistory.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveSection('history')}
                className="min-h-[38px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <History className="w-3.5 h-3.5 text-blue-600" />
                <span>Histórico ({routeHistory.length})</span>
              </button>
            )}
          </div>
        </div>

        <input
          ref={routeFileRef}
          type="file"
          accept=".xlsx,.xls,.csv,.tsv,.txt,.ods"
          onChange={handleRouteFileUpload}
          className="hidden"
        />

        {/* Dropzone or Paste Area */}
        {!showPasteRoute ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDropFile}
            onClick={() => routeFileRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') routeFileRef.current?.click();
            }}
            className={`mt-4 w-full py-6 px-4 rounded-xl border-2 border-dashed flex flex-col items-center justify-center gap-2 transition-colors cursor-pointer ${
              isDragging
                ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40'
                : 'border-blue-300 dark:border-blue-800 hover:border-blue-500 dark:hover:border-blue-500 bg-blue-50/30 dark:bg-slate-950/60'
            }`}
          >
            {importStatus.type === 'loading' ? (
              <Loader2 className="w-7 h-7 text-blue-600 animate-spin" />
            ) : (
              <Upload className="w-7 h-7 text-blue-600" />
            )}
            <span className="text-sm font-bold text-slate-900 dark:text-white text-center">
              Clique aqui ou arraste a Planilha (.XLSX, .XLS, .CSV) para gerar a Lista Telefônica
            </span>
            <span className="text-xs text-slate-600 dark:text-slate-400 text-center">
              Associa automaticamente <strong>Endereço + Telefone + Código do Pedido + Nome do Pedido em Rota</strong>
            </span>
          </div>
        ) : (
          <div className="mt-4 space-y-2.5">
            <textarea
              rows={4}
              value={pastedRouteText}
              onChange={(e) => setPastedRouteText(e.target.value)}
              placeholder={
                'Cole linhas copiadas da planilha (Código do Pedido + Endereço + Telefone):\nBR268940120384A ; Rua dos Pinheiros, 498 ; 11987654321'
              }
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 text-xs font-mono text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleImportPastedRoute}
                disabled={!pastedRouteText.trim() || importStatus.type === 'loading'}
                className="min-h-[40px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-40"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Gerar Lista Telefônica do Texto Colado</span>
              </button>
              <button
                type="button"
                onClick={() => setShowPasteRoute(false)}
                className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Voltar para Arquivo
              </button>
            </div>
          </div>
        )}

        {/* Status Banner */}
        {importStatus.message && (
          <div
            className={`mt-3 p-3 rounded-lg text-xs flex flex-wrap items-center justify-between gap-2 ${
              importStatus.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800'
                : importStatus.type === 'error'
                ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                : 'bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800'
            }`}
          >
            <div className="flex items-center gap-2">
              {importStatus.type === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />}
              {importStatus.type === 'error' && <AlertCircle className="w-4 h-4 shrink-0" />}
              {importStatus.type === 'loading' && <Loader2 className="w-4 h-4 shrink-0 animate-spin" />}
              <span className="font-medium">{importStatus.message}</span>
            </div>
            {importStatus.type === 'success' && (
              <button
                type="button"
                onClick={onGoToWhatsApp}
                className="min-h-[32px] px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>Abrir no WhatsApp Agora</span>
              </button>
            )}
          </div>
        )}

        {/* 4-COLUMN SELECTOR BAR WHEN A SPREADSHEET IS ATTACHED */}
        {inspectedFile && activeSheet && activeMapping && (
          <div className="mt-4 rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/40 dark:bg-slate-950/80 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Link2 className="w-4 h-4 text-blue-600" />
                <span className="text-xs font-bold text-slate-900 dark:text-white">
                  Colunas Associadas da Planilha ({inspectedFile.fileName})
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={replaceRouteMode}
                    onChange={(e) => {
                      const nextReplace = e.target.checked;
                      setReplaceRouteMode(nextReplace);
                      const crossContacts =
                        inspectedFile.sheets.length > 1
                          ? extractContactsAcrossSheets(inspectedFile.sheets)
                          : undefined;
                      const recomputed = buildWhatsAppContactsFromInspectedSheet(
                        activeSheet,
                        nextReplace ? [] : routeOrdersPool,
                        nextReplace,
                        inspectedFile.fileName,
                        {
                          orderNumber: activeMapping.orderNumber,
                          phone: activeMapping.phone,
                          buyerName: activeMapping.buyerName,
                          address: activeMapping.address,
                        },
                        crossContacts
                      );
                      onSyncPackages(recomputed.packages);
                    }}
                    className="w-3.5 h-3.5 accent-blue-600 rounded"
                  />
                  <span>Substituir rota atual (ao invés de associar)</span>
                </label>

                {inspectedFile.sheets.length > 1 && (
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="font-semibold text-slate-600 dark:text-slate-400">Aba:</span>
                    <select
                      value={selectedSheetIdx}
                      onChange={(e) => {
                        const nextIdx = Number(e.target.value);
                        setSelectedSheetIdx(nextIdx);
                        const nextSheet = inspectedFile.sheets[nextIdx];
                        if (nextSheet) {
                          setCustomMapping({ ...nextSheet.autoMapping });
                          const crossContacts = extractContactsAcrossSheets(inspectedFile.sheets);
                          const recomputed = buildWhatsAppContactsFromInspectedSheet(
                            nextSheet,
                            replaceRouteMode ? [] : routeOrdersPool,
                            replaceRouteMode,
                            inspectedFile.fileName,
                            undefined,
                            crossContacts
                          );
                          onSyncPackages(recomputed.packages);
                        }
                      }}
                      className="min-h-[30px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
                    >
                      {inspectedFile.sheets.map((sh, idx) => (
                        <option key={sh.name + idx} value={idx}>
                          {sh.name} ({sh.dataRows.length} linhas)
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  1. Coluna: Código do Pedido / Cliente
                </label>
                <select
                  value={activeMapping.orderNumber}
                  onChange={(e) =>
                    handleUpdateColumnMapping('orderNumber', Number(e.target.value))
                  }
                  className="w-full min-h-[34px] px-2.5 rounded-lg border border-blue-300 dark:border-blue-800 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-white"
                >
                  <option value={-1}>— Auto / Pela Ordem da Rota —</option>
                  {activeSheet.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h || `Coluna ${i + 1}`} (Col {i + 1})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  2. Coluna: Telefone / WhatsApp
                </label>
                <select
                  value={activeMapping.phone}
                  onChange={(e) => handleUpdateColumnMapping('phone', Number(e.target.value))}
                  className="w-full min-h-[34px] px-2.5 rounded-lg border border-blue-300 dark:border-blue-800 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-white"
                >
                  <option value={-1}>— Detectar Telefone Automaticamente —</option>
                  {activeSheet.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h || `Coluna ${i + 1}`} (Col {i + 1})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  3. Coluna: Endereço (Rua e Número)
                </label>
                <select
                  value={activeMapping.address}
                  onChange={(e) => handleUpdateColumnMapping('address', Number(e.target.value))}
                  className="w-full min-h-[34px] px-2.5 rounded-lg border border-blue-300 dark:border-blue-800 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-white"
                >
                  <option value={-1}>— Usar Endereço do Pedido em Rota —</option>
                  {activeSheet.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h || `Coluna ${i + 1}`} (Col {i + 1})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  4. Coluna: Nome do Cliente
                </label>
                <select
                  value={activeMapping.buyerName}
                  onChange={(e) =>
                    handleUpdateColumnMapping('buyerName', Number(e.target.value))
                  }
                  className="w-full min-h-[34px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                >
                  <option value={-1}>— Puxar Nome do Pedido em Rota —</option>
                  {activeSheet.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h || `Coluna ${i + 1}`} (Col {i + 1})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}

        {/* GENERATED PHONE LIST TABLE (ENDEREÇO + TELEFONE + CÓDIGO DO PEDIDO + NOME EM ROTA) */}
        <div className="mt-5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Phone className="w-4 h-4 text-emerald-600" />
                Lista Telefônica Associada ({existingPackages.length} pedidos · {packagesWithValidPhone} com telefone)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Confira ou edite abaixo a associação entre <strong>Código do Pedido</strong>,{' '}
                <strong>Nome do Pedido em Rota</strong>, <strong>Endereço</strong> e{' '}
                <strong>Telefone / WhatsApp</strong>. Tudo já fica salvo automaticamente.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => downloadBuyersAndAddressesXlsx(existingPackages)}
                disabled={existingPackages.length === 0}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5 text-blue-600" />
                <span>Baixar Lista Telefônica (.xlsx)</span>
              </button>

              <button
                type="button"
                onClick={() => setShowPasteRoute((v) => !v)}
                className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                <span>{showPasteRoute ? 'Fechar Colar Texto' : 'Colar Lista Copiada'}</span>
              </button>
            </div>
          </div>

          <div className="max-h-[420px] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="px-2.5 py-2.5 font-bold w-10">#</th>
                  <th className="px-2.5 py-2.5 font-bold">
                    <span className="inline-flex items-center gap-1">
                      <Hash className="w-3 h-3 text-blue-600" />
                      Código do Pedido / Vincular Rota
                    </span>
                  </th>
                  <th className="px-2.5 py-2.5 font-bold">
                    <span className="inline-flex items-center gap-1">
                      <UserCheck className="w-3 h-3 text-emerald-600" />
                      Nome do Cliente (Pedido em Rota)
                    </span>
                  </th>
                  <th className="px-2.5 py-2.5 font-bold">
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="w-3 h-3 text-amber-600" />
                      Endereço Associado
                    </span>
                  </th>
                  <th className="px-2.5 py-2.5 font-bold">
                    <span className="inline-flex items-center gap-1">
                      <Phone className="w-3 h-3 text-emerald-600" />
                      Telefone / WhatsApp
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {existingPackages.map((pkg, idx) => {
                  const hasPhone = cleanPhone(pkg.phone).length >= 10;
                  const matchedRouteOrder = routeOrdersPool.find(
                    (ro) =>
                      ro.id === pkg.id ||
                      ro.orderNumber.toLowerCase() === pkg.orderNumber.toLowerCase()
                  );
                  return (
                    <tr
                      key={pkg.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-2.5 py-2 font-mono text-[11px] font-bold text-slate-400">
                        {idx + 1}
                      </td>

                      {/* Order Code + 1-click Route Order Linker */}
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          value={pkg.orderNumber}
                          onChange={(e) =>
                            handleUpdatePackageField(pkg.id, 'orderNumber', e.target.value)
                          }
                          onBlur={(e) => handleOrderNumberBlur(pkg.id, e.target.value)}
                          placeholder="Código do pedido"
                          className="w-full max-w-[170px] min-h-[28px] px-2 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-[11px] font-bold text-slate-900 dark:text-white"
                        />
                        {routeOrdersPool.length > 0 && (
                          <select
                            value={matchedRouteOrder?.id || ''}
                            onChange={(e) => handleLinkRowToRouteOrder(pkg.id, e.target.value)}
                            className="mt-1 w-full max-w-[220px] min-h-[26px] px-1.5 rounded border border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-slate-800 text-[10px] font-semibold text-blue-800 dark:text-blue-300"
                          >
                            <option value="">— Vincular pedido em rota —</option>
                            {routeOrdersPool.map((ro, rIdx) => (
                              <option key={ro.id} value={ro.id}>
                                #{rIdx + 1} · {ro.buyerName} ({ro.orderNumber}) — {ro.street}
                                {ro.number && !/^s\/?n$/i.test(ro.number) ? `, ${ro.number}` : ''}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>

                      {/* Customer Name from Route */}
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          value={pkg.buyerName}
                          onChange={(e) =>
                            handleUpdatePackageField(pkg.id, 'buyerName', e.target.value)
                          }
                          placeholder="Nome do cliente"
                          className="w-full max-w-[180px] min-h-[28px] px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-white"
                        />
                        {matchedRouteOrder && (
                          <span className="block text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                            ✓ Vinculado à rota ({matchedRouteOrder.orderNumber})
                          </span>
                        )}
                      </td>

                      {/* Associated Address */}
                      <td className="px-2.5 py-2">
                        <input
                          type="text"
                          value={
                            pkg.number && !/^s\/?n$/i.test(pkg.number)
                              ? `${pkg.street}, ${pkg.number}`
                              : pkg.street
                          }
                          onChange={(e) =>
                            handleUpdatePackageField(pkg.id, 'address', e.target.value)
                          }
                          placeholder="Rua e número"
                          className="w-full max-w-[230px] min-h-[28px] px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200"
                        />
                        {pkg.neighborhood && (
                          <span className="block text-[10px] text-slate-400 truncate max-w-[220px] mt-0.5">
                            {pkg.neighborhood}
                            {pkg.city ? ` · ${pkg.city}` : ''}
                          </span>
                        )}
                      </td>

                      {/* Associated Phone / WhatsApp */}
                      <td className="px-2.5 py-2">
                        <input
                          type="tel"
                          value={pkg.phone}
                          onChange={(e) =>
                            handleUpdatePackageField(pkg.id, 'phone', e.target.value)
                          }
                          onBlur={(e) => handleNormalizeInlinePhone(pkg.id, e.target.value)}
                          placeholder="DDD + Número"
                          className={`w-full max-w-[155px] min-h-[28px] px-2 rounded border font-mono text-[11px] font-bold ${
                            hasPhone
                              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                              : 'border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
                          }`}
                        />
                        <span className="block text-[10px] font-mono text-slate-500 mt-0.5">
                          {hasPhone ? formatPhoneDisplay(pkg.phone) : 'Sem telefone'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={downloadShopeeTemplateXlsx}
              className="min-h-[38px] px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Baixar Planilha Modelo (.xlsx)</span>
            </button>

            <button
              type="button"
              onClick={onRestoreDemoRoute}
              className="min-h-[38px] px-3 py-2 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Restaurar Rota Exemplo (12)</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onGoToWhatsApp}
            className="min-h-[42px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer shadow-xs"
          >
            <MessageCircle className="w-4 h-4" />
            <span>Ir para Enviar Mensagens no WhatsApp ({packagesWithValidPhone})</span>
          </button>
        </div>
      </section>
    </div>
  );
};
