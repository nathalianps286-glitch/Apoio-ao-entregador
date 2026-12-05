import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageCircle,
  Copy,
  Check,
  RotateCcw,
  Edit3,
  CheckCircle2,
  Play,
  UserCheck,
  Hash,
  MapPin,
  FileSpreadsheet,
  Upload,
  CheckSquare,
  Square,
  Send,
  ChevronRight,
  Pause,
  X,
  AlertCircle,
  Layers,
  PhoneOff,
  MessageSquare,
  PhoneCall,
  Download,
  Link2,
  Smartphone,
  Plus,
} from 'lucide-react';
import {
  DEFAULT_WHATSAPP_TEMPLATE,
  DeliveryPackage,
  GroupedStop,
} from '../types/logistics';
import {
  buildSmsFallbackUrl,
  buildWhatsAppUrl,
  extractBuyerAutoIdentity,
  getSavedWhatsAppLaunchMode,
  getWhatsAppLinkTarget,
  launchWhatsAppBatchSimultaneous,
  launchWhatsAppNow,
  normalizeWhatsAppDigits,
  renderWhatsAppMessage,
  setSavedWhatsAppLaunchMode,
  validateWhatsAppPhone,
  WhatsAppLaunchMode,
  WhatsAppPhoneValidation,
} from '../utils/whatsapp';
import {
  buildWhatsAppContactsFromInspectedSheet,
  cleanPhone,
  downloadBuyersAndAddressesXlsx,
  extractPhonesAndSyncWithRoute,
  findMatchingRoutePackage,
  formatPhoneDisplay,
  isValidCustomerName,
  parseBrazilianAddressString,
  parseContactsSpreadsheetForWhatsApp,
  RouteColumnMapping,
  SheetTableData,
} from '../utils/spreadsheetParser';
import { normalizeText } from '../utils/groupingAndRouting';

interface WhatsAppCampaignPanelProps {
  stops: GroupedStop[];
  packages: DeliveryPackage[];
  template: string;
  driverName: string;
  onChangeTemplate: (tpl: string) => void;
  onChangeDriverName: (name: string) => void;
  onMarkWhatsAppSent: (pkgId: string) => void;
  onUpdatePackagePhone: (pkgId: string, phone: string) => void;
  onUpdatePackages: React.Dispatch<React.SetStateAction<DeliveryPackage[]>>;
  onStartRouteNow: () => void;
}

const TEMPLATE_TOKENS = [
  { token: '{comprador}', label: 'Nome do Cliente' },
  { token: '{telefone}', label: 'Telefone / WhatsApp' },
  { token: '{pedido}', label: 'Nº Pedido(s)' },
  { token: '{rua}', label: 'Nome da Rua' },
  { token: '{numero}', label: 'Número' },
  { token: '{endereco}', label: 'Endereço Completo' },
  { token: '{pacotes}', label: 'Qtd. Pacotes' },
  { token: '{previsao}', label: 'Previsão (ETA)' },
  { token: '{plataforma}', label: 'Plataforma' },
  { token: '{motorista}', label: 'Motorista' },
];

interface AutoBuyerDispatchItem {
  key: string;
  primaryPkg: DeliveryPackage;
  buyerPackages: DeliveryPackage[];
  identity: ReturnType<typeof extractBuyerAutoIdentity>;
  stopNumber: number;
  etaTime: string;
  allSent: boolean;
  lastSentAt?: string;
  phoneValidation: WhatsAppPhoneValidation;
  isNoWhatsApp: boolean;
  noWhatsAppReason: string;
  failedAt?: string;
}

export const WhatsAppCampaignPanel: React.FC<WhatsAppCampaignPanelProps> = ({
  stops,
  packages,
  template,
  driverName,
  onChangeTemplate,
  onChangeDriverName,
  onUpdatePackages,
  onStartRouteNow,
}) => {
  const contactsSheetInputRef = useRef<HTMLInputElement>(null);

  const [filter, setFilter] = useState<'all' | 'unsent' | 'sent' | 'no_whatsapp'>('all');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copiedBatch, setCopiedBatch] = useState(false);
  const [copiedFailedReport, setCopiedFailedReport] = useState(false);
  const [editingPhoneKey, setEditingPhoneKey] = useState<string | null>(null);
  const [phoneDraft, setPhoneDraft] = useState('');
  const [nameDraft, setNameDraft] = useState('');
  const [addressDraft, setAddressDraft] = useState('');
  const [orderDraft, setOrderDraft] = useState('');
  const [previewKey, setPreviewKey] = useState<string>('');
  const [customMessages, setCustomMessages] = useState<Record<string, string>>({});
  const [editingMsgKey, setEditingMsgKey] = useState<string | null>(null);

  // Contacts spreadsheet & phone extractor state
  const [replaceContactsMode, setReplaceContactsMode] = useState(false);
  const [showPhoneExtractor, setShowPhoneExtractor] = useState(false);
  const [showPhoneSheetAssociation, setShowPhoneSheetAssociation] = useState(false);
  const [visibleCardsCount, setVisibleCardsCount] = useState<number>(25);
  const [assocVisibleCount, setAssocVisibleCount] = useState<number>(25);
  const [lastLoadedSheet, setLastLoadedSheet] = useState<{
    sheet: SheetTableData;
    fileName: string;
  } | null>(null);
  const [customColOrder, setCustomColOrder] = useState<number>(-1);
  const [customColPhone, setCustomColPhone] = useState<number>(-1);
  const [customColAddress, setCustomColAddress] = useState<number>(-1);
  const [customColName, setCustomColName] = useState<number>(-1);
  const [baselineRouteOrders, setBaselineRouteOrders] = useState<DeliveryPackage[]>(() =>
    packages.filter(
      (p) =>
        p.street &&
        p.street !== 'Endereço da Planilha' &&
        p.street !== 'Endereço capturado via APK'
    )
  );
  const [phoneExtractorText, setPhoneExtractorText] = useState('');
  const [sheetImportStatus, setSheetImportStatus] = useState<{
    type: 'idle' | 'success' | 'error';
    message: string;
  }>({ type: 'idle', message: '' });

  // Client selection & Bulk dispatch state
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [batchQueueKeys, setBatchQueueKeys] = useState<string[]>([]);
  const [batchCursor, setBatchCursor] = useState<number>(0);
  const [autoAdvanceBatch, setAutoAdvanceBatch] = useState<boolean>(false);
  const [batchSkippedNoWhatsAppCount, setBatchSkippedNoWhatsAppCount] = useState<number>(0);
  const [waLaunchMode, setWaLaunchMode] = useState<WhatsAppLaunchMode>(() =>
    getSavedWhatsAppLaunchMode()
  );
  const [simultaneousBatchSize, setSimultaneousBatchSize] = useState<number>(5);
  const [simultaneousNotice, setSimultaneousNotice] = useState<string>('');
  const [manualPhoneInput, setManualPhoneInput] = useState<string>('');
  const [manualNameInput, setManualNameInput] = useState<string>('');
  const [manualAddFeedback, setManualAddFeedback] = useState<{
    type: 'idle' | 'success' | 'error';
    message: string;
  }>({ type: 'idle', message: '' });
  const [redirectAllToCustomTarget, setRedirectAllToCustomTarget] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem('rotavoz_redirect_all_wa_v1') === 'true';
    } catch {
      return false;
    }
  });
  const [customTargetPhone, setCustomTargetPhone] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    try {
      return window.localStorage.getItem('rotavoz_custom_target_wa_v1') || '';
    } catch {
      return '';
    }
  });
  const lastTriggeredTimeRef = useRef<number>(0);
  const leftAppForWhatsAppRef = useRef<boolean>(false);

  const customTargetValidation = useMemo(
    () => validateWhatsAppPhone(customTargetPhone),
    [customTargetPhone]
  );

  const isRedirectTargetActive = redirectAllToCustomTarget && customTargetValidation.isValid;

  const getEffectiveTargetPhone = (originalPhone: string): string => {
    if (isRedirectTargetActive) {
      return customTargetValidation.normalizedPhone;
    }
    return originalPhone;
  };

  const handleChangeCustomTargetPhone = (val: string) => {
    setCustomTargetPhone(val);
    try {
      window.localStorage.setItem('rotavoz_custom_target_wa_v1', val);
    } catch {
      // ignore
    }
  };

  const handleToggleRedirectAll = (next: boolean) => {
    setRedirectAllToCustomTarget(next);
    try {
      window.localStorage.setItem('rotavoz_redirect_all_wa_v1', next ? 'true' : 'false');
    } catch {
      // ignore
    }
  };

  const handleChangeWaLaunchMode = (mode: WhatsAppLaunchMode) => {
    setWaLaunchMode(mode);
    setSavedWhatsAppLaunchMode(mode);
  };

  // Keep baselineRouteOrders enriched with any real route packages without redundant re-allocations
  useEffect(() => {
    const validRoutePkgs = packages.filter(
      (p) =>
        (p.street &&
          p.street !== 'Endereço da Planilha' &&
          p.street !== 'Endereço capturado via APK') ||
        isValidCustomerName(p.buyerName)
    );
    if (validRoutePkgs.length === 0) return;
    setBaselineRouteOrders((prev) => {
      const byOrd = new Map<string, DeliveryPackage>();
      for (const old of prev) {
        byOrd.set(old.orderNumber.toLowerCase().trim(), old);
      }
      let changed = false;
      for (const fresh of validRoutePkgs) {
        const key = fresh.orderNumber.toLowerCase().trim();
        const existing = byOrd.get(key);
        if (
          !existing ||
          existing.buyerName !== fresh.buyerName ||
          existing.street !== fresh.street ||
          existing.number !== fresh.number ||
          existing.phone !== fresh.phone
        ) {
          byOrd.set(key, fresh);
          changed = true;
        }
      }
      return changed ? Array.from(byOrd.values()) : prev;
    });
  }, [packages]);

  // Combined reference pool of Orders in Route (so even if user imported a phone-only spreadsheet, all route orders with their name, code, and address remain available to link)
  const routeOrdersPool = useMemo<DeliveryPackage[]>(() => {
    const byOrd = new Map<string, DeliveryPackage>();
    for (const bp of baselineRouteOrders) {
      byOrd.set(bp.orderNumber.toLowerCase().trim(), bp);
    }
    for (const cp of packages) {
      const key = cp.orderNumber.toLowerCase().trim();
      const existing = byOrd.get(key);
      if (
        !existing ||
        (isValidCustomerName(cp.buyerName) &&
          cp.street &&
          cp.street !== 'Endereço da Planilha')
      ) {
        byOrd.set(key, cp);
      }
    }
    return Array.from(byOrd.values());
  }, [baselineRouteOrders, packages]);

  // Consolidate pending packages by Buyer across the entire route/spreadsheet
  // so if a customer has 2 or more orders, all their orders are combined into ONE automatic WhatsApp message
  const dispatchItems = useMemo<AutoBuyerDispatchItem[]>(() => {
    const byBuyerKey: Record<
      string,
      {
        packages: DeliveryPackage[];
        stopNumber: number;
        etaTime: string;
      }
    > = {};
    const orderedKeys: string[] = [];

    const seenPkgIds = new Set<string>();

    const registerPkg = (pkg: DeliveryPackage, stopNumber: number, etaTime: string, stopId: string) => {
      if (seenPkgIds.has(pkg.id)) return;
      seenPkgIds.add(pkg.id);

      const hasValidBuyer = isValidCustomerName(pkg.buyerName);
      const normName = hasValidBuyer ? normalizeText(pkg.buyerName) : '';
      const normPhone = normalizeWhatsAppDigits(pkg.phone) || cleanPhone(pkg.phone);
      const normOrder = (pkg.orderNumber || '').trim().toLowerCase();
      const normStreet = normalizeText(pkg.street);

      // Group orders into one message ONLY when they share the exact same phone number,
      // or when neither has a phone number and they share the exact same buyer name at the same stop.
      const groupKey =
        normPhone && normPhone.length >= 10
          ? `phone:${normPhone}`
          : normName && normName.length >= 3
          ? `stop_buyer:${stopId}|${normName}`
          : normOrder
          ? `order:${normOrder}`
          : `stop:${stopId}|${normStreet}|${pkg.id}`;

      if (!byBuyerKey[groupKey]) {
        byBuyerKey[groupKey] = {
          packages: [],
          stopNumber,
          etaTime,
        };
        orderedKeys.push(groupKey);
      }
      byBuyerKey[groupKey].packages.push(pkg);
    };

    for (const stop of stops) {
      for (const pkg of stop.packages) {
        registerPkg(pkg, stop.stopNumber, stop.etaTime, stop.id);
      }
    }

    // Also include any packages in state that were not in stops
    packages.forEach((pkg, idx) => {
      if (!seenPkgIds.has(pkg.id)) {
        registerPkg(pkg, stops.length + idx + 1, '--:--', `extra-${pkg.id}`);
      }
    });

    return orderedKeys.map((k) => {
      const entry = byBuyerKey[k];
      const group = entry.packages;
      const primaryPkg =
        group.find((p) => p.phone && p.street && p.street !== 'Endereço da Planilha') ||
        group.find((p) => p.phone) ||
        group[0];

      const phoneValidation = validateWhatsAppPhone(primaryPkg.phone);
      const explicitlyMarkedNoWa = group.some((p) => p.whatsappStatus === 'no_whatsapp');
      const explicitReason =
        group.find((p) => p.whatsappErrorReason)?.whatsappErrorReason || '';
      const failedAt = group.find((p) => p.whatsappFailedAt)?.whatsappFailedAt;

      const isNoWhatsApp = explicitlyMarkedNoWa || !phoneValidation.isValid;
      const noWhatsAppReason =
        explicitReason ||
        (!phoneValidation.isValid
          ? phoneValidation.reason
          : 'Mensagem não enviada: número não possui conta no WhatsApp');

      const sentEntries = group
        .filter((p) => p.whatsappStatus !== 'no_whatsapp')
        .map((p) => p.whatsappSentAt)
        .filter(Boolean) as string[];

      const allSent = !isNoWhatsApp && sentEntries.length === group.length;
      const identity = extractBuyerAutoIdentity(primaryPkg, group);

      return {
        key: k,
        primaryPkg,
        buyerPackages: group,
        identity,
        stopNumber: entry.stopNumber,
        etaTime: entry.etaTime,
        allSent,
        lastSentAt: sentEntries[sentEntries.length - 1],
        phoneValidation,
        isNoWhatsApp,
        noWhatsAppReason,
        failedAt,
      };
    });
  }, [stops, packages]);

  const noWhatsAppItems = useMemo(
    () => dispatchItems.filter((i) => i.isNoWhatsApp),
    [dispatchItems]
  );

  const filteredItems = useMemo(() => {
    return dispatchItems.filter((item) => {
      if (filter === 'unsent') return !item.allSent && !item.isNoWhatsApp;
      if (filter === 'sent') return item.allSent;
      if (filter === 'no_whatsapp') return item.isNoWhatsApp;
      return true;
    });
  }, [dispatchItems, filter]);

  // Keep selectedKeys clean when dispatchItems change
  useEffect(() => {
    const valid = new Set(dispatchItems.map((i) => i.key));
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      prev.forEach((k) => {
        if (valid.has(k)) {
          next.add(k);
        } else {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [dispatchItems]);

  useEffect(() => {
    setVisibleCardsCount(25);
  }, [filter]);

  const dispatchItemByKey = useMemo(() => {
    const map = new Map<string, AutoBuyerDispatchItem>();
    for (const it of dispatchItems) map.set(it.key, it);
    return map;
  }, [dispatchItems]);

  const getMessageForItem = (item: AutoBuyerDispatchItem): string => {
    if (customMessages[item.key]) return customMessages[item.key];
    return renderWhatsAppMessage(template, {
      pkg: item.primaryPkg,
      etaTime: item.etaTime,
      packageCountForBuyer: item.buyerPackages.length,
      driverName,
      buyerPackages: item.buyerPackages,
    });
  };

  const previewItem =
    dispatchItems.find((i) => i.key === previewKey) || dispatchItems[0] || null;

  const previewIdentity = previewItem
    ? extractBuyerAutoIdentity(previewItem.primaryPkg, previewItem.buyerPackages)
    : null;

  const previewText = previewItem
    ? getMessageForItem(previewItem)
    : 'Anexe uma planilha de contatos ou adicione pacotes na rota para gerar as mensagens automaticamente.';

  const sentCount = dispatchItems.filter((i) => i.allSent).length;
  const noWhatsAppCount = noWhatsAppItems.length;
  const unsentValidCount = dispatchItems.filter((i) => !i.allSent && !i.isNoWhatsApp).length;

  const multiOrderBuyersCount = dispatchItems.filter((i) => {
    const uniqueOrders = new Set(i.buyerPackages.map((p) => p.orderNumber.trim()).filter(Boolean));
    return uniqueOrders.size > 1 || i.buyerPackages.length > 1;
  }).length;

  const insertToken = (token: string) => {
    onChangeTemplate(`${template}${template.endsWith(' ') ? '' : ' '}${token}`);
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // clipboard blocked
    }
  };

  const markGroupSent = (group: DeliveryPackage[]) => {
    const timeStr = new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
    const ids = new Set(group.map((p) => p.id));
    onUpdatePackages((prev) =>
      prev.map((p) =>
        ids.has(p.id)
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
  };

  const markGroupNoWhatsApp = (group: DeliveryPackage[], customReason?: string) => {
    const timeStr = new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
    const ids = new Set(group.map((p) => p.id));
    const validation = validateWhatsAppPhone(group[0]?.phone || '');
    const reason =
      customReason ||
      (!validation.isValid
        ? validation.reason
        : 'Mensagem não enviada: número não possui conta ativa no WhatsApp');

    onUpdatePackages((prev) =>
      prev.map((p) =>
        ids.has(p.id)
          ? {
              ...p,
              whatsappSentAt: undefined,
              whatsappStatus: 'no_whatsapp',
              whatsappErrorReason: reason,
              whatsappFailedAt: timeStr,
            }
          : p
      )
    );
  };

  const clearGroupNoWhatsApp = (group: DeliveryPackage[]) => {
    const ids = new Set(group.map((p) => p.id));
    onUpdatePackages((prev) =>
      prev.map((p) =>
        ids.has(p.id)
          ? {
              ...p,
              whatsappStatus: 'pending',
              whatsappErrorReason: undefined,
              whatsappFailedAt: undefined,
            }
          : p
      )
    );
  };

  const handleOrderDraftChange = (val: string, fromSelect = false) => {
    setOrderDraft(val);
    const trimmed = val.trim();
    if (!trimmed) return;

    const matched = fromSelect
      ? routeOrdersPool.find(
          (rp) => rp.orderNumber.toLowerCase() === trimmed.toLowerCase()
        ) ||
        findMatchingRoutePackage(
          routeOrdersPool,
          { orderNumber: trimmed },
          false
        )
      : trimmed.length >= 4
      ? routeOrdersPool.find(
          (rp) => rp.orderNumber.toLowerCase() === trimmed.toLowerCase()
        )
      : undefined;

    if (matched) {
      if (isValidCustomerName(matched.buyerName)) {
        setNameDraft(matched.buyerName);
      }
      if (matched.street && matched.street !== 'Endereço da Planilha') {
        const numSuffix =
          matched.number && !/^s\/?n$/i.test(matched.number) ? `, ${matched.number}` : '';
        setAddressDraft(`${matched.street}${numSuffix}`);
      }
      if (!phoneDraft.trim() && matched.phone) {
        setPhoneDraft(matched.phone);
      }
    }
  };

  // Direct association of a Customer Code / Order in Route / Address to any row in the Phone Spreadsheet or WhatsApp Message list
  const associateCustomerCodeWithPhoneRow = (
    targetPkgIds: string[],
    rawCodeOrOrderNumber: string
  ) => {
    const trimmed = rawCodeOrOrderNumber.trim();
    if (!trimmed) return;
    const ids = new Set(targetPkgIds);
    const matchedRoutePkg =
      routeOrdersPool.find(
        (rp) => rp.orderNumber.toLowerCase() === trimmed.toLowerCase()
      ) ||
      findMatchingRoutePackage(
        routeOrdersPool,
        { orderNumber: trimmed },
        false
      );

    setCustomMessages({});

    if (matchedRoutePkg && !ids.has(matchedRoutePkg.id)) {
      onUpdatePackages((prev) => {
        const sourceRow = prev.find((p) => ids.has(p.id));
        const phoneToLink = sourceRow?.phone || matchedRoutePkg.phone || '';
        const cleaned = cleanPhone(phoneToLink);
        const validation = validateWhatsAppPhone(cleaned);

        const isStandalonePhoneRow =
          sourceRow &&
          (sourceRow.street === 'Endereço da Planilha' ||
            sourceRow.street === 'Endereço capturado via APK' ||
            /^ped-\d+$/i.test(sourceRow.orderNumber));

        const targetExistsInPackages = prev.some((p) => p.id === matchedRoutePkg.id);

        if (targetExistsInPackages) {
          return prev
            .filter((p) => !(isStandalonePhoneRow && ids.has(p.id) && p.id !== matchedRoutePkg.id))
            .map((p) => {
              if (p.id === matchedRoutePkg.id || (!isStandalonePhoneRow && ids.has(p.id))) {
                return {
                  ...p,
                  orderNumber: matchedRoutePkg.orderNumber,
                  buyerName: isValidCustomerName(matchedRoutePkg.buyerName)
                    ? matchedRoutePkg.buyerName
                    : sourceRow?.buyerName || p.buyerName,
                  phone: cleaned || p.phone,
                  street:
                    matchedRoutePkg.street && matchedRoutePkg.street !== 'Endereço da Planilha'
                      ? matchedRoutePkg.street
                      : p.street,
                  number:
                    matchedRoutePkg.number && !/^s\/?n$/i.test(matchedRoutePkg.number)
                      ? matchedRoutePkg.number
                      : p.number,
                  complement: matchedRoutePkg.complement || p.complement,
                  neighborhood: matchedRoutePkg.neighborhood || p.neighborhood,
                  city: matchedRoutePkg.city || p.city,
                  cep: matchedRoutePkg.cep || p.cep,
                  lat: matchedRoutePkg.lat || p.lat,
                  lng: matchedRoutePkg.lng || p.lng,
                  whatsappStatus: validation.isValid ? ('pending' as const) : ('no_whatsapp' as const),
                  whatsappErrorReason: validation.isValid ? undefined : validation.reason,
                  whatsappFailedAt: validation.isValid ? undefined : p.whatsappFailedAt,
                };
              }
              return p;
            });
        }

        return prev.map((p) => {
          if (!ids.has(p.id)) return p;
          return {
            ...p,
            orderNumber: matchedRoutePkg.orderNumber,
            buyerName: isValidCustomerName(matchedRoutePkg.buyerName)
              ? matchedRoutePkg.buyerName
              : p.buyerName,
            phone: cleaned || p.phone,
            street:
              matchedRoutePkg.street && matchedRoutePkg.street !== 'Endereço da Planilha'
                ? matchedRoutePkg.street
                : p.street,
            number:
              matchedRoutePkg.number && !/^s\/?n$/i.test(matchedRoutePkg.number)
                ? matchedRoutePkg.number
                : p.number,
            complement: matchedRoutePkg.complement || p.complement,
            neighborhood: matchedRoutePkg.neighborhood || p.neighborhood,
            city: matchedRoutePkg.city || p.city,
            cep: matchedRoutePkg.cep || p.cep,
            lat: matchedRoutePkg.lat || p.lat,
            lng: matchedRoutePkg.lng || p.lng,
            whatsappStatus: validation.isValid ? ('pending' as const) : ('no_whatsapp' as const),
            whatsappErrorReason: validation.isValid ? undefined : validation.reason,
            whatsappFailedAt: validation.isValid ? undefined : p.whatsappFailedAt,
          };
        });
      });

      const numSuffix =
        matchedRoutePkg.number && !/^s\/?n$/i.test(matchedRoutePkg.number)
          ? `, nº ${matchedRoutePkg.number}`
          : '';
      setSheetImportStatus({
        type: 'success',
        message: `Pedido em rota ${matchedRoutePkg.orderNumber} vinculado — Cliente "${matchedRoutePkg.buyerName}" e Endereço "${matchedRoutePkg.street}${numSuffix}" associados ao telefone!`,
      });
      return;
    }

    // Otherwise update the orderNumber on the target package(s) and pull the route customer name & address if matched
    onUpdatePackages((prev) =>
      prev.map((p) => {
        if (!ids.has(p.id)) return p;
        return {
          ...p,
          orderNumber: matchedRoutePkg?.orderNumber || trimmed,
          buyerName:
            matchedRoutePkg && isValidCustomerName(matchedRoutePkg.buyerName)
              ? matchedRoutePkg.buyerName
              : p.buyerName,
          street:
            matchedRoutePkg &&
            matchedRoutePkg.street &&
            matchedRoutePkg.street !== 'Endereço da Planilha'
              ? matchedRoutePkg.street
              : p.street,
          number:
            matchedRoutePkg && matchedRoutePkg.number && !/^s\/?n$/i.test(matchedRoutePkg.number)
              ? matchedRoutePkg.number
              : p.number,
        };
      })
    );
  };

  // Smooth inline field editing for the association table (never fights the cursor or reverts edits)
  const updateInlineAssocField = (
    pkgId: string,
    field: 'orderNumber' | 'buyerName' | 'phone' | 'address',
    value: string
  ) => {
    onUpdatePackages((prev) =>
      prev.map((p) => {
        if (p.id !== pkgId) return p;
        if (field === 'orderNumber') {
          return { ...p, orderNumber: value };
        }
        if (field === 'buyerName') {
          return { ...p, buyerName: value };
        }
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
        // Address field: parse street & number cleanly without snapping back old number
        const commaMatch = value.match(/^(.+?),\s*([0-9]+[A-Za-z]?|s\/?n)\s*$/i);
        if (commaMatch) {
          return {
            ...p,
            street: commaMatch[1].trim(),
            number: commaMatch[2].trim(),
          };
        }
        return { ...p, street: value, number: '' };
      })
    );
  };

  const normalizeInlineAssocPhone = (pkgId: string, rawPhone: string) => {
    const cleaned = cleanPhone(rawPhone);
    const validation = validateWhatsAppPhone(cleaned || rawPhone);
    onUpdatePackages((prev) =>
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

  const updateGroupPhone = (
    group: DeliveryPackage[],
    phone: string,
    newBuyerName?: string,
    newAddressRaw?: string,
    newOrderNumber?: string
  ) => {
    const cleaned = cleanPhone(phone);
    const validation = validateWhatsAppPhone(cleaned || phone);
    const ids = new Set(group.map((p) => p.id));

    const trimmedOrder = newOrderNumber !== undefined ? newOrderNumber.trim() : '';
    const trimmedName = newBuyerName !== undefined ? newBuyerName.trim() : '';
    const trimmedAddress = newAddressRaw !== undefined ? newAddressRaw.trim() : '';
    const parsedAddr = trimmedAddress ? parseBrazilianAddressString(trimmedAddress) : null;

    const matchedRoutePkg = trimmedOrder
      ? routeOrdersPool.find(
          (rp) => rp.orderNumber.toLowerCase() === trimmedOrder.toLowerCase()
        )
      : undefined;

    onUpdatePackages((prev) =>
      prev.map((p) => {
        if (!ids.has(p.id)) return p;
        const resolvedName =
          trimmedName ||
          (matchedRoutePkg && isValidCustomerName(matchedRoutePkg.buyerName)
            ? matchedRoutePkg.buyerName
            : p.buyerName);

        const resolvedStreet =
          parsedAddr && parsedAddr.street && parsedAddr.street !== 'Endereço da Planilha'
            ? parsedAddr.street
            : trimmedAddress
            ? trimmedAddress
            : matchedRoutePkg &&
              matchedRoutePkg.street &&
              matchedRoutePkg.street !== 'Endereço da Planilha'
            ? matchedRoutePkg.street
            : p.street;

        const resolvedNumber =
          parsedAddr && parsedAddr.number
            ? parsedAddr.number
            : trimmedAddress
            ? 'S/N'
            : matchedRoutePkg && matchedRoutePkg.number
            ? matchedRoutePkg.number
            : p.number;

        return {
          ...p,
          orderNumber:
            trimmedOrder && group.length === 1
              ? matchedRoutePkg?.orderNumber || trimmedOrder
              : p.orderNumber,
          phone: cleaned || phone.trim(),
          buyerName: resolvedName,
          street: resolvedStreet,
          number: resolvedNumber,
          neighborhood:
            parsedAddr?.neighborhood || matchedRoutePkg?.neighborhood || p.neighborhood,
          city: parsedAddr?.city || matchedRoutePkg?.city || p.city,
          cep: parsedAddr?.cep || matchedRoutePkg?.cep || p.cep,
          lat: matchedRoutePkg?.lat || p.lat,
          lng: matchedRoutePkg?.lng || p.lng,
          whatsappStatus: validation.isValid ? 'pending' : 'no_whatsapp',
          whatsappErrorReason: validation.isValid ? undefined : validation.reason,
          whatsappFailedAt: validation.isValid ? undefined : p.whatsappFailedAt,
        };
      })
    );
  };

  const handleExtractPhonesAndSyncWithRoute = () => {
    if (!phoneExtractorText.trim()) return;
    const result = extractPhonesAndSyncWithRoute(phoneExtractorText, routeOrdersPool);
    if (result.extractedPhonesCount === 0) {
      setSheetImportStatus({
        type: 'error',
        message:
          'Nenhum número de telefone válido com DDD foi encontrado no texto colado.',
      });
      return;
    }

    setCustomMessages({});
    const timeStr = new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });

    const annotatedPackages = result.packages.map((pkg) => {
      const check = validateWhatsAppPhone(pkg.phone);
      if (!check.isValid) {
        return {
          ...pkg,
          whatsappStatus: 'no_whatsapp' as const,
          whatsappErrorReason: check.reason,
          whatsappFailedAt: timeStr,
        };
      }
      return {
        ...pkg,
        whatsappStatus: 'pending' as const,
        whatsappErrorReason: undefined,
      };
    });

    onUpdatePackages(annotatedPackages);
    setPhoneExtractorText('');
    setShowPhoneExtractor(false);
    setShowPhoneSheetAssociation(true);
    setSheetImportStatus({
      type: 'success',
      message: `${result.extractedPhonesCount} telefone(s) extraído(s): ${result.matchedRouteOrdersCount} código(s) e endereço(s) associado(s) aos pedidos em rota e ${result.updatedNamesFromRouteCount} nome(s) de cliente atualizado(s) automaticamente!`,
    });
  };

  const handleDownloadUpdatedSpreadsheet = () => {
    const messagesByPkgId: Record<string, string> = {};
    for (const item of dispatchItems) {
      const msg = getMessageForItem(item);
      for (const pkg of item.buyerPackages) {
        messagesByPkgId[pkg.id] = msg;
      }
    }
    downloadBuyersAndAddressesXlsx(packages, messagesByPkgId);
    setSheetImportStatus({
      type: 'success',
      message:
        'Planilha atualizada baixada com sucesso (contendo Nome do Cliente, Endereço, Telefone, Nº do Pedido e Mensagem atualizada)!',
    });
  };

  const applyParsedSpreadsheetResult = (
    result: ReturnType<typeof buildWhatsAppContactsFromInspectedSheet>,
    fileName: string
  ) => {
    setCustomMessages({});

    const timeStr = new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
    let invalidCount = 0;
    const annotatedPackages = result.packages.map((pkg) => {
      const check = validateWhatsAppPhone(pkg.phone);
      if (!check.isValid) {
        invalidCount++;
        return {
          ...pkg,
          whatsappStatus: 'no_whatsapp' as const,
          whatsappErrorReason: check.reason,
          whatsappFailedAt: timeStr,
        };
      }
      return {
        ...pkg,
        whatsappStatus: 'pending' as const,
        whatsappErrorReason: undefined,
      };
    });

    onUpdatePackages(annotatedPackages);
    setShowPhoneSheetAssociation(true);

    const multiNote =
      result.multiOrderBuyersCount > 0
        ? ` (${result.multiOrderBuyersCount} cliente${
            result.multiOrderBuyersCount > 1 ? 's' : ''
          } com 2+ pedidos agrupados na mesma mensagem)`
        : '';

    const invalidNote =
      invalidCount > 0
        ? ` · Atenção: identificamos ${invalidCount} pacote(s) com WhatsApp inexistente/inválido.`
        : '';

    setSheetImportStatus({
      type: 'success',
      message: `Lista telefônica gerada pela planilha "${fileName}": ${result.importedOrdersCount} contato(s) com Endereço, Telefone e Código do Pedido associados (${result.matchedExistingCount} vinculados à rota e ${result.updatedNamesFromRouteCount} Nome(s) do Pedido em Rota aplicados)${multiNote}${invalidNote}`,
    });
  };

  const handleReapplySheetColumns = (
    nextColOrder: number,
    nextColPhone: number,
    nextColAddress: number,
    nextColName: number
  ) => {
    setCustomColOrder(nextColOrder);
    setCustomColPhone(nextColPhone);
    setCustomColAddress(nextColAddress);
    setCustomColName(nextColName);
    if (!lastLoadedSheet) return;
    try {
      const overrides: Partial<
        Pick<RouteColumnMapping, 'orderNumber' | 'phone' | 'address' | 'buyerName'>
      > = {
        orderNumber: nextColOrder,
        phone: nextColPhone,
        address: nextColAddress,
        buyerName: nextColName,
      };
      const result = buildWhatsAppContactsFromInspectedSheet(
        lastLoadedSheet.sheet,
        routeOrdersPool,
        replaceContactsMode,
        lastLoadedSheet.fileName,
        overrides
      );
      applyParsedSpreadsheetResult(result, lastLoadedSheet.fileName);
    } catch (err) {
      setSheetImportStatus({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Erro ao associar colunas da planilha de telefones.',
      });
    }
  };

  // Handle Contacts Spreadsheet Upload directly in WhatsApp tab
  const handleContactsSpreadsheetUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSheetImportStatus({ type: 'idle', message: '' });

    try {
      const result = await parseContactsSpreadsheetForWhatsApp(
        file,
        routeOrdersPool,
        replaceContactsMode
      );

      setLastLoadedSheet({
        sheet: result.inspectedSheet,
        fileName: file.name,
      });
      setCustomColOrder(result.usedMapping.orderNumber);
      setCustomColPhone(result.usedMapping.phone);
      setCustomColAddress(result.usedMapping.address);
      setCustomColName(result.usedMapping.buyerName);

      applyParsedSpreadsheetResult(result, file.name);
    } catch (err) {
      setSheetImportStatus({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Não foi possível ler a planilha de contatos selecionada.',
      });
    } finally {
      if (contactsSheetInputRef.current) contactsSheetInputRef.current.value = '';
    }
  };

  // Selection helpers
  const toggleSelectKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelectedKeys(new Set(filteredItems.map((i) => i.key)));
  };

  const selectAllUnsent = () => {
    setSelectedKeys(
      new Set(dispatchItems.filter((i) => !i.allSent && !i.isNoWhatsApp).map((i) => i.key))
    );
  };

  const clearSelection = () => {
    setSelectedKeys(new Set());
  };

  // Add one or multiple destination WhatsApp numbers directly to the dispatch list
  const handleAddManualWhatsAppNumber = () => {
    const raw = manualPhoneInput.trim();
    if (!raw) {
      setManualAddFeedback({
        type: 'error',
        message: 'Digite pelo menos um número de WhatsApp com DDD (ex.: 11 99999-9999).',
      });
      return;
    }

    const parts = raw
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const validEntries: Array<{ phone: string; display: string }> = [];
    const invalidParts: string[] = [];

    for (const part of parts) {
      const check = validateWhatsAppPhone(part);
      if (check.isValid) {
        validEntries.push({
          phone: check.normalizedPhone,
          display: formatPhoneDisplay(check.normalizedPhone),
        });
      } else {
        invalidParts.push(part);
      }
    }

    if (validEntries.length === 0) {
      setManualAddFeedback({
        type: 'error',
        message: 'Número inválido. Informe DDD + número (ex.: (11) 99999-9999).',
      });
      return;
    }

    const baseCoords =
      packages.find((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng)) || null;
    const nowTs = Date.now();
    const baseName = manualNameInput.trim();

    const newPkgs: DeliveryPackage[] = validEntries.map((entry, idx) => ({
      id: `manual-wa-${nowTs}-${idx}`,
      orderNumber: `WA-${String((packages.length + idx + 1) % 10000).padStart(3, '0')}`,
      buyerName:
        baseName && validEntries.length === 1
          ? baseName
          : baseName
          ? `${baseName} #${idx + 1}`
          : `Contato WhatsApp ${entry.display}`,
      phone: entry.phone,
      street: 'Endereço da Planilha',
      number: 'S/N',
      complement: '',
      neighborhood: '',
      city: baseCoords?.city || '',
      cep: '',
      lat: baseCoords?.lat ?? -23.55052,
      lng: baseCoords?.lng ?? -46.633308,
      status: 'pending',
      vehicleZone: 'unassigned',
      platform: 'Shopee',
      whatsappStatus: 'pending',
    }));

    onUpdatePackages((prev) => [...newPkgs, ...prev]);

    // Also pre-fill customTargetPhone when user adds a single number and customTargetPhone is empty
    if (validEntries.length === 1 && !customTargetPhone.trim()) {
      handleChangeCustomTargetPhone(validEntries[0].display);
    }

    setManualPhoneInput('');
    setManualNameInput('');
    setFilter('all');
    setManualAddFeedback({
      type: 'success',
      message:
        validEntries.length === 1
          ? `✓ Número ${validEntries[0].display} adicionado na lista de disparo!`
          : `✓ ${validEntries.length} números de WhatsApp adicionados na lista de disparo!${
              invalidParts.length > 0 ? ` (${invalidParts.length} ignorado(s) por formato inválido)` : ''
            }`,
    });
  };

  // Open WhatsApp for a specific item using the installed WhatsApp app (or chosen mode)
  const triggerWhatsAppForItem = (item: AutoBuyerDispatchItem, forceAttempt = false) => {
    const targetPhone = getEffectiveTargetPhone(item.primaryPkg.phone);
    if (!isRedirectTargetActive && !item.phoneValidation.isValid && !forceAttempt) {
      markGroupNoWhatsApp(item.buyerPackages, item.phoneValidation.reason);
      return false;
    }

    const msg = getMessageForItem(item);
    lastTriggeredTimeRef.current = Date.now();
    leftAppForWhatsAppRef.current = false;
    markGroupSent(item.buyerPackages);
    launchWhatsAppNow(targetPhone, msg, waLaunchMode);
    return true;
  };

  // Launch a simultaneous burst of multiple valid items inside a single direct user click gesture.
  // Only the 1st item is automatically marked sent because browsers may block pop-up tabs #2..#N;
  // clicking any numbered pill or "Enviar Próximo" opens & marks the remaining contacts accurately.
  const launchSimultaneousBurst = (
    itemsToFire: AutoBuyerDispatchItem[],
    startIdxInQueue: number,
    totalInQueue: number
  ) => {
    if (itemsToFire.length === 0) return;
    const recipients = itemsToFire.map((item) => ({
      phone: getEffectiveTargetPhone(item.primaryPkg.phone),
      message: getMessageForItem(item),
    }));

    lastTriggeredTimeRef.current = Date.now();
    leftAppForWhatsAppRef.current = false;
    // Mark only the first item as sent so browser-blocked tabs #2..#N are never falsely marked sent
    markGroupSent(itemsToFire[0].buyerPackages);

    const firedCount = launchWhatsAppBatchSimultaneous(recipients, waLaunchMode);
    setBatchCursor(startIdxInQueue);
    setSimultaneousNotice(
      firedCount > 1
        ? `Tentativa simultânea #${startIdxInQueue + 1}–#${startIdxInQueue + firedCount} de ${totalInQueue}. Apenas o #${startIdxInQueue + 1} foi marcado como enviado; se o navegador bloqueou abas extras, toque em "Enviar Próximo" ou nos botões numerados abaixo (100% garantido).`
        : `Conversa #${startIdxInQueue + 1} de ${totalInQueue} aberta no WhatsApp!`
    );
  };

  // Start bulk send for ALL contacts or SELECTED contacts (supports reliable 1-by-1 queue & optional simultaneous burst)
  const startBulkDispatch = (
    mode: 'all' | 'selected' | 'all_force_reset',
    autoOnReturn = false,
    simultaneousBurst = false
  ) => {
    let rawTargets: AutoBuyerDispatchItem[] = [];

    if (mode === 'selected') {
      rawTargets = dispatchItems.filter((i) => selectedKeys.has(i.key));
    } else if (mode === 'all_force_reset') {
      rawTargets = [...dispatchItems];
    } else {
      const unsent = dispatchItems.filter(
        (i) => !i.allSent && (isRedirectTargetActive || i.phoneValidation.isValid)
      );
      rawTargets = unsent.length > 0 ? dispatchItems.filter((i) => !i.allSent) : [...dispatchItems];
    }

    if (rawTargets.length === 0) return;

    const validTargets: AutoBuyerDispatchItem[] = [];
    const invalidTargets: AutoBuyerDispatchItem[] = [];

    for (const item of rawTargets) {
      if (!isRedirectTargetActive && !item.phoneValidation.isValid) {
        invalidTargets.push(item);
      } else {
        validTargets.push(item);
      }
    }

    const burstCount = simultaneousBurst
      ? simultaneousBatchSize <= 0
        ? validTargets.length
        : Math.min(simultaneousBatchSize, validTargets.length)
      : 1;
    const immediateTargets = validTargets.slice(0, burstCount);

    // Only mark the first opened contact as 'sent' automatically (browsers block simultaneous tabs #2..#N by default)
    const firstPkgIds = new Set<string>();
    if (immediateTargets.length > 0) {
      for (const p of immediateTargets[0].buyerPackages) firstPkgIds.add(p.id);
    }

    const validPkgIds = new Set<string>();
    for (const v of validTargets) {
      for (const p of v.buyerPackages) {
        validPkgIds.add(p.id);
      }
    }

    const invalidPkgIds = new Set<string>();
    const reasonByPkgId: Record<string, string> = {};
    for (const inv of invalidTargets) {
      for (const p of inv.buyerPackages) {
        invalidPkgIds.add(p.id);
        reasonByPkgId[p.id] = inv.noWhatsAppReason;
      }
    }

    const timeStr = new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });

    onUpdatePackages((prev) =>
      prev.map((p) => {
        if (invalidPkgIds.has(p.id)) {
          return {
            ...p,
            whatsappSentAt: undefined,
            whatsappStatus: 'no_whatsapp',
            whatsappErrorReason: reasonByPkgId[p.id],
            whatsappFailedAt: timeStr,
          };
        }
        if (firstPkgIds.has(p.id)) {
          return {
            ...p,
            whatsappSentAt: timeStr,
            whatsappStatus: 'sent',
            whatsappErrorReason: undefined,
            whatsappFailedAt: undefined,
          };
        }
        if (validPkgIds.has(p.id)) {
          return {
            ...p,
            whatsappSentAt: undefined,
            whatsappStatus: 'pending',
            whatsappErrorReason: undefined,
            whatsappFailedAt: undefined,
          };
        }
        return p;
      })
    );

    setBatchSkippedNoWhatsAppCount(invalidTargets.length);

    if (validTargets.length === 0) {
      setFilter('no_whatsapp');
      return;
    }

    const keys = validTargets.map((i) => i.key);
    setBatchQueueKeys(keys);
    setAutoAdvanceBatch(autoOnReturn);
    setBatchCursor(0);

    if (simultaneousBurst && immediateTargets.length > 1) {
      const recipients = immediateTargets.map((item) => ({
        phone: getEffectiveTargetPhone(item.primaryPkg.phone),
        message: getMessageForItem(item),
      }));
      lastTriggeredTimeRef.current = Date.now();
      leftAppForWhatsAppRef.current = false;
      const fired = launchWhatsAppBatchSimultaneous(recipients, waLaunchMode);
      setSimultaneousNotice(
        `Tentativa simultânea #1–#${fired} de ${keys.length}. Apenas o #1 foi marcado como enviado; se o navegador bloqueou abrir várias abas, use o botão verde "Enviar Próximo" abaixo (1 toque garantido por cliente).`
      );
    } else {
      setSimultaneousNotice('');
      const first = validTargets[0];
      lastTriggeredTimeRef.current = Date.now();
      leftAppForWhatsAppRef.current = false;
      launchWhatsAppNow(
        getEffectiveTargetPhone(first.primaryPkg.phone),
        getMessageForItem(first),
        waLaunchMode
      );
    }
  };

  // Optional Auto-Advance when the driver explicitly turns it on and switches back from WhatsApp (visibilitychange only — no false window focus/blur triggers)
  useEffect(() => {
    if (!autoAdvanceBatch || batchQueueKeys.length === 0) return;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        leftAppForWhatsAppRef.current = true;
        return;
      }
      if (!leftAppForWhatsAppRef.current) return;
      const elapsed = Date.now() - lastTriggeredTimeRef.current;
      if (elapsed < 1500) return;

      leftAppForWhatsAppRef.current = false;
      if (batchCursor + 1 >= batchQueueKeys.length) return;

      const nextIndex = batchCursor + 1;
      const nextKey = batchQueueKeys[nextIndex];
      const nextItem = dispatchItemByKey.get(nextKey);
      setBatchCursor(nextIndex);
      if (nextItem) {
        triggerWhatsAppForItem(nextItem, true);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [autoAdvanceBatch, batchCursor, batchQueueKeys, dispatchItemByKey, waLaunchMode]);

  const handleCopySelectedMessages = async () => {
    const targetItems =
      selectedKeys.size > 0
        ? dispatchItems.filter((i) => selectedKeys.has(i.key))
        : filteredItems;
    if (targetItems.length === 0) return;

    const formattedBlock = targetItems
      .map((item) => {
        const identity = extractBuyerAutoIdentity(item.primaryPkg, item.buyerPackages);
        const phoneStr = formatPhoneDisplay(item.primaryPkg.phone);
        const msg = getMessageForItem(item);
        const statusTag = item.isNoWhatsApp
          ? ` [NÃO ENVIADA - ${item.noWhatsAppReason}]`
          : item.allSent
          ? ` [ENVIADA ${item.lastSentAt}]`
          : '';
        return `• ${identity.buyerFullName} (${phoneStr}) — Pedido(s): ${identity.ordersLabel}${statusTag}\n${msg}`;
      })
      .join('\n\n---\n\n');

    try {
      await navigator.clipboard.writeText(formattedBlock);
      setCopiedBatch(true);
      setTimeout(() => setCopiedBatch(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleCopyFailedNoWhatsAppReport = async () => {
    if (noWhatsAppItems.length === 0) return;
    const report = noWhatsAppItems
      .map((item, idx) => {
        const identity = extractBuyerAutoIdentity(item.primaryPkg, item.buyerPackages);
        const phoneStr = item.primaryPkg.phone
          ? formatPhoneDisplay(item.primaryPkg.phone)
          : 'Sem telefone';
        const msg = getMessageForItem(item);
        return (
          `${idx + 1}. Parada #${item.stopNumber} — ${identity.buyerFullName}\n` +
          `   Pedido(s): ${identity.ordersLabel}\n` +
          `   Endereço: ${identity.streetName}, nº ${identity.number}\n` +
          `   Telefone: ${phoneStr}\n` +
          `   Motivo: ${item.noWhatsAppReason}\n` +
          `   Mensagem não enviada: "${msg}"`
        );
      })
      .join('\n\n');

    try {
      await navigator.clipboard.writeText(
        `RELATÓRIO DE MENSAGENS NÃO ENVIADAS (WHATSAPP INEXISTENTE) — TOTAL: ${noWhatsAppItems.length}\n\n${report}`
      );
      setCopiedFailedReport(true);
      setTimeout(() => setCopiedFailedReport(false), 2200);
    } catch {
      // ignore
    }
  };

  const activeBatchItem =
    batchQueueKeys.length > 0 && batchCursor < batchQueueKeys.length
      ? dispatchItemByKey.get(batchQueueKeys[batchCursor]) || null
      : null;

  const nextBatchItem =
    batchQueueKeys.length > 0 && batchCursor + 1 < batchQueueKeys.length
      ? dispatchItemByKey.get(batchQueueKeys[batchCursor + 1]) || null
      : null;

  return (
    <div className="space-y-5">
      {/* Single shared datalist for route orders — eliminates O(N^2) <select>/<option> DOM nodes */}
      <datalist id="wa-route-orders-datalist">
        {routeOrdersPool.map((rp, rIdx) => (
          <option
            key={`dl-${rp.id}`}
            value={rp.orderNumber}
            label={`Parada #${rIdx + 1} · ${rp.buyerName} (${rp.street}, ${rp.number})`}
          />
        ))}
      </datalist>

      {/* Top Card: Attach Created Contacts Spreadsheet Directly in WhatsApp */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              Importar Planilha Criada dos Contatos para o WhatsApp
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Anexe a planilha de contatos criada (<strong>.xlsx, .xls, .csv</strong>). O sistema gera os contatos automaticamente com <strong>Nome</strong>, <strong>Endereço</strong> e <strong>Nº do Pedido</strong>, agrupa múltiplos pedidos do mesmo cliente e <strong>separa automaticamente quem está com WhatsApp inexistente</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
              <input
                type="radio"
                checked={!replaceContactsMode}
                onChange={() => setReplaceContactsMode(false)}
                className="accent-emerald-600"
              />
              <span>Somar / Vincular à rota atual</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700 dark:text-slate-300">
              <input
                type="radio"
                checked={replaceContactsMode}
                onChange={() => setReplaceContactsMode(true)}
                className="accent-emerald-600"
              />
              <span>Gerar lista apenas desta planilha</span>
            </label>
          </div>
        </div>

        <input
          ref={contactsSheetInputRef}
          type="file"
          accept=".xlsx,.xls,.csv,.tsv,.txt,.ods"
          onChange={handleContactsSpreadsheetUpload}
          className="hidden"
        />

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => contactsSheetInputRef.current?.click()}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              <span>Importar Planilha com Telefone (.xlsx / .xls / .csv)</span>
            </button>

            <button
              type="button"
              onClick={handleDownloadUpdatedSpreadsheet}
              disabled={packages.length === 0}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40"
            >
              <Download className="w-4 h-4" />
              <span>Baixar Planilha Atualizada (Nome, Endereço, Telefone e Mensagem)</span>
            </button>

            <button
              type="button"
              onClick={() => setShowPhoneSheetAssociation((v) => !v)}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <UserCheck className="w-4 h-4" />
              <span>
                {showPhoneSheetAssociation
                  ? 'Ocultar Planilha de Telefones x Código do Cliente'
                  : 'Associar Código do Cliente à Planilha dos Telefones'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setShowPhoneExtractor((v) => !v)}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-slate-800 dark:bg-slate-700 hover:bg-slate-900 dark:hover:bg-slate-600 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Hash className="w-4 h-4 text-emerald-400" />
              <span>Extrair Telefones (Colar Lista)</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {multiOrderBuyersCount > 0 && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-xs font-semibold">
                <Layers className="w-3.5 h-3.5" />
                <span>
                  {multiOrderBuyersCount}{' '}
                  {multiOrderBuyersCount === 1
                    ? 'cliente com 2+ pedidos agrupados'
                    : 'clientes com 2+ pedidos agrupados'}
                </span>
              </span>
            )}

            {noWhatsAppCount > 0 && (
              <button
                type="button"
                onClick={() => setFilter('no_whatsapp')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-800 text-xs font-bold cursor-pointer hover:bg-rose-100"
              >
                <PhoneOff className="w-3.5 h-3.5 text-rose-600" />
                <span>
                  {noWhatsAppCount}{' '}
                  {noWhatsAppCount === 1
                    ? 'mensagem não enviada (WhatsApp inexistente)'
                    : 'mensagens não enviadas (WhatsApp inexistente)'}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Dedicated Panel: Associar Código do Cliente à Planilha dos Telefones */}
        {showPhoneSheetAssociation && (
          <div className="p-4 rounded-xl bg-amber-50/50 dark:bg-slate-950 border border-amber-200 dark:border-amber-900/70 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-xs font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4 text-amber-600" />
                  <span>
                    Associar Código do Cliente / Nº do Pedido à Planilha dos Telefones (Atualiza Nome do Cliente Conforme Pedido em Rota)
                  </span>
                </h3>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                  Associe abaixo a coluna ou o <strong>Código do Cliente / Nº do Pedido</strong> de cada telefone ao pedido correspondente na rota. Ao associar, o <strong>Nome do Cliente</strong> e o <strong>Endereço</strong> são atualizados automaticamente conforme o pedido em rota.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPhoneSheetAssociation(false)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-white cursor-pointer"
              >
                Ocultar
              </button>
            </div>

            {/* Column Association Selectors when a spreadsheet file was uploaded */}
            {lastLoadedSheet && lastLoadedSheet.sheet.headers.length > 0 && (
              <div className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-slate-800 space-y-2">
                <div className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                  Colunas da Planilha Anexada ({lastLoadedSheet.fileName}) — Associe o Código do Pedido, Telefone, Endereço e Nome para gerar a lista telefônica:
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                      Coluna: Código do Pedido / Cliente
                    </label>
                    <select
                      value={customColOrder}
                      onChange={(e) =>
                        handleReapplySheetColumns(
                          Number(e.target.value),
                          customColPhone,
                          customColAddress,
                          customColName
                        )
                      }
                      className="w-full min-h-[34px] px-2 rounded-lg border border-amber-300 dark:border-slate-700 bg-amber-50/40 dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      <option value={-1}>— Detectar / Pegar Código da Rota —</option>
                      {lastLoadedSheet.sheet.headers.map((h, idx) => (
                        <option key={`col-ord-${idx}`} value={idx}>
                          {h} (Coluna {idx + 1})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                      Coluna: Telefone / WhatsApp
                    </label>
                    <select
                      value={customColPhone}
                      onChange={(e) =>
                        handleReapplySheetColumns(
                          customColOrder,
                          Number(e.target.value),
                          customColAddress,
                          customColName
                        )
                      }
                      className="w-full min-h-[34px] px-2 rounded-lg border border-emerald-300 dark:border-slate-700 bg-emerald-50/40 dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      <option value={-1}>— Detectar Automaticamente —</option>
                      {lastLoadedSheet.sheet.headers.map((h, idx) => (
                        <option key={`col-ph-${idx}`} value={idx}>
                          {h} (Coluna {idx + 1})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                      Coluna: Endereço (Rua e Número)
                    </label>
                    <select
                      value={customColAddress}
                      onChange={(e) =>
                        handleReapplySheetColumns(
                          customColOrder,
                          customColPhone,
                          Number(e.target.value),
                          customColName
                        )
                      }
                      className="w-full min-h-[34px] px-2 rounded-lg border border-blue-300 dark:border-slate-700 bg-blue-50/40 dark:bg-slate-950 text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      <option value={-1}>— Detectar / Pegar Endereço da Rota —</option>
                      {lastLoadedSheet.sheet.headers.map((h, idx) => (
                        <option key={`col-ad-${idx}`} value={idx}>
                          {h} (Coluna {idx + 1})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                      Coluna: Nome do Cliente (Puxa da Rota)
                    </label>
                    <select
                      value={customColName}
                      onChange={(e) =>
                        handleReapplySheetColumns(
                          customColOrder,
                          customColPhone,
                          customColAddress,
                          Number(e.target.value)
                        )
                      }
                      className="w-full min-h-[34px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                    >
                      <option value={-1}>— Pegar Nome do Pedido em Rota —</option>
                      {lastLoadedSheet.sheet.headers.map((h, idx) => (
                        <option key={`col-nm-${idx}`} value={idx}>
                          {h} (Coluna {idx + 1})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            )}

            {/* Direct Phone List x Route Orders, Address & Phone Association Table (Paginated + Single Shared Datalist) */}
            {packages.length > 0 && (
              <div className="space-y-2">
                <div className="overflow-x-auto max-h-[310px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
                      <tr>
                        <th className="px-2.5 py-2 font-bold">#</th>
                        <th className="px-2.5 py-2 font-bold">
                          Código do Pedido / Vincular Pedido em Rota (Nome + Código)
                        </th>
                        <th className="px-2.5 py-2 font-bold">
                          Nome do Pedido em Rota (Cliente)
                        </th>
                        <th className="px-2.5 py-2 font-bold">
                          Telefone / WhatsApp Associado
                        </th>
                        <th className="px-2.5 py-2 font-bold">
                          Endereço Associado ao Telefone e Pedido
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {packages.slice(0, assocVisibleCount).map((pkg, idx) => (
                        <tr
                          key={`assoc-row-${pkg.id}`}
                          className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                        >
                          <td className="px-2.5 py-1.5 font-mono text-[11px] font-bold text-slate-500">
                            #{idx + 1}
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              type="text"
                              list="wa-route-orders-datalist"
                              value={pkg.orderNumber}
                              onChange={(e) => {
                                const val = e.target.value;
                                updateInlineAssocField(pkg.id, 'orderNumber', val);
                                const trimmed = val.trim();
                                if (trimmed) {
                                  const exactRoute = routeOrdersPool.find(
                                    (rp) =>
                                      rp.orderNumber.toLowerCase() === trimmed.toLowerCase() &&
                                      rp.id !== pkg.id
                                  );
                                  if (exactRoute) {
                                    associateCustomerCodeWithPhoneRow([pkg.id], trimmed);
                                  }
                                }
                              }}
                              placeholder="Digite ou escolha o código da rota..."
                              className="w-52 px-2 py-1 rounded border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-slate-950 font-mono text-[11px] font-bold text-blue-700 dark:text-blue-400"
                              title="Digite ou selecione um pedido da rota para vincular Nome e Endereço"
                            />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              type="text"
                              value={pkg.buyerName}
                              onChange={(e) =>
                                updateInlineAssocField(pkg.id, 'buyerName', e.target.value)
                              }
                              placeholder="Nome do cliente"
                              className="w-40 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-emerald-700 dark:text-emerald-400"
                            />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              type="tel"
                              value={pkg.phone}
                              onChange={(e) =>
                                updateInlineAssocField(pkg.id, 'phone', e.target.value)
                              }
                              onBlur={(e) => normalizeInlineAssocPhone(pkg.id, e.target.value)}
                              placeholder="DDD + 9 + Número"
                              className="w-34 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs text-slate-900 dark:text-white"
                            />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <input
                              type="text"
                              value={`${pkg.street}${pkg.number && !/^s\/?n$/i.test(pkg.number) ? `, ${pkg.number}` : ''}`}
                              onChange={(e) =>
                                updateInlineAssocField(pkg.id, 'address', e.target.value)
                              }
                              placeholder="Rua e número"
                              className="w-48 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px] text-slate-700 dark:text-slate-300"
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {packages.length > assocVisibleCount && (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={() => setAssocVisibleCount((c) => c + 25)}
                      className="px-3.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-xs font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-50 cursor-pointer"
                    >
                      Mostrar mais linhas (+25 · exibindo {assocVisibleCount} de {packages.length})
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {showPhoneExtractor && (
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                  Extrair Números de Telefone e Associar Código do Cliente ao Pedido em Rota (Atualiza Nome Automaticamente)
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Cole abaixo os telefones (com ou sem o Código do Cliente / Nº do Pedido ou número da parada). O sistema extrai cada telefone, associa ao pedido correspondente na rota ativa e <strong>atualiza automaticamente o nome do cliente e endereço conforme o pedido em rota</strong>:
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPhoneExtractor(false)}
                className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-white cursor-pointer"
              >
                Fechar
              </button>
            </div>
            <textarea
              rows={3}
              value={phoneExtractorText}
              onChange={(e) => setPhoneExtractorText(e.target.value)}
              placeholder={`Exemplos aceitos:\nBR264891023481A - (11) 98888-7777\nCLI-01 ; 11977776666\n1 - 11977776666\nOu apenas a lista de telefones na ordem das paradas da rota`}
              className="w-full p-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={handleExtractPhonesAndSyncWithRoute}
                disabled={!phoneExtractorText.trim()}
                className="min-h-[38px] px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>Extrair Telefones, Associar Código e Atualizar Nome do Cliente</span>
              </button>
            </div>
          </div>
        )}

        {sheetImportStatus.message && (
          <div
            className={`p-3 rounded-lg text-xs flex items-center gap-2 ${
              sheetImportStatus.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                : 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
            }`}
          >
            {sheetImportStatus.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{sheetImportStatus.message}</span>
          </div>
        )}
      </section>

      {/* Dedicated Alert Panel: Mensagens Não Enviadas devido a WhatsApp Inexistente */}
      {noWhatsAppItems.length > 0 && (
        <section className="bg-rose-50/70 dark:bg-rose-950/30 border-2 border-rose-300 dark:border-rose-800 rounded-xl p-5 space-y-3.5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold text-rose-950 dark:text-rose-200 flex items-center gap-2">
                <PhoneOff className="w-4 h-4 text-rose-600 shrink-0" />
                <span>
                  Mensagens Não Enviadas — WhatsApp Inexistente ({noWhatsAppItems.length})
                </span>
              </h2>
              <p className="text-xs text-rose-800 dark:text-rose-300/90 mt-0.5">
                Estes clientes não receberam a mensagem no WhatsApp porque o número não possui conta no WhatsApp, é telefone fixo, está incompleto ou não consta na planilha. Você pode enviar a mensagem por <strong>SMS</strong>, <strong>Ligar</strong> ou <strong>Corrigir o Número</strong> abaixo:
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopyFailedNoWhatsAppReport}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-rose-100/60 cursor-pointer"
              >
                {copiedFailedReport ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Relatório Copiado!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copiar Todas Não Enviadas ({noWhatsAppItems.length})</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-[420px] overflow-y-auto pr-1">
            {noWhatsAppItems.map((item) => {
              const identity = extractBuyerAutoIdentity(item.primaryPkg, item.buyerPackages);
              const unsentMsg = getMessageForItem(item);
              const smsUrl = buildSmsFallbackUrl(item.primaryPkg.phone, unsentMsg);
              const telDigits = item.primaryPkg.phone.replace(/\D/g, '');
              const isEditingThisPhone = editingPhoneKey === `failed:${item.key}`;

              return (
                <div
                  key={`no-wa-${item.key}`}
                  className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800/80 shadow-2xs space-y-2.5 flex flex-col justify-between"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300 font-mono text-xs font-extrabold">
                          Parada #{item.stopNumber}
                        </span>
                        <span className="text-sm font-bold text-slate-900 dark:text-white">
                          {identity.buyerFullName}
                        </span>
                      </div>

                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 text-white text-[11px] font-bold">
                        <PhoneOff className="w-3 h-3" />
                        <span>Não Enviada</span>
                      </span>
                    </div>

                    <div className="text-xs text-slate-700 dark:text-slate-300 font-medium flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span className="font-mono font-bold text-blue-700 dark:text-blue-400">
                        {identity.orderNumbers.length > 1
                          ? `Pedidos: ${identity.ordersLabel}`
                          : `Pedido: ${identity.ordersLabel}`}
                      </span>
                      <span className="text-slate-400">—</span>
                      <span className="font-bold text-slate-900 dark:text-white">
                        Cliente: {identity.buyerFullName}
                      </span>
                      <span>·</span>
                      <span>
                        {identity.streetName}
                        {identity.number && !/^s\/?n$/i.test(identity.number)
                          ? `, nº ${identity.number}`
                          : ''}
                      </span>
                    </div>

                    {/* Reason & Phone */}
                    <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800/80 text-xs text-rose-900 dark:text-rose-200 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold">Motivo:</span> {item.noWhatsAppReason}
                        <div className="text-[11px] font-mono text-rose-700 dark:text-rose-300 mt-0.5">
                          Nº registrado: {formatPhoneDisplay(item.primaryPkg.phone)}
                          {item.failedAt ? ` · Verificado às ${item.failedAt}` : ''}
                        </div>
                      </div>

                      {isEditingThisPhone ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            value={orderDraft}
                            onChange={(e) => handleOrderDraftChange(e.target.value, true)}
                            className="px-2 py-1 text-xs rounded border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white max-w-[180px]"
                            title="Associar ao Pedido em Rota e atualizar Nome do Cliente"
                          >
                            <option value="">Associar Pedido em Rota...</option>
                            {routeOrdersPool.map((rp, idx) => (
                              <option key={rp.id} value={rp.orderNumber}>
                                #{idx + 1} - {rp.orderNumber} ({rp.buyerName})
                              </option>
                            ))}
                          </select>
                          <input
                            type="tel"
                            value={phoneDraft}
                            onChange={(e) => setPhoneDraft(e.target.value)}
                            placeholder="DDD + 9 + Número"
                            className="px-2 py-1 text-xs font-mono rounded border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white w-36"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              updateGroupPhone(
                                item.buyerPackages,
                                phoneDraft,
                                nameDraft,
                                addressDraft,
                                orderDraft
                              );
                              setEditingPhoneKey(null);
                            }}
                            className="px-2.5 py-1 rounded bg-emerald-600 text-white text-xs font-bold cursor-pointer"
                          >
                            Salvar
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPhoneKey(`failed:${item.key}`);
                            setPhoneDraft(item.primaryPkg.phone);
                            setNameDraft(identity.buyerFullName);
                            setAddressDraft(`${identity.streetName}, ${identity.number}`);
                            setOrderDraft(item.primaryPkg.orderNumber);
                          }}
                          className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-800 border border-rose-300 dark:border-rose-700 text-[11px] font-bold text-rose-800 dark:text-rose-200 hover:bg-rose-100 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Corrigir Nº / Associar Pedido</span>
                        </button>
                      )}
                    </div>

                    {/* Exact Message That Was Not Sent */}
                    <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1.5 pb-1 border-b border-slate-200/80 dark:border-slate-800 text-[11px]">
                        <div className="font-bold text-slate-900 dark:text-white">
                          <span className="font-mono text-blue-700 dark:text-blue-400">
                            {identity.orderNumbers.length > 1
                              ? `Pedidos: ${identity.ordersLabel}`
                              : `Pedido: ${identity.ordersLabel}`}
                          </span>
                          {' — '}
                          <span className="text-emerald-700 dark:text-emerald-400">
                            Cliente: {identity.buyerFullName}
                          </span>
                        </div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                          Mensagem não enviada
                        </span>
                      </div>
                      <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-line">
                        {unsentMsg}
                      </p>
                    </div>
                  </div>

                  {/* Fallback actions when WhatsApp doesn't exist */}
                  <div className="pt-2 flex flex-wrap items-center gap-1.5">
                    {telDigits.length >= 8 && (
                      <>
                        <a
                          href={smsUrl}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                          title="Enviar a mesma mensagem por SMS normal"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          <span>Enviar por SMS</span>
                        </a>

                        <a
                          href={`tel:${telDigits}`}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                        >
                          <PhoneCall className="w-3.5 h-3.5" />
                          <span>Ligar</span>
                        </a>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => handleCopy(`fail-${item.key}`, unsentMsg)}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedKey === `fail-${item.key}` ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Copiada</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copiar Mensagem</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        clearGroupNoWhatsApp(item.buyerPackages);
                        triggerWhatsAppForItem(item, true);
                      }}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-xs font-bold text-emerald-800 dark:text-emerald-300 inline-flex items-center gap-1 cursor-pointer ml-auto"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      <span>Tentar WhatsApp</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Editable Pre-Route Message Composer + Auto-Identification Inspector */}
        <div className="lg:col-span-5 space-y-4">
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <MessageCircle className="w-4 h-4 text-emerald-600" />
                  Mensagem Automática Pré-Rota
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Inclui automaticamente o <strong>nome do comprador</strong>, <strong>todos os nº de pedido</strong> do cliente e o <strong>endereço completo</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onChangeTemplate(DEFAULT_WHATSAPP_TEMPLATE)}
                className="p-2 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                title="Restaurar mensagem padrão"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label
                  htmlFor="driver-name-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Seu nome (assinatura na mensagem)
                </label>
                <input
                  id="driver-name-input"
                  type="text"
                  value={driverName}
                  onChange={(e) => onChangeDriverName(e.target.value)}
                  placeholder="Ex: Carlos (Entregador)"
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label
                  htmlFor="wa-template"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Modelo da mensagem WhatsApp
                </label>
                <textarea
                  id="wa-template"
                  rows={4}
                  value={template}
                  onChange={(e) => onChangeTemplate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-3 text-sm text-slate-900 dark:text-white leading-relaxed focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                  Variáveis identificadas automaticamente da planilha:
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {TEMPLATE_TOKENS.map((item) => (
                    <button
                      key={item.token}
                      type="button"
                      onClick={() => insertToken(item.token)}
                      className="px-2.5 py-1 text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-emerald-950/60 hover:text-emerald-700 dark:hover:text-emerald-300 rounded-md transition-colors cursor-pointer"
                    >
                      + {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Live Auto-Identification Preview for any Buyer */}
            <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="preview-buyer-select"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Prévia automática para:
                </label>
                {dispatchItems.length > 0 && (
                  <select
                    id="preview-buyer-select"
                    value={previewItem?.key || ''}
                    onChange={(e) => setPreviewKey(e.target.value)}
                    className="text-xs font-medium bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 text-slate-800 dark:text-slate-200 max-w-[220px]"
                  >
                    {dispatchItems.map((it) => {
                      const id = extractBuyerAutoIdentity(it.primaryPkg, it.buyerPackages);
                      return (
                        <option key={it.key} value={it.key}>
                          #{it.stopNumber} · {id.buyerFullName} (
                          {id.orderNumbers.length > 1
                            ? `${id.orderNumbers.length} pedidos`
                            : '1 pedido'}
                          )
                        </option>
                      );
                    })}
                  </select>
                )}
              </div>

              {previewIdentity && (
                <div className="px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 text-xs flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                    <Hash className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums">
                      {previewIdentity.orderNumbers.length > 1
                        ? `Pedidos: ${previewIdentity.ordersLabel}`
                        : `Pedido: ${previewIdentity.ordersLabel}`}
                    </span>
                    <span className="text-slate-400">—</span>
                    <UserCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span className="text-emerald-700 dark:text-emerald-400">
                      Cliente: {previewIdentity.buyerFullName}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    <MapPin className="w-3 h-3 text-amber-600 shrink-0" />
                    {previewIdentity.streetName}, {previewIdentity.number}
                  </span>
                </div>
              )}

              <div className="p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-900 text-xs text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">
                {previewText}
              </div>
            </div>

            <button
              type="button"
              onClick={onStartRouteNow}
              className="mt-4 w-full min-h-[46px] rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Play className="w-4 h-4" />
              <span>Salvar Mensagem e Ir para Rota</span>
            </button>
          </section>
        </div>

        {/* Right: Auto-Generated Message Queue per Buyer with Checkboxes + Send All / Send Selected */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col">
          {/* Header + Filter Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Contatos e Mensagens Geradas ({dispatchItems.length})
              </h2>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {unsentValidCount} prontos p/ envio · {sentCount} enviados ·{' '}
                <strong className="text-rose-600 dark:text-rose-400">
                  {noWhatsAppCount} não enviados (WhatsApp inexistente)
                </strong>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              {[
                { id: 'all', label: `Todos (${dispatchItems.length})` },
                { id: 'unsent', label: `Pendentes (${unsentValidCount})` },
                { id: 'sent', label: `Enviados (${sentCount})` },
                {
                  id: 'no_whatsapp',
                  label: `Não Enviadas / S/ WhatsApp (${noWhatsAppCount})`,
                },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id as typeof filter)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    filter === tab.id
                      ? tab.id === 'no_whatsapp'
                        ? 'bg-rose-600 text-white shadow-sm font-bold'
                        : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : tab.id === 'no_whatsapp' && noWhatsAppCount > 0
                      ? 'text-rose-700 dark:text-rose-400 font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/40'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Installed WhatsApp App Mode Selector + Selection & Bulk Send Action Bar */}
          <div className="mt-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 space-y-3">
            {/* Explicit Mode Switcher: Installed WhatsApp App (Default) vs WhatsApp Business vs Web */}
            <div className="p-2.5 rounded-xl bg-emerald-50/90 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-emerald-950 dark:text-emerald-200">
                <Smartphone className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Onde abrir para enviar as mensagens:</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleChangeWaLaunchMode('installed_app')}
                  className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    waLaunchMode === 'installed_app'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-emerald-50'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>WhatsApp Instalado (App)</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeWaLaunchMode('installed_business')}
                  className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    waLaunchMode === 'installed_business'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-emerald-50'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>WhatsApp Business Instalado</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeWaLaunchMode('web')}
                  className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    waLaunchMode === 'web'
                      ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 shadow-xs'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span>WhatsApp Web (Navegador)</span>
                </button>
              </div>
            </div>

            {/* Add Destination WhatsApp Number(s) or Choose Specific Target Number for Dispatch */}
            <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-white">
                  <PhoneCall className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Adicionar Número de WhatsApp para Disparar Mensagens</span>
                </div>
                {isRedirectTargetActive && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 text-[11px] font-bold">
                    <span>
                      Direcionando p/ {formatPhoneDisplay(customTargetValidation.normalizedPhone)}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleToggleRedirectAll(false)}
                      className="underline hover:text-emerald-950 cursor-pointer"
                    >
                      Desativar
                    </button>
                  </span>
                )}
              </div>

              {/* Row 1: Quick Add 1 or Multiple WhatsApp Numbers to the Dispatch Queue */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  type="text"
                  value={manualPhoneInput}
                  onChange={(e) => {
                    setManualPhoneInput(e.target.value);
                    if (manualAddFeedback.type !== 'idle') {
                      setManualAddFeedback({ type: 'idle', message: '' });
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddManualWhatsAppNumber();
                    }
                  }}
                  placeholder="Nº WhatsApp com DDD (ex: 11 99999-9999 ou vários separados por vírgula)"
                  className="sm:col-span-5 min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <input
                  type="text"
                  value={manualNameInput}
                  onChange={(e) => setManualNameInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddManualWhatsAppNumber();
                    }
                  }}
                  placeholder="Nome do contato (opcional)"
                  className="sm:col-span-3 min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <div className="sm:col-span-4 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleAddManualWhatsAppNumber}
                    className="flex-1 min-h-[38px] px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5 shrink-0" />
                    <span>Adicionar na Lista</span>
                  </button>

                  {(() => {
                    const firstRaw = manualPhoneInput.split(/[,;\n]+/)[0]?.trim() || '';
                    const quickCheck = validateWhatsAppPhone(firstRaw);
                    if (!quickCheck.isValid) return null;
                    const quickMsg =
                      previewText && dispatchItems.length > 0
                        ? previewText
                        : template
                            .replace(/\{comprador\}/gi, manualNameInput.trim() || 'Cliente')
                            .replace(/\{primeiro_nome\}/gi, (manualNameInput.trim() || 'Cliente').split(/\s+/)[0])
                            .replace(/\{motorista\}/gi, driverName || 'seu entregador');
                    const quickUrl = buildWhatsAppUrl(
                      quickCheck.normalizedPhone,
                      quickMsg,
                      waLaunchMode
                    );
                    return (
                      <a
                        href={quickUrl}
                        target={getWhatsAppLinkTarget(quickUrl)}
                        rel="noopener noreferrer"
                        className="min-h-[38px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1 whitespace-nowrap"
                        title="Abrir WhatsApp agora para este número"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Disparar</span>
                      </a>
                    );
                  })()}
                </div>
              </div>

              {manualAddFeedback.type !== 'idle' && (
                <div
                  className={`text-[11px] font-semibold px-2.5 py-1.5 rounded-lg ${
                    manualAddFeedback.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                      : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                  }`}
                >
                  {manualAddFeedback.message}
                </div>
              )}

              {/* Row 2: Optional Fixed Target WhatsApp Number to Redirect or Send All Consolidated Messages */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={redirectAllToCustomTarget}
                    onChange={(e) => handleToggleRedirectAll(e.target.checked)}
                    className="w-3.5 h-3.5 rounded accent-emerald-600 cursor-pointer"
                  />
                  <span>Direcionar todos os disparos para um número específico:</span>
                </label>

                <input
                  type="text"
                  value={customTargetPhone}
                  onChange={(e) => handleChangeCustomTargetPhone(e.target.value)}
                  placeholder="Ex: (11) 98888-7777"
                  className="min-h-[32px] w-44 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />

                {customTargetValidation.isValid && dispatchItems.length > 0 && (() => {
                  const summaryTargets =
                    selectedKeys.size > 0
                      ? dispatchItems.filter((i) => selectedKeys.has(i.key))
                      : filteredItems;
                  const summaryText = summaryTargets
                    .slice(0, 25)
                    .map((it, idx) => {
                      const id = extractBuyerAutoIdentity(it.primaryPkg, it.buyerPackages);
                      return `${idx + 1}. ${id.buyerFullName} (${id.phoneDisplay}) — Pedido(s): ${id.ordersLabel}\n${getMessageForItem(it)}`;
                    })
                    .join('\n\n');
                  const summaryUrl = buildWhatsAppUrl(
                    customTargetValidation.normalizedPhone,
                    summaryText,
                    waLaunchMode
                  );
                  return (
                    <a
                      href={summaryUrl}
                      target={getWhatsAppLinkTarget(summaryUrl)}
                      rel="noopener noreferrer"
                      className="min-h-[32px] px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap"
                      title="Envia todas as mensagens reunidas para o número informado"
                    >
                      <Send className="w-3 h-3" />
                      <span>
                        Enviar Lista ({summaryTargets.length}) p/ este Número
                      </span>
                    </a>
                  );
                })()}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={
                    selectedKeys.size === filteredItems.length && filteredItems.length > 0
                      ? clearSelection
                      : selectAllFiltered
                  }
                  className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {selectedKeys.size === filteredItems.length && filteredItems.length > 0 ? (
                    <>
                      <CheckSquare className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Desmarcar Todos</span>
                    </>
                  ) : (
                    <>
                      <Square className="w-3.5 h-3.5 text-slate-400" />
                      <span>Selecionar Todos ({filteredItems.length})</span>
                    </>
                  )}
                </button>

                {unsentValidCount > 0 && (
                  <button
                    type="button"
                    onClick={selectAllUnsent}
                    className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-medium hover:bg-slate-100 cursor-pointer"
                  >
                    Selecionar Pendentes Válidos ({unsentValidCount})
                  </button>
                )}

                {selectedKeys.size > 0 && (
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="min-h-[34px] px-2 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-medium cursor-pointer"
                  >
                    Limpar ({selectedKeys.size})
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={handleCopySelectedMessages}
                disabled={dispatchItems.length === 0}
                className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                {copiedBatch ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Mensagens Copiadas!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>
                      {selectedKeys.size > 0
                        ? `Copiar Selecionadas (${selectedKeys.size})`
                        : 'Copiar Todas'}
                    </span>
                  </>
                )}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-800">
              {/* Primary Reliable Action: Guaranteed 1-Tap Queue (100% immune to browser popup blockers) */}
              <button
                type="button"
                onClick={() =>
                  startBulkDispatch(selectedKeys.size > 0 ? 'selected' : 'all', false, false)
                }
                disabled={dispatchItems.length === 0}
                className="flex-1 min-w-[240px] min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap shadow-xs"
              >
                <Send className="w-4 h-4" />
                <span>
                  {selectedKeys.size > 0
                    ? `Disparar Selecionados (${selectedKeys.size})`
                    : `Enviar para Todos (${
                        unsentValidCount > 0
                          ? unsentValidCount
                          : dispatchItems.filter((i) => isRedirectTargetActive || i.phoneValidation.isValid).length
                      })`}
                </span>
              </button>

              {/* Secondary Option: Simultaneous Multi-Tab Burst (PC browsers with pop-ups allowed) */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    startBulkDispatch(selectedKeys.size > 0 ? 'selected' : 'all', false, true)
                  }
                  disabled={dispatchItems.length === 0}
                  className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-white dark:hover:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                  title="Tenta abrir várias abas do WhatsApp ao mesmo tempo (requer pop-ups liberados no navegador)"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>
                    Abrir Lote (
                    {simultaneousBatchSize <= 0 ? 'Todos' : simultaneousBatchSize})
                  </span>
                </button>

                <select
                  aria-label="Quantidade por lote simultâneo"
                  value={simultaneousBatchSize}
                  onChange={(e) => setSimultaneousBatchSize(Number(e.target.value))}
                  className="min-h-[44px] px-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-800 dark:text-slate-200 cursor-pointer"
                  title="Quantas conversas abrir simultaneamente no modo lote"
                >
                  <option value={3}>3</option>
                  <option value={5}>5</option>
                  <option value={10}>10</option>
                  <option value={0}>Todos</option>
                </select>
              </div>

              {sentCount > 0 && (
                <button
                  type="button"
                  onClick={() => startBulkDispatch('all_force_reset', false, false)}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                  title="Reiniciar fila do 1º ao último cliente e disparar novamente"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>
                    Reenviar Todos (
                    {dispatchItems.filter((i) => isRedirectTargetActive || i.phoneValidation.isValid).length})
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* Active Sequential & Simultaneous Dispatch Runner Banner */}
          {batchQueueKeys.length > 0 && (
            <div className="mt-3 p-4 rounded-xl bg-emerald-950 text-white border-2 border-emerald-500 space-y-3 shadow-lg">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs sm:text-sm font-extrabold text-emerald-300 flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>
                    Fila de Envio no{' '}
                    {waLaunchMode === 'web' ? 'WhatsApp Web' : 'WhatsApp Instalado'} — Cliente{' '}
                    {Math.min(batchCursor + 1, batchQueueKeys.length)} de {batchQueueKeys.length}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setAutoAdvanceBatch((v) => !v)}
                    className="px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/20 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    {autoAdvanceBatch ? (
                      <>
                        <Pause className="w-3 h-3 text-emerald-400" />
                        <span>Auto-abrir ao voltar: ATIVO</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3 h-3 text-amber-400" />
                        <span>Auto-abrir ao voltar: PAUSADO</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAutoAdvanceBatch(false);
                      setBatchQueueKeys([]);
                      setBatchCursor(0);
                      setSimultaneousNotice('');
                    }}
                    className="p-1 rounded-md bg-white/10 hover:bg-white/20 text-slate-300 cursor-pointer"
                    aria-label="Fechar fila de disparo"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {simultaneousNotice && (
                <div className="px-3 py-2 rounded-lg bg-emerald-900/80 border border-emerald-500/60 text-[11px] text-emerald-100 leading-relaxed">
                  {simultaneousNotice}
                </div>
              )}

              {batchSkippedNoWhatsAppCount > 0 && (
                <div className="px-2.5 py-1.5 rounded-lg bg-rose-950/90 border border-rose-700 text-[11px] text-rose-200 flex items-center gap-1.5">
                  <PhoneOff className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  <span>
                    {batchSkippedNoWhatsAppCount} contato(s) sem número de telefone foram separados na aba <strong>Não Enviadas</strong>.
                  </span>
                </div>
              )}

              {activeBatchItem && (() => {
                const activeWaUrl = buildWhatsAppUrl(
                  getEffectiveTargetPhone(activeBatchItem.primaryPkg.phone),
                  getMessageForItem(activeBatchItem),
                  waLaunchMode
                );
                return (
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-white/10 p-3 rounded-xl border border-emerald-700/60">
                    <div className="text-xs text-slate-100">
                      <span className="text-emerald-300 font-bold">
                        Último Acionado (#{batchCursor + 1}):
                      </span>{' '}
                      <strong>
                        {
                          extractBuyerAutoIdentity(
                            activeBatchItem.primaryPkg,
                            activeBatchItem.buyerPackages
                          ).buyerFullName
                        }
                      </strong>{' '}
                      ({formatPhoneDisplay(activeBatchItem.primaryPkg.phone)})
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={activeWaUrl}
                        target={getWhatsAppLinkTarget(activeWaUrl)}
                        rel="noopener noreferrer"
                        onClick={() => {
                          lastTriggeredTimeRef.current = Date.now();
                          leftAppForWhatsAppRef.current = false;
                          markGroupSent(activeBatchItem.buyerPackages);
                        }}
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Smartphone className="w-3.5 h-3.5" />
                        <span>Reabrir #{batchCursor + 1} no WhatsApp</span>
                      </a>

                      <button
                        type="button"
                        onClick={() => {
                          markGroupNoWhatsApp(
                            activeBatchItem.buyerPackages,
                            'WhatsApp inexistente (o aplicativo WhatsApp informou que este número não possui conta)'
                          );
                          if (nextBatchItem) {
                            const nextIdx = batchCursor + 1;
                            setBatchCursor(nextIdx);
                            triggerWhatsAppForItem(nextBatchItem, true);
                          }
                        }}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        title="Toque aqui se o WhatsApp avisou que o número não tem conta no WhatsApp"
                      >
                        <PhoneOff className="w-3 h-3" />
                        <span>Deu Sem WhatsApp (Pular)</span>
                      </button>
                    </div>
                  </div>
                );
              })()}

              {nextBatchItem ? (() => {
                const nextIdx = batchCursor + 1;
                const nextWaUrl = buildWhatsAppUrl(
                  getEffectiveTargetPhone(nextBatchItem.primaryPkg.phone),
                  getMessageForItem(nextBatchItem),
                  waLaunchMode
                );
                const remainingKeys = batchQueueKeys.slice(nextIdx);
                const nextBurstLen =
                  simultaneousBatchSize <= 0
                    ? remainingKeys.length
                    : Math.min(simultaneousBatchSize, remainingKeys.length);
                const nextBurstItems = remainingKeys
                  .slice(0, nextBurstLen)
                  .map((k) => dispatchItems.find((i) => i.key === k))
                  .filter((x): x is AutoBuyerDispatchItem => Boolean(x));

                return (
                  <div className="p-3 rounded-xl bg-emerald-900/60 border border-emerald-500/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="text-xs text-emerald-100">
                      <div>
                        Próximo da fila (<strong>#{nextIdx + 1} de {batchQueueKeys.length}</strong>):{' '}
                        <strong className="text-white text-sm">
                          {
                            extractBuyerAutoIdentity(
                              nextBatchItem.primaryPkg,
                              nextBatchItem.buyerPackages
                            ).buyerFullName
                          }
                        </strong>{' '}
                        ({formatPhoneDisplay(nextBatchItem.primaryPkg.phone)})
                      </div>
                      <div className="text-[11px] text-emerald-300 mt-0.5">
                        Use o botão verde para abrir o próximo cliente garantido (1 toque) ou dispare o próximo lote simultâneo:
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {nextBurstItems.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            launchSimultaneousBurst(nextBurstItems, nextIdx, batchQueueKeys.length)
                          }
                          className="min-h-[44px] px-3.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>
                            Próximo Lote (#{nextIdx + 1}–#{nextIdx + nextBurstItems.length})
                          </span>
                        </button>
                      )}
                      <a
                        href={nextWaUrl}
                        target={getWhatsAppLinkTarget(nextWaUrl)}
                        rel="noopener noreferrer"
                        onClick={() => {
                          setBatchCursor(nextIdx);
                          lastTriggeredTimeRef.current = Date.now();
                          leftAppForWhatsAppRef.current = false;
                          markGroupSent(nextBatchItem.buyerPackages);
                        }}
                        className="min-h-[44px] px-4 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                      >
                        <Smartphone className="w-4 h-4" />
                        <span>
                          Enviar Próximo (#{nextIdx + 1} de {batchQueueKeys.length})
                        </span>
                        <ChevronRight className="w-4 h-4" />
                      </a>
                    </div>
                  </div>
                );
              })() : (
                <div className="p-2.5 rounded-lg bg-emerald-900/50 border border-emerald-600 text-xs font-extrabold text-emerald-200 flex items-center justify-between gap-2">
                  <span>
                    ✓ Todos os {batchQueueKeys.length} clientes da fila foram acionados no WhatsApp!
                  </span>
                  <button
                    type="button"
                    onClick={() => startBulkDispatch('all_force_reset', false, false)}
                    className="px-2.5 py-1 rounded bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold cursor-pointer"
                  >
                    Reiniciar Fila do #1
                  </button>
                </div>
              )}

              {/* Interactive Numbered Queue Links (Real <a> links so browser NEVER blocks opening any customer #1..#N!) */}
              <div className="pt-1 space-y-1.5">
                <div className="text-[11px] font-bold text-emerald-300">
                  Todos os clientes na fila (toque em qualquer cliente para abrir direto no WhatsApp):
                </div>
                <div className="flex flex-wrap items-center gap-1.5 max-h-32 overflow-y-auto pr-1">
                  {batchQueueKeys.map((qKey, idx) => {
                    const qItem = dispatchItemByKey.get(qKey);
                    if (!qItem) return null;
                    const qName = qItem.identity.buyerFirstName;
                    const qUrl = buildWhatsAppUrl(
                      getEffectiveTargetPhone(qItem.primaryPkg.phone),
                      getMessageForItem(qItem),
                      waLaunchMode
                    );
                    const isCurrent = idx === batchCursor;
                    const isDone = qItem.allSent;
                    return (
                      <a
                        key={qKey}
                        href={qUrl}
                        target={getWhatsAppLinkTarget(qUrl)}
                        rel="noopener noreferrer"
                        onClick={() => {
                          setBatchCursor(idx);
                          lastTriggeredTimeRef.current = Date.now();
                          leftAppForWhatsAppRef.current = false;
                          markGroupSent(qItem.buyerPackages);
                        }}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                          isCurrent
                            ? 'bg-emerald-400 text-slate-950 ring-2 ring-white'
                            : isDone
                            ? 'bg-emerald-800/80 text-emerald-200 hover:bg-emerald-700'
                            : 'bg-white/10 text-slate-200 hover:bg-white/20'
                        }`}
                      >
                        <span>
                          {isDone ? '✓' : isCurrent ? '▶' : '•'} #{idx + 1} {qName}
                        </span>
                      </a>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Client List with Checkboxes (Paginated for instant rendering even with 200+ contacts) */}
          <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800 overflow-y-auto max-h-[680px]">
            {filteredItems.slice(0, visibleCardsCount).map((item) => {
              const {
                key,
                primaryPkg,
                buyerPackages,
                identity,
                stopNumber,
                etaTime,
                allSent,
                lastSentAt,
                isNoWhatsApp,
                noWhatsAppReason,
              } = item;
              const isSelected = selectedKeys.has(key);
              const finalMsg = getMessageForItem(item);
              const effectivePhoneForItem = getEffectiveTargetPhone(primaryPkg.phone);
              const waUrl = buildWhatsAppUrl(effectivePhoneForItem, finalMsg, waLaunchMode);
              const smsUrl = buildSmsFallbackUrl(effectivePhoneForItem, finalMsg);
              const isEditingPhone = editingPhoneKey === key;
              const isEditingMsg = editingMsgKey === key;
              const hasMultipleOrders = identity.orderNumbers.length > 1;

              return (
                <div
                  key={key}
                  className={`py-4 px-2.5 -mx-2 rounded-xl transition-colors space-y-2.5 ${
                    isNoWhatsApp
                      ? 'bg-rose-50/60 dark:bg-rose-950/20 border-l-4 border-rose-500 pl-3'
                      : isSelected
                      ? 'bg-blue-50/50 dark:bg-blue-950/25'
                      : ''
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      {/* Client selection checkbox */}
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectKey(key)}
                        aria-label={`Selecionar ${identity.buyerFullName}`}
                        className="mt-1 w-4 h-4 rounded accent-blue-600 cursor-pointer shrink-0"
                      />

                      <div className="min-w-0 flex-1">
                        {/* Auto-identified order(s) + buyer name side-by-side header */}
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                          <span className="font-mono text-xs font-bold text-blue-700 dark:text-blue-400 tabular-nums">
                            #{stopNumber}
                          </span>
                          <span
                            className={`text-xs font-mono font-bold tabular-nums ${
                              hasMultipleOrders
                                ? 'px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-800'
                                : 'px-2 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800'
                            }`}
                          >
                            {hasMultipleOrders
                              ? `${identity.orderNumbers.length} Pedidos: ${identity.ordersLabel}`
                              : `Pedido: ${identity.ordersLabel}`}
                          </span>
                          <span className="font-bold text-slate-900 dark:text-white">
                            — Cliente: {identity.buyerFullName}
                          </span>

                          {isNoWhatsApp && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 text-white text-[11px] font-bold">
                              <PhoneOff className="w-3 h-3" />
                              <span>Não Enviada: WhatsApp Inexistente</span>
                            </span>
                          )}
                        </div>

                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2">
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            {identity.streetName}
                            {identity.number && !/^s\/?n$/i.test(identity.number)
                              ? `, nº ${identity.number}`
                              : ''}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {identity.packageCount}{' '}
                            {identity.packageCount > 1 ? 'pacotes' : 'pacote'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">ETA {etaTime || '--:--'}</span>
                        </div>

                        {isNoWhatsApp && (
                          <div className="mt-1 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>{noWhatsAppReason}</span>
                          </div>
                        )}

                        {/* Contact Data Editor Row (Order Number, Name, Address, and Phone synced with Active Route, Spreadsheet & Message) */}
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                          {isEditingPhone ? (
                            <div className="w-full p-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 space-y-2">
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                                <div>
                                  <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-0.5">
                                    Nº do Pedido (Associar Pedido em Rota)
                                  </label>
                                  <div className="flex flex-col gap-1">
                                    <input
                                      type="text"
                                      value={orderDraft}
                                      onChange={(e) => handleOrderDraftChange(e.target.value)}
                                      placeholder="Ex: BR264891..."
                                      className="w-full px-2 py-1 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                                    />
                                    <select
                                      value=""
                                      onChange={(e) => {
                                        if (e.target.value) {
                                          handleOrderDraftChange(e.target.value, true);
                                        }
                                      }}
                                      className="w-full px-1.5 py-1 text-[11px] rounded border border-blue-300 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/60 text-blue-900 dark:text-blue-200"
                                    >
                                      <option value="">Selecionar pedido da rota para puxar nome e código...</option>
                                      {routeOrdersPool.map((rp, idx) => (
                                        <option key={rp.id} value={rp.orderNumber}>
                                          Parada #{idx + 1} · {rp.orderNumber} — {rp.buyerName} ({rp.street}, {rp.number})
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-0.5">
                                    Nome do Cliente (atualizado pelo pedido)
                                  </label>
                                  <input
                                    type="text"
                                    value={nameDraft}
                                    onChange={(e) => setNameDraft(e.target.value)}
                                    placeholder="Nome do comprador"
                                    className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-0.5">
                                    Endereço (Rua, Nº)
                                  </label>
                                  <input
                                    type="text"
                                    value={addressDraft}
                                    onChange={(e) => setAddressDraft(e.target.value)}
                                    placeholder="Rua Exemplo, 123"
                                    className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-0.5">
                                    Telefone / WhatsApp
                                  </label>
                                  <input
                                    type="tel"
                                    value={phoneDraft}
                                    onChange={(e) => setPhoneDraft(e.target.value)}
                                    placeholder="11999999999"
                                    className="w-full px-2 py-1 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                                  />
                                </div>
                              </div>
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEditingPhoneKey(null)}
                                  className="px-2.5 py-1 rounded text-xs text-slate-600 dark:text-slate-300 cursor-pointer"
                                >
                                  Cancelar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    updateGroupPhone(
                                      buyerPackages,
                                      phoneDraft,
                                      nameDraft,
                                      addressDraft,
                                      orderDraft
                                    );
                                    setCustomMessages((prev) => {
                                      const next = { ...prev };
                                      delete next[key];
                                      return next;
                                    });
                                    setEditingPhoneKey(null);
                                  }}
                                  className="px-3 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
                                >
                                  Associar Pedido, Salvar Nome e Atualizar Mensagem
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <span
                                className={`font-mono tabular-nums ${
                                  isNoWhatsApp
                                    ? 'text-rose-700 dark:text-rose-300 font-bold line-through'
                                    : 'text-slate-700 dark:text-slate-300'
                                }`}
                              >
                                {formatPhoneDisplay(primaryPkg.phone)}
                              </span>

                              {/* Lightweight shared-datalist order linker (zero duplicated DOM <option> nodes per card) */}
                              <div className="inline-flex items-center gap-1">
                                <Link2 className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                <input
                                  type="text"
                                  list="wa-route-orders-datalist"
                                  defaultValue=""
                                  onChange={(e) => {
                                    const val = e.target.value.trim();
                                    if (!val) return;
                                    const matched = routeOrdersPool.find(
                                      (rp) => rp.orderNumber.toLowerCase() === val.toLowerCase()
                                    );
                                    if (matched) {
                                      associateCustomerCodeWithPhoneRow(
                                        buyerPackages.map((p) => p.id),
                                        matched.orderNumber
                                      );
                                      e.target.value = '';
                                    }
                                  }}
                                  placeholder="Vincular pedido da rota..."
                                  className="w-44 px-2 py-0.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-slate-800 text-[11px] font-semibold text-slate-900 dark:text-white"
                                  title="Digite ou escolha o código do pedido em rota para vincular Nome e Endereço"
                                />
                              </div>

                              <button
                                type="button"
                                onClick={() => {
                                  setEditingPhoneKey(key);
                                  setPhoneDraft(primaryPkg.phone);
                                  setNameDraft(identity.buyerFullName);
                                  setAddressDraft(`${identity.streetName}, ${identity.number}`);
                                  setOrderDraft(primaryPkg.orderNumber);
                                }}
                                className="text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                                <span>Editar Nome, Endereço e Nº</span>
                              </button>

                              {!isNoWhatsApp ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    markGroupNoWhatsApp(
                                      buyerPackages,
                                      'WhatsApp inexistente (marcado pelo entregador: número sem conta no WhatsApp)'
                                    )
                                  }
                                  className="text-rose-600 dark:text-rose-400 hover:underline inline-flex items-center gap-1 cursor-pointer ml-1"
                                  title="Marcar que este número não tem WhatsApp"
                                >
                                  <PhoneOff className="w-3 h-3" />
                                  <span>Marcar WhatsApp Inexistente</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => clearGroupNoWhatsApp(buyerPackages)}
                                  className="text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-1 cursor-pointer ml-1"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  <span>Desfazer alerta</span>
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Send WhatsApp / SMS Fallback & Copy buttons */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopy(key, finalMsg)}
                        className="min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                        title="Copiar mensagem automática"
                      >
                        {copiedKey === key ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Copiado</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copiar</span>
                          </>
                        )}
                      </button>

                      {isNoWhatsApp && primaryPkg.phone.replace(/\D/g, '').length >= 8 && (
                        <a
                          href={smsUrl}
                          className="min-h-[40px] px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                          title="Enviar mensagem por SMS já que o WhatsApp não existe"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          <span>Enviar SMS</span>
                        </a>
                      )}

                      <a
                        href={waUrl}
                        target={getWhatsAppLinkTarget(waUrl)}
                        rel="noopener noreferrer"
                        onClick={(e) => {
                          if (!isRedirectTargetActive && !item.phoneValidation.isValid) {
                            e.preventDefault();
                            markGroupNoWhatsApp(buyerPackages, item.phoneValidation.reason);
                            return;
                          }
                          lastTriggeredTimeRef.current = Date.now();
                          leftAppForWhatsAppRef.current = false;
                          markGroupSent(buyerPackages);
                        }}
                        className={`min-h-[40px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                          isNoWhatsApp && !isRedirectTargetActive
                            ? 'bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-200 border border-rose-300 dark:border-rose-800'
                            : allSent
                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                            : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                        }`}
                      >
                        {isNoWhatsApp && !isRedirectTargetActive ? (
                          <>
                            <PhoneOff className="w-3.5 h-3.5" />
                            <span>Sem WhatsApp</span>
                          </>
                        ) : allSent ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Reenviar ({lastSentAt})</span>
                          </>
                        ) : (
                          <>
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>
                              {waLaunchMode === 'web'
                                ? 'Enviar WhatsApp Web'
                                : 'Enviar no WhatsApp (App)'}
                            </span>
                          </>
                        )}
                      </a>
                    </div>
                  </div>

                  {/* Visible Auto-Generated Message Preview with Order + Customer Name header directly above the message */}
                  <div
                    className={`rounded-lg p-2.5 border ${
                      isNoWhatsApp
                        ? 'bg-white dark:bg-slate-900 border-rose-200 dark:border-rose-800/80'
                        : 'bg-slate-50 dark:bg-slate-950/80 border-slate-200/80 dark:border-slate-800'
                    }`}
                  >
                    {/* Header bar directly above the message that will be sent: Order Number + Customer Name side by side */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-2 border-b border-slate-200/80 dark:border-slate-800 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5 font-bold">
                        <span className="font-mono text-blue-700 dark:text-blue-400 tabular-nums">
                          {hasMultipleOrders
                            ? `Pedidos: ${identity.ordersLabel}`
                            : `Pedido: ${identity.ordersLabel}`}
                        </span>
                        <span className="text-slate-400">—</span>
                        <span className="text-slate-900 dark:text-white">
                          Cliente: <strong className="text-emerald-700 dark:text-emerald-400">{identity.buyerFullName}</strong>
                        </span>
                      </div>

                      {isNoWhatsApp ? (
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                          Mensagem não enviada (WhatsApp inexistente)
                        </span>
                      ) : (
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                          Mensagem que será enviada
                        </span>
                      )}
                    </div>

                    {isEditingMsg ? (
                      <div className="space-y-2">
                        <textarea
                          rows={3}
                          value={finalMsg}
                          onChange={(e) =>
                            setCustomMessages((prev) => ({
                              ...prev,
                              [key]: e.target.value,
                            }))
                          }
                          className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-2 text-xs text-slate-900 dark:text-white leading-relaxed"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setCustomMessages((prev) => {
                                const next = { ...prev };
                                delete next[key];
                                return next;
                              });
                              setEditingMsgKey(null);
                            }}
                            className="text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                          >
                            Voltar ao automático
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingMsgKey(null)}
                            className="px-2.5 py-1 rounded bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-[11px] font-semibold cursor-pointer"
                          >
                            Concluir edição
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line">
                          {finalMsg}
                        </p>
                        <button
                          type="button"
                          onClick={() => setEditingMsgKey(key)}
                          className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline shrink-0 cursor-pointer"
                        >
                          Ajustar
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {filteredItems.length > visibleCardsCount && (
              <div className="py-4 flex justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleCardsCount((c) => c + 25)}
                  className="min-h-[40px] px-4 py-2 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-xs font-extrabold hover:bg-emerald-100 cursor-pointer"
                >
                  Mostrar mais contatos (+25 · exibindo {visibleCardsCount} de {filteredItems.length})
                </button>
              </div>
            )}

            {filteredItems.length === 0 && (
              <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                {filter === 'no_whatsapp'
                  ? 'Nenhuma mensagem com WhatsApp inexistente no momento.'
                  : 'Nenhum comprador neste filtro. Anexe uma planilha de contatos acima para gerar as mensagens.'}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
