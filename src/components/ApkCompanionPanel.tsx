import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Smartphone,
  Upload,
  Download,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RefreshCw,
  ExternalLink,
  Copy,
  Check,
  PackagePlus,
  Link2,
  Play,
  Pause,
  FileSpreadsheet,
  Plus,
  Trash2,
  Edit3,
  X,
  ClipboardPaste,
} from 'lucide-react';
import { DeliveryPackage } from '../types/logistics';
import {
  cleanPhone,
  downloadBuyersAndAddressesXlsx,
  extractPhonesAndSyncWithRoute,
  findMatchingRoutePackage,
  formatPhoneDisplay,
  isValidCustomerName,
  parseBrazilianAddressString,
  parseContactsSpreadsheetForWhatsApp,
} from '../utils/spreadsheetParser';
import { downloadServerApkOrPortableApp } from '../utils/portableAppDownloader';

interface ApkMetadata {
  hasFile: boolean;
  fileName: string;
  sizeBytes: number;
  uploadedAt: string;
  packageName: string;
  launcherActivity?: string;
  externalUrl: string;
}

interface RawApkOrder {
  orderNumber?: string;
  code?: string;
  id?: string;
  buyerName?: string;
  name?: string;
  recipient?: string;
  phone?: string;
  whatsapp?: string;
  street?: string;
  address?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  cep?: string;
  notes?: string;
  lat?: number;
  lng?: number;
}

interface ApkCompanionPanelProps {
  existingPackages: DeliveryPackage[];
  onImportPackages: (packages: DeliveryPackage[], replaceExisting: boolean) => void;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const sub = bytes.subarray(i, i + step);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

/**
 * Extracts Order Number (BR/SPX/ML/LG), Buyer Name, Phone (DDD + 8/9 digits),
 * and Street/Address/CEP from raw screen text pasted or captured in the APK workspace.
 */
function parseOrderTextBlock(rawText: string, baseIdx: number): RawApkOrder[] {
  const blocks = rawText
    .split(/\n\s*\n|^---+$/m)
    .map((b) => b.trim())
    .filter(Boolean);

  const chunks = blocks.length > 1 ? blocks : [rawText.trim()];
  const parsedList: RawApkOrder[] = [];

  chunks.forEach((chunk, cIdx) => {
    const lines = chunk
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    // If every single line looks like a separate "Order | Name | Phone | Address" row, parse line-by-line
    const pipeOrSemiRows = lines.filter((l) => /[;|\t]/.test(l));
    if (pipeOrSemiRows.length === lines.length && lines.length > 1) {
      lines.forEach((line, lIdx) => {
        const parts = line.split(/[;|\t]+/).map((s) => s.trim()).filter(Boolean);
        let orderNumber = '';
        let phone = '';
        let address = '';
        let buyerName = '';

        for (const p of parts) {
          if (!orderNumber && /\b(BR\d{6,}[A-Z0-9]*|SPX[A-Z0-9]{5,}|ML\d{6,}|LG\d{6,})\b/i.test(p)) {
            orderNumber = p.match(/\b(BR\d{6,}[A-Z0-9]*|SPX[A-Z0-9]{5,}|ML\d{6,}|LG\d{6,})\b/i)?.[1] || p;
          } else if (!phone && /(?:\+?55\s*)?\(?([1-9]{2})\)?\s*(9?\d{4})[-.\s]?(\d{4})\b/.test(p)) {
            phone = cleanPhone(p);
          } else if (
            !address &&
            (/\b(rua|av\.?|avenida|alameda|travessa|estrada|rodovia|praça|praca)\b/i.test(p) ||
              /\d{5}-?\d{3}/.test(p) ||
              p.includes(','))
          ) {
            address = p;
          } else if (!buyerName && /[A-Za-zÀ-ÿ]{2,}/.test(p)) {
            buyerName = p;
          }
        }

        if (buyerName || phone || address || orderNumber) {
          parsedList.push({
            orderNumber: orderNumber || `BR268940${baseIdx + lIdx + 1}`,
            buyerName: buyerName || `Cliente #${baseIdx + lIdx + 1}`,
            phone,
            address: address || 'Endereço da Planilha',
          });
        }
      });
      return;
    }

    let orderNumber = '';
    let phone = '';
    let address = '';
    let buyerName = '';

    for (const line of lines) {
      const ordMatch = line.match(/\b(BR\d{6,}[A-Z0-9]*|SPX[A-Z0-9]{5,}|ML[B]?\d{6,}|LG\d{6,})\b/i);
      if (ordMatch && !orderNumber) {
        orderNumber = ordMatch[1].toUpperCase();
      }

      const phoneMatch = line.match(/(?:\+?55\s*)?\(?([1-9]{2})\)?\s*(9?\d{4})[-.\s]?(\d{4})\b/);
      if (phoneMatch && !phone) {
        phone = cleanPhone(phoneMatch[0]);
      }

      if (
        !address &&
        (/\b(rua|av\.?|avenida|alameda|travessa|estrada|rodovia|praça|praca)\b/i.test(line) ||
          /\bcep\s*:?\s*\d{5}-?\d{3}\b/i.test(line))
      ) {
        address = line.replace(/^(endereço|endereco|destination address)\s*:\s*/i, '').trim();
      }
    }

    for (const line of lines) {
      if (orderNumber && line.includes(orderNumber) && line.length < orderNumber.length + 6) continue;
      if (address && line.includes(address)) continue;
      const stripped = line
        .replace(/^(comprador|cliente|destinatário|destinatario|nome|buyer name)\s*:\s*/i, '')
        .trim();
      if (
        stripped.length >= 3 &&
        stripped.length <= 60 &&
        /[A-Za-zÀ-ÿ]{2,}/.test(stripped) &&
        !/\b(rua|av\.?|avenida|alameda|travessa|estrada|cep|pedido|rastreio)\b/i.test(stripped) &&
        !/^\d+$/.test(stripped.replace(/[\s()-+]/g, ''))
      ) {
        buyerName = stripped;
        break;
      }
    }

    if (buyerName || phone || address || orderNumber) {
      parsedList.push({
        orderNumber: orderNumber || `BR268940${baseIdx + cIdx + 1}`,
        buyerName: buyerName || `Cliente #${baseIdx + cIdx + 1}`,
        phone,
        address: address || 'Endereço da Planilha',
      });
    }
  });

  return parsedList;
}

export const ApkCompanionPanel: React.FC<ApkCompanionPanelProps> = ({
  existingPackages,
  onImportPackages,
}) => {
  const apkFileInputRef = useRef<HTMLInputElement>(null);
  const apkJsonInputRef = useRef<HTMLInputElement>(null);

  const [meta, setMeta] = useState<ApkMetadata>({
    hasFile: false,
    fileName: 'RotaVoz-Excel-v3.0.apk',
    sizeBytes: 0,
    uploadedAt: '',
    packageName: '',
    launcherActivity: '',
    externalUrl: '',
  });
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [uploadingApk, setUploadingApk] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isDraggingApk, setIsDraggingApk] = useState(false);

  const [packageNameInput, setPackageNameInput] = useState('');
  const [externalUrlInput, setExternalUrlInput] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  const [pendingApkOrdersCount, setPendingApkOrdersCount] = useState(0);
  const [syncingOrders, setSyncingOrders] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'idle' | 'success' | 'error';
    text: string;
  }>({ type: 'idle', text: '' });

  // Interactive Embedded APK Runner state ("Abrir APK Aqui no App")
  const [apkWorkspaceOpen, setApkWorkspaceOpen] = useState(true);
  const [apkBubbleRecording, setApkBubbleRecording] = useState(true);
  const [apkBubbleExpanded, setApkBubbleExpanded] = useState(false);
  const [apkPasteText, setApkPasteText] = useState('');
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState({
    orderNumber: '',
    buyerName: '',
    phone: '',
    address: '',
  });
  const [newRowDraft, setNewRowDraft] = useState({
    orderNumber: '',
    buyerName: '',
    phone: '',
    address: '',
  });
  const [showAddRowForm, setShowAddRowForm] = useState(false);

  const fetchApkInfo = useCallback(async () => {
    try {
      const [infoResp, ordersResp] = await Promise.all([
        fetch('/api/apk/info'),
        fetch('/api/apk/orders'),
      ]);
      if (infoResp.ok) {
        const data = (await infoResp.json()) as ApkMetadata;
        setMeta(data);
        setPackageNameInput(
          data.packageName && data.packageName !== 'com.apoioentregador.flutuante'
            ? data.packageName
            : ''
        );
        setExternalUrlInput(data.externalUrl || '');
      }
      if (ordersResp.ok) {
        const ordersData = (await ordersResp.json()) as { orders?: RawApkOrder[] };
        setPendingApkOrdersCount(Array.isArray(ordersData.orders) ? ordersData.orders.length : 0);
      }
    } catch {
      // ignore offline
    } finally {
      setLoadingMeta(false);
    }
  }, []);

  useEffect(() => {
    fetchApkInfo();
  }, [fetchApkInfo]);

  const formatBytes = (bytes: number): string => {
    if (!bytes || bytes <= 0) return '0 MB';
    const mb = bytes / (1024 * 1024);
    return mb >= 1 ? `${mb.toFixed(2)} MB` : `${(bytes / 1024).toFixed(0)} KB`;
  };

  // Chunked JSON upload (~900 KB per chunk) so large APKs never fail in reverse proxies
  const handleUploadApkFile = async (file: File) => {
    setUploadingApk(true);
    setUploadProgress(2);
    setStatusMessage({ type: 'idle', text: '' });

    try {
      const headerSlice = await file.slice(0, 4).arrayBuffer();
      const headerView = new Uint8Array(headerSlice);
      const isZipMagic =
        headerView.length >= 4 &&
        headerView[0] === 0x50 &&
        headerView[1] === 0x4b &&
        headerView[2] === 0x03 &&
        headerView[3] === 0x04;

      if (!isZipMagic && !file.name.toLowerCase().endsWith('.apk')) {
        throw new Error(
          'O arquivo selecionado não parece ser um instalador Android (.apk). Selecione o arquivo .apk compilado.'
        );
      }

      const CHUNK_SIZE = 900 * 1024;
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      const uploadId = `apk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const safeFileName = file.name.toLowerCase().endsWith('.apk')
        ? file.name
        : `${file.name || 'apoio-entregador-flutuante'}.apk`;

      let finalMeta: ApkMetadata | null = null;

      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        const start = chunkIndex * CHUNK_SIZE;
        const end = Math.min(file.size, start + CHUNK_SIZE);
        const buffer = await file.slice(start, end).arrayBuffer();
        const chunkBase64 = arrayBufferToBase64(buffer);

        const resp = await fetch('/api/apk/upload-chunk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uploadId,
            fileName: safeFileName,
            chunkIndex,
            totalChunks,
            chunkBase64,
            packageName: packageNameInput.trim(),
          }),
        });

        const payload = (await resp.json()) as {
          ok?: boolean;
          partial?: boolean;
          meta?: ApkMetadata;
          error?: string;
        };

        if (!resp.ok || !payload.ok) {
          throw new Error(payload.error || `Falha no envio (bloco ${chunkIndex + 1}/${totalChunks}).`);
        }

        const pct = Math.min(99, Math.round(((chunkIndex + 1) / totalChunks) * 100));
        setUploadProgress(pct);

        if (payload.meta) {
          finalMeta = payload.meta;
        }
      }

      if (finalMeta) {
        setMeta(finalMeta);
        if (finalMeta.packageName) {
          setPackageNameInput(finalMeta.packageName);
        }
        setApkWorkspaceOpen(true);
        setStatusMessage({
          type: 'success',
          text: `APK "${finalMeta.fileName}" (${formatBytes(finalMeta.sizeBytes)}) vinculada e aberta no painel abaixo!`,
        });
      }
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao vincular arquivo .apk.',
      });
    } finally {
      setUploadingApk(false);
      setUploadProgress(0);
      if (apkFileInputRef.current) apkFileInputRef.current.value = '';
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setStatusMessage({ type: 'idle', text: '' });
    try {
      const resp = await fetch('/api/apk/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packageName: packageNameInput.trim(),
          externalUrl: externalUrlInput.trim(),
        }),
      });
      const data = (await resp.json()) as { meta?: ApkMetadata; error?: string };
      if (!resp.ok || !data.meta) {
        throw new Error(data.error || 'Erro ao vincular link da APK.');
      }
      setMeta(data.meta);
      setExternalUrlInput(data.meta.externalUrl || '');
      setApkWorkspaceOpen(true);
      setStatusMessage({
        type: 'success',
        text: data.meta.externalUrl
          ? 'Link de download da APK vinculado com sucesso!'
          : 'Configurações da APK salvas com sucesso.',
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao salvar configuração.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const downloadHref = meta.hasFile
    ? `/api/apk/download/${encodeURIComponent(meta.fileName || 'RotaVoz-Excel-v3.0.apk')}`
    : meta.externalUrl || '/api/apk/download';

  const resolvedPkg = (packageNameInput.trim() || meta.packageName || '').trim();
  const fullDownloadUrl =
    typeof window !== 'undefined'
      ? meta.hasFile
        ? `${window.location.origin}${downloadHref}`
        : meta.externalUrl || `${window.location.origin}/api/apk/download`
      : downloadHref;

  const androidIntentHref =
    resolvedPkg && resolvedPkg !== 'com.apoioentregador.flutuante'
      ? `intent://launch#Intent;package=${encodeURIComponent(
          resolvedPkg
        )};S.browser_fallback_url=${encodeURIComponent(fullDownloadUrl)};end`
      : fullDownloadUrl;

  const convertRawOrdersToPackages = (rawList: RawApkOrder[]): DeliveryPackage[] => {
    const baseLat = existingPackages[0]?.lat ?? -23.564;
    const baseLng = existingPackages[0]?.lng ?? -46.685;
    const alreadyMatchedIds = new Set<string>();

    return rawList
      .map((item, idx): DeliveryPackage | null => {
        const rawOrder = String(item.orderNumber || item.code || item.id || '').trim();
        const rawStreet = String(item.street || item.address || '').trim();
        const rawBuyer = String(item.buyerName || item.name || item.recipient || '').trim();
        const rawPhone = cleanPhone(String(item.phone || item.whatsapp || ''));

        if (!rawStreet && !rawBuyer && !rawPhone && !rawOrder) return null;

        const parsedAddr = rawStreet
          ? parseBrazilianAddressString(rawStreet)
          : { street: '', number: '', complement: '', neighborhood: '', city: '', cep: '' };

        const allowPositional = !rawOrder && !rawBuyer && !parsedAddr.street && Boolean(rawPhone);
        const matchedRoutePkg = findMatchingRoutePackage(
          existingPackages,
          {
            orderNumber: rawOrder,
            buyerName: rawBuyer,
            street: parsedAddr.street,
            number: String(item.number || parsedAddr.number || '').trim(),
            fallbackIndex: idx,
          },
          allowPositional,
          alreadyMatchedIds
        );

        if (matchedRoutePkg) {
          alreadyMatchedIds.add(matchedRoutePkg.id);
        }

        const routeHasValidName =
          matchedRoutePkg && isValidCustomerName(matchedRoutePkg.buyerName);
        const incomingHasValidName = isValidCustomerName(rawBuyer);

        // When extracting phones/orders, update customer name according to the order in route
        const finalBuyerName =
          routeHasValidName && matchedRoutePkg
            ? incomingHasValidName && rawBuyer.length > matchedRoutePkg.buyerName.length
              ? rawBuyer
              : matchedRoutePkg.buyerName
            : incomingHasValidName
            ? rawBuyer
            : matchedRoutePkg?.buyerName || `Cliente #${idx + 1}`;

        const finalOrderNumber =
          (rawOrder && !/^\d{1,3}$/.test(rawOrder) ? rawOrder : '') ||
          matchedRoutePkg?.orderNumber ||
          rawOrder ||
          `BR${Date.now().toString().slice(-8)}${idx}`;

        const street =
          parsedAddr.street ||
          matchedRoutePkg?.street ||
          rawStreet ||
          'Endereço capturado via APK';
        const number =
          String(item.number || '').trim() ||
          (parsedAddr.number && parsedAddr.number !== 'S/N' ? parsedAddr.number : '') ||
          matchedRoutePkg?.number ||
          'S/N';

        return {
          id: matchedRoutePkg?.id || `pkg-apk-${Date.now()}-${idx}`,
          orderNumber: finalOrderNumber,
          buyerName: finalBuyerName,
          phone: rawPhone || matchedRoutePkg?.phone || '',
          street,
          number,
          complement:
            String(item.complement || parsedAddr.complement || '').trim() ||
            matchedRoutePkg?.complement ||
            '',
          neighborhood:
            String(item.neighborhood || parsedAddr.neighborhood || '').trim() ||
            matchedRoutePkg?.neighborhood ||
            '',
          city:
            String(item.city || parsedAddr.city || '').trim() ||
            matchedRoutePkg?.city ||
            '',
          cep:
            String(item.cep || parsedAddr.cep || '').trim() ||
            matchedRoutePkg?.cep ||
            '',
          lat:
            typeof item.lat === 'number' && Number.isFinite(item.lat)
              ? item.lat
              : matchedRoutePkg?.lat ?? baseLat + ((idx % 9) - 4) * 0.0022,
          lng:
            typeof item.lng === 'number' && Number.isFinite(item.lng)
              ? item.lng
              : matchedRoutePkg?.lng ?? baseLng + ((idx % 7) - 3) * 0.0022,
          platform: matchedRoutePkg?.platform || 'Shopee',
          status: matchedRoutePkg?.status || 'pending',
          vehicleZone: matchedRoutePkg?.vehicleZone || 'unassigned',
          notes: item.notes ? String(item.notes).trim() : matchedRoutePkg?.notes,
        };
      })
      .filter((x): x is DeliveryPackage => Boolean(x));
  };

  const handleCapturePastedOrder = () => {
    if (!apkPasteText.trim()) return;
    const syncResult = extractPhonesAndSyncWithRoute(apkPasteText, existingPackages);
    if (syncResult.extractedItems.length === 0) {
      const fallbackExtracted = parseOrderTextBlock(apkPasteText, existingPackages.length);
      if (fallbackExtracted.length === 0) {
        setStatusMessage({
          type: 'error',
          text: 'Não foi possível identificar Nº do Pedido, Nome, Telefone ou Endereço no texto colado.',
        });
        return;
      }
      const converted = convertRawOrdersToPackages(fallbackExtracted);
      onImportPackages(converted, false);
      setApkPasteText('');
      setStatusMessage({
        type: 'success',
        text: `${converted.length} pedido(s) associado(s): Nome do Cliente atualizado conforme pedido em rota!`,
      });
      return;
    }

    onImportPackages(syncResult.packages, true);
    setApkPasteText('');
    setStatusMessage({
      type: 'success',
      text: `${syncResult.extractedItems.length} registro(s) extraído(s) (${syncResult.extractedPhonesCount} telefone(s)) — ${syncResult.matchedRouteOrdersCount} associado(s) aos pedidos em rota com Nome do Cliente atualizado automaticamente!`,
    });
  };

  const handleOrderNumberInputInApk = (val: string) => {
    const matched = findMatchingRoutePackage(existingPackages, { orderNumber: val });
    if (matched) {
      setNewRowDraft((prev) => ({
        ...prev,
        orderNumber: val,
        buyerName: isValidCustomerName(matched.buyerName) ? matched.buyerName : prev.buyerName,
        phone: prev.phone || matched.phone || '',
        address:
          matched.street && matched.street !== 'Endereço da Planilha'
            ? `${matched.street}, ${matched.number}`
            : prev.address,
      }));
    } else {
      setNewRowDraft((prev) => ({ ...prev, orderNumber: val }));
    }
  };

  const handleAddManualRowInApk = (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !newRowDraft.orderNumber.trim() &&
      !newRowDraft.buyerName.trim() &&
      !newRowDraft.address.trim() &&
      !newRowDraft.phone.trim()
    ) {
      return;
    }
    const converted = convertRawOrdersToPackages([
      {
        orderNumber: newRowDraft.orderNumber.trim(),
        buyerName: newRowDraft.buyerName.trim(),
        phone: newRowDraft.phone.trim(),
        address: newRowDraft.address.trim(),
      },
    ]);
    onImportPackages(converted, false);
    setNewRowDraft({ orderNumber: '', buyerName: '', phone: '', address: '' });
    setShowAddRowForm(false);
    setStatusMessage({
      type: 'success',
      text: 'Pedido associado ao cliente: Nome do Cliente, Endereço e Telefone atualizados conforme pedido em rota!',
    });
  };

  const handleSaveEditedRow = (pkgId: string) => {
    const parsedAddr = parseBrazilianAddressString(editDraft.address);
    const updatedList = existingPackages.map((p) => {
      if (p.id !== pkgId) return p;
      return {
        ...p,
        orderNumber: editDraft.orderNumber.trim() || p.orderNumber,
        buyerName: editDraft.buyerName.trim() || p.buyerName,
        phone: cleanPhone(editDraft.phone),
        street: parsedAddr.street || editDraft.address.trim() || p.street,
        number:
          parsedAddr.number && parsedAddr.number !== 'S/N' ? parsedAddr.number : p.number,
        complement: parsedAddr.complement || p.complement,
        neighborhood: parsedAddr.neighborhood || p.neighborhood,
        city: parsedAddr.city || p.city,
        cep: parsedAddr.cep || p.cep,
      };
    });
    onImportPackages(updatedList, true);
    setEditingRowId(null);
    setStatusMessage({
      type: 'success',
      text: 'Nome do Cliente, Endereço e Telefone atualizados na planilha e na mensagem do WhatsApp!',
    });
  };

  const phoneSheetInputRef = useRef<HTMLInputElement>(null);

  const handleAssociatePhoneSpreadsheet = async (file: File) => {
    try {
      const result = await parseContactsSpreadsheetForWhatsApp(file, existingPackages, false);
      if (result.importedOrdersCount === 0) {
        setStatusMessage({
          type: 'error',
          text: 'Não encontramos linhas com Código do Cliente / Nº do Pedido ou Telefone nessa planilha.',
        });
        return;
      }
      onImportPackages(result.packages, true);
      setStatusMessage({
        type: 'success',
        text: `Planilha dos telefones associada (${result.importedOrdersCount} linhas · ${result.matchedExistingCount} vinculados à rota): Código do Cliente vinculado e Nome do Cliente atualizado conforme pedido em rota!`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Erro ao associar planilha de telefones.',
      });
    }
  };

  const handleDeleteRow = (pkgId: string) => {
    const filtered = existingPackages.filter((p) => p.id !== pkgId);
    onImportPackages(filtered, true);
  };

  const handleDownloadAndSyncSpreadsheet = () => {
    downloadBuyersAndAddressesXlsx(existingPackages);
    onImportPackages([...existingPackages], true);
    setStatusMessage({
      type: 'success',
      text: 'Planilha (.xlsx) baixada com sucesso e Nome do Cliente, Endereço e Telefone atualizados nas mensagens do WhatsApp!',
    });
  };

  const handlePullApkOrders = async () => {
    setSyncingOrders(true);
    setStatusMessage({ type: 'idle', text: '' });
    try {
      const resp = await fetch('/api/apk/orders');
      const data = (await resp.json()) as { orders?: RawApkOrder[] };
      const rawOrders = Array.isArray(data.orders) ? data.orders : [];

      if (rawOrders.length === 0) {
        setStatusMessage({
          type: 'error',
          text: 'Nenhum pedido pendente via Webhook no momento. Use o painel da APK aberta abaixo para capturar, editar ou baixar a planilha!',
        });
        return;
      }

      const converted = convertRawOrdersToPackages(rawOrders);
      if (converted.length === 0) {
        throw new Error('Os dados recebidos da APK não continham endereços válidos.');
      }

      await fetch('/api/apk/orders', { method: 'DELETE' });
      setPendingApkOrdersCount(0);
      onImportPackages(converted, false);
      setStatusMessage({
        type: 'success',
        text: `${converted.length} pedidos capturados pela APK foram atualizados na planilha e nas mensagens do WhatsApp!`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao sincronizar pedidos da APK.',
      });
    } finally {
      setSyncingOrders(false);
    }
  };

  const handleImportApkJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list: RawApkOrder[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.orders)
        ? parsed.orders
        : [];
      const converted = convertRawOrdersToPackages(list);
      if (converted.length === 0) {
        throw new Error('Nenhum pedido válido encontrado no arquivo JSON da APK.');
      }
      onImportPackages(converted, false);
      setStatusMessage({
        type: 'success',
        text: `${converted.length} pedidos do arquivo da APK atualizados na planilha e nas mensagens!`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Para planilhas (.xlsx/.xls/.csv) geradas pela APK, use a aba "Planilha & Rota" ou a aba "WhatsApp".',
      });
    } finally {
      if (apkJsonInputRef.current) apkJsonInputRef.current.value = '';
    }
  };

  const syncEndpointUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/api/apk/orders` : '/api/apk/orders';

  const isApkReady = meta.hasFile || Boolean(meta.externalUrl);

  return (
    <div className="space-y-5">
      {/* Primary Card: Attach / Link / Download / Open the User's Ready Android APK */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-blue-600" />
              APK Flutuante ({meta.fileName || 'RotaVoz-Excel-v3.0.apk'})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Abra e use as ferramentas da sua APK <strong>diretamente aqui na tela</strong> (Pílula Flutuante <strong>● REC</strong>, Captura de Nome, Endereço e Telefone e Planilha Excel Padrão Shopee) ou instale o arquivo <strong>.apk</strong> no celular Android.
            </p>
          </div>

          {isApkReady && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-bold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
              <CheckCircle2 className="w-3.5 h-3.5" />
              APK Pronta ({meta.fileName})
            </span>
          )}
        </div>

        {/* Action Bar to Open APK Immediately in the App OR Download/Install on Android */}
        <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-bold text-slate-900 dark:text-white">
              {meta.hasFile ? meta.fileName : 'RotaVoz Excel Flutuante (APK)'}
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              {meta.hasFile
                ? `Arquivo hospedado no app (${formatBytes(meta.sizeBytes)})`
                : 'Pronta para capturar contatos e atualizar a planilha'}
              {meta.packageName ? (
                <>
                  {' · '}Pacote: <span className="font-mono font-semibold">{meta.packageName}</span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setApkWorkspaceOpen((v) => !v)}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
            >
              <Smartphone className="w-4 h-4" />
              <span>
                {apkWorkspaceOpen
                  ? 'APK Aberta na Tela (Ocultar)'
                  : 'Abrir APK Agora (Usar Aqui no App)'}
              </span>
            </button>

            <button
              type="button"
              onClick={async () => {
                if (!meta.hasFile && meta.externalUrl) {
                  const link = document.createElement('a');
                  link.href = meta.externalUrl;
                  link.target = '_blank';
                  link.rel = 'noopener noreferrer';
                  document.body.appendChild(link);
                  link.click();
                  document.body.removeChild(link);
                  return;
                }
                const res = await downloadServerApkOrPortableApp(
                  meta.fileName || 'RotaVoz-Excel-v3.0.apk',
                  existingPackages
                );
                setStatusMessage({
                  type: 'success',
                  text:
                    res.kind === 'apk'
                      ? `Instalador "${res.fileName}" baixado com sucesso!`
                      : `Aplicativo portátil "${res.fileName}" baixado com sucesso!`,
                });
              }}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors whitespace-nowrap shadow-xs cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>
                {isApkReady
                  ? 'Baixar / Instalar .APK no Android'
                  : 'Baixar App Portátil (Offline)'}
              </span>
            </button>

            {isApkReady && resolvedPkg && resolvedPkg !== 'com.apoioentregador.flutuante' && (
              <a
                href={androidIntentHref}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-3.5 py-2 rounded-xl border border-blue-300 dark:border-blue-700 bg-white dark:bg-slate-900 hover:bg-blue-50 text-blue-700 dark:text-blue-300 text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Abrir App Instalado (Android)</span>
              </a>
            )}
          </div>
        </div>

        {statusMessage.text && (
          <div
            className={`p-3 rounded-lg text-xs flex items-center gap-2 ${
              statusMessage.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                : 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
            }`}
          >
            {statusMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{statusMessage.text}</span>
          </div>
        )}

        {/* INTERACTIVE EMBEDDED APK WORKSPACE (RotaVoz-Excel-v3.0.apk running directly inside the app!) */}
        {apkWorkspaceOpen && (
          <div className="rounded-2xl border-2 border-blue-500/80 dark:border-blue-600 bg-slate-950 text-white p-4 sm:p-5 space-y-4 shadow-lg">
            {/* APK Top Header + Floating ● REC Pill */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 font-extrabold text-sm">
                  RV
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-extrabold text-white">
                      {meta.fileName || 'RotaVoz-Excel-v3.0.apk'} — Painel Flutuante Ativo
                    </h3>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                      RODANDO NO APP
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Captura Pedido, Nome do Cliente, Telefone e Endereço · Atualiza a planilha e as mensagens do WhatsApp automaticamente
                  </p>
                </div>
              </div>

              {/* Interactive Floating Bubble Pill (● REC (N)) from RotaVoz-Excel-v3.0.apk */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setApkBubbleExpanded((v) => !v)}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-full font-extrabold text-xs inline-flex items-center gap-2 border transition-all cursor-pointer ${
                    apkBubbleRecording
                      ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-400 shadow-sm'
                      : 'bg-slate-800 hover:bg-slate-700 text-amber-300 border-slate-600'
                  }`}
                >
                  <span
                    className={`w-2.5 h-2.5 rounded-full ${
                      apkBubbleRecording ? 'bg-red-400 animate-pulse' : 'bg-amber-400'
                    }`}
                  />
                  <span>
                    {apkBubbleRecording
                      ? `● REC (${existingPackages.length})`
                      : `❚❚ PAUSADO (${existingPackages.length})`}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setApkBubbleRecording((v) => !v)}
                  className="min-h-[38px] px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {apkBubbleRecording ? (
                    <>
                      <Pause className="w-3.5 h-3.5 text-amber-400" />
                      <span>Pausar</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Gravar</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {apkBubbleExpanded && (
              <div className="p-3 rounded-xl bg-slate-900 border border-emerald-500/40 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-emerald-300 font-semibold">
                  Pílula Flutuante Expandida: {existingPackages.length} pedidos prontos na planilha
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddRowForm(true)}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer"
                  >
                    + Capturar Pedido Manual
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadAndSyncSpreadsheet}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"
                  >
                    Baixar Excel (.xlsx) e Atualizar Mensagens
                  </button>
                </div>
              </div>
            )}

            {/* Quick Capture Box: Paste Screen Text from Shopee SPX / Mercado Livre / WhatsApp */}
            <div className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                  <ClipboardPaste className="w-3.5 h-3.5 text-emerald-400" />
                  <span>
                    Capturar Pedido / Colar Dados da Tela (Extrai Pedido, Nome do Cliente, Telefone e Endereço)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAddRowForm((v) => !v)}
                  className="text-xs font-bold text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{showAddRowForm ? 'Fechar formulário manual' : '+ Adicionar Cliente Manual'}</span>
                </button>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <textarea
                  rows={2}
                  value={apkPasteText}
                  onChange={(e) => setApkPasteText(e.target.value)}
                  placeholder="Cole o texto da tela do pedido (Ex: BR268491037412X · Juliana Martins · 11988887777 · Rua XV de Novembro, 950 - Centro)"
                  className="flex-1 rounded-xl border border-slate-700 bg-slate-950 p-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="button"
                  onClick={handleCapturePastedOrder}
                  disabled={!apkPasteText.trim()}
                  className="min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ Capturar p/ Planilha</span>
                </button>
              </div>

              {showAddRowForm && (
                <form
                  onSubmit={handleAddManualRowInApk}
                  className="pt-2 border-t border-slate-800 space-y-2"
                >
                  {existingPackages.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <label className="text-[11px] font-bold text-emerald-300">
                        Associar a Pedido em Rota (preenche Nome do Cliente automaticamente):
                      </label>
                      <select
                        value=""
                        onChange={(e) => {
                          if (e.target.value) handleOrderNumberInputInApk(e.target.value);
                        }}
                        className="min-h-[32px] px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                      >
                        <option value="">— Selecionar pedido da rota ({existingPackages.length}) —</option>
                        {existingPackages.map((p, idx) => (
                          <option key={p.id} value={p.orderNumber}>
                            #{idx + 1} · {p.orderNumber} — {p.buyerName} ({p.street}, {p.number})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] font-bold text-slate-400 mb-0.5">
                        Nº Pedido (SPX TN ou final do código)
                      </label>
                      <input
                        type="text"
                        list="apk-route-orders-datalist"
                        value={newRowDraft.orderNumber}
                        onChange={(e) => handleOrderNumberInputInApk(e.target.value)}
                        placeholder="BR2689... ou final"
                        className="w-full min-h-[36px] px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-white"
                      />
                      <datalist id="apk-route-orders-datalist">
                        {existingPackages.map((p) => (
                          <option key={p.id} value={p.orderNumber}>
                            {p.buyerName} — {p.street}, {p.number}
                          </option>
                        ))}
                      </datalist>
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] font-bold text-slate-400 mb-0.5">
                        Nome do Cliente (atualiza conforme rota)
                      </label>
                      <input
                        type="text"
                        value={newRowDraft.buyerName}
                        onChange={(e) =>
                          setNewRowDraft({ ...newRowDraft, buyerName: e.target.value })
                        }
                        placeholder="Nome do cliente da rota"
                        className="w-full min-h-[36px] px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] font-bold text-slate-400 mb-0.5">
                        Telefone / WhatsApp
                      </label>
                      <input
                        type="tel"
                        value={newRowDraft.phone}
                        onChange={(e) => setNewRowDraft({ ...newRowDraft, phone: e.target.value })}
                        placeholder="11987654321"
                        className="w-full min-h-[36px] px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-white"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] font-bold text-slate-400 mb-0.5">
                        Endereço (Rua, Número)
                      </label>
                      <input
                        type="text"
                        value={newRowDraft.address}
                        onChange={(e) => setNewRowDraft({ ...newRowDraft, address: e.target.value })}
                        placeholder="Rua das Palmeiras, 412"
                        className="w-full min-h-[36px] px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs text-white"
                      />
                    </div>
                    <div className="sm:col-span-1">
                      <button
                        type="submit"
                        className="w-full min-h-[36px] px-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer"
                      >
                        Salvar
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </div>

            {/* Editable Shopee Excel Table Preview inside the APK (Toque na linha para atualizar Nome, Endereço e Telefone) */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>
                    PLANILHA DA APK ({existingPackages.length} pedidos) — Toque em Editar para atualizar Nome, Endereço e Telefone na planilha e na mensagem:
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={phoneSheetInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv,.txt"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        handleAssociatePhoneSpreadsheet(file);
                        e.target.value = '';
                      }
                    }}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => phoneSheetInputRef.current?.click()}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span>Associar Código do Cliente à Planilha dos Telefones (.xlsx / .csv)</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadAndSyncSpreadsheet}
                    disabled={existingPackages.length === 0}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Baixar Planilha (.xlsx) e Atualizar Nome, Endereço e Telefone na Mensagem</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900 max-h-[320px] overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/90 text-[11px] text-slate-400 sticky top-0">
                    <tr>
                      <th className="px-2.5 py-2 font-semibold">#</th>
                      <th className="px-2.5 py-2 font-semibold">Pedido (SPX TN)</th>
                      <th className="px-2.5 py-2 font-semibold">Nome do Cliente</th>
                      <th className="px-2.5 py-2 font-semibold">Telefone / WhatsApp</th>
                      <th className="px-2.5 py-2 font-semibold">Endereço Completo</th>
                      <th className="px-2.5 py-2 font-semibold text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {existingPackages.map((pkg, idx) => {
                      const isEditing = editingRowId === pkg.id;
                      return (
                        <tr key={pkg.id} className="hover:bg-slate-800/50">
                          <td className="px-2.5 py-2 font-mono text-slate-400">{idx + 1}</td>
                          <td className="px-2.5 py-2 font-mono text-[11px]">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editDraft.orderNumber}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, orderNumber: e.target.value })
                                }
                                className="w-28 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-white text-xs font-mono"
                              />
                            ) : (
                              pkg.orderNumber
                            )}
                          </td>
                          <td className="px-2.5 py-2 font-semibold text-white">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editDraft.buyerName}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, buyerName: e.target.value })
                                }
                                className="w-36 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-white text-xs"
                              />
                            ) : (
                              pkg.buyerName
                            )}
                          </td>
                          <td className="px-2.5 py-2 font-mono text-emerald-300">
                            {isEditing ? (
                              <input
                                type="tel"
                                value={editDraft.phone}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, phone: e.target.value })
                                }
                                placeholder="11999999999"
                                className="w-32 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-white text-xs font-mono"
                              />
                            ) : (
                              formatPhoneDisplay(pkg.phone)
                            )}
                          </td>
                          <td className="px-2.5 py-2 text-slate-300">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editDraft.address}
                                onChange={(e) =>
                                  setEditDraft({ ...editDraft, address: e.target.value })
                                }
                                className="w-48 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-white text-xs"
                              />
                            ) : (
                              `${pkg.street}, nº ${pkg.number}${
                                pkg.neighborhood ? ` - ${pkg.neighborhood}` : ''
                              }`
                            )}
                          </td>
                          <td className="px-2.5 py-2 text-right whitespace-nowrap">
                            {isEditing ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleSaveEditedRow(pkg.id)}
                                  className="px-2 py-1 rounded bg-emerald-600 text-white text-[11px] font-bold cursor-pointer"
                                >
                                  Salvar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingRowId(null)}
                                  className="p-1 rounded bg-slate-800 text-slate-300 cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingRowId(pkg.id);
                                    setEditDraft({
                                      orderNumber: pkg.orderNumber,
                                      buyerName: pkg.buyerName,
                                      phone: pkg.phone,
                                      address: `${pkg.street}, ${pkg.number}`,
                                    });
                                  }}
                                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-blue-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  <span>Editar</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteRow(pkg.id)}
                                  className="p-1 rounded bg-slate-800 hover:bg-rose-950 text-rose-400 cursor-pointer"
                                  title="Remover linha"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Broad accept attribute so Android file managers never gray out .apk files */}
        <input
          ref={apkFileInputRef}
          type="file"
          accept=".apk,application/vnd.android.package-archive,application/octet-stream,*/*"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleUploadApkFile(file);
          }}
          className="hidden"
        />

        {/* Upload Dropzone to replace or attach another .apk file */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingApk(true);
          }}
          onDragLeave={() => setIsDraggingApk(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingApk(false);
            const file = e.dataTransfer.files?.[0];
            if (file) handleUploadApkFile(file);
          }}
          onClick={() => !uploadingApk && apkFileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') apkFileInputRef.current?.click();
          }}
          className={`w-full py-4 px-4 rounded-xl border-2 border-dashed flex flex-col items-center justify-center gap-1.5 transition-colors cursor-pointer ${
            isDraggingApk
              ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40'
              : 'border-slate-300 dark:border-slate-700 hover:border-blue-500 bg-slate-50 dark:bg-slate-950/60'
          }`}
        >
          {uploadingApk ? (
            <>
              <Loader2 className="w-6 h-6 text-blue-600 animate-spin" />
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                Vinculando arquivo APK ao aplicativo ({uploadProgress}%)...
              </span>
            </>
          ) : (
            <>
              <Upload className="w-5 h-5 text-blue-600" />
              <span className="text-xs font-semibold text-slate-900 dark:text-white text-center">
                {meta.hasFile
                  ? `Trocar arquivo APK anexado (${meta.fileName} · ${formatBytes(meta.sizeBytes)})`
                  : 'Anexar arquivo .APK do seu aparelho'}
              </span>
            </>
          )}
        </div>

        {/* Option 2: Link an external download URL or adjust Package ID */}
        <form
          onSubmit={handleSaveConfig}
          className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-3"
        >
          <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
            <Link2 className="w-3.5 h-3.5 text-blue-600" />
            <span>Vincular Link Externo para Baixar (Google Drive, MediaFire, Link Direto)</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
            <div className="sm:col-span-6">
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                Link para baixar a APK
              </label>
              <input
                type="text"
                value={externalUrlInput}
                onChange={(e) => setExternalUrlInput(e.target.value)}
                placeholder="Cole o link do Google Drive, MediaFire ou link direto .apk"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
              />
            </div>

            <div className="sm:col-span-4">
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                Pacote Android (detectado automaticamente)
              </label>
              <input
                type="text"
                value={packageNameInput}
                onChange={(e) => setPackageNameInput(e.target.value)}
                placeholder="Ex: com.aistudio.rotavozexcel.qmxpzr"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white"
              />
            </div>

            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={savingConfig}
                className="w-full min-h-[40px] px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-40"
              >
                {savingConfig ? 'Vinculando...' : 'Vincular'}
              </button>
            </div>
          </div>
        </form>
      </section>

      {/* Secondary Card: Receive Orders Captured by External APK Webhook / JSON */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-emerald-600" />
              Sincronizar Dados Capturados pela APK
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Ao baixar ou anexar a planilha (<strong>.xls / .xlsx / .csv</strong>) com telefone, o sistema atualiza automaticamente o <strong>Nome do Cliente, Endereço e Telefone</strong> na planilha e nas mensagens do WhatsApp.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handlePullApkOrders}
            disabled={syncingOrders}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
          >
            {syncingOrders ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <RefreshCw className="w-4 h-4" />
            )}
            <span>
              Puxar Pedidos da APK {pendingApkOrdersCount > 0 ? `(${pendingApkOrdersCount})` : ''}
            </span>
          </button>

          <input
            ref={apkJsonInputRef}
            type="file"
            accept=".json,application/json,*/*"
            onChange={handleImportApkJsonFile}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => apkJsonInputRef.current?.click()}
            className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <PackagePlus className="w-4 h-4" />
            <span>Importar Arquivo .JSON da APK</span>
          </button>
        </div>

        <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <span className="font-semibold text-slate-700 dark:text-slate-300">
              Endpoint HTTP para envio direto da APK (POST JSON):
            </span>{' '}
            <code className="font-mono text-[11px] text-blue-700 dark:text-blue-400 break-all">
              {syncEndpointUrl}
            </code>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(syncEndpointUrl);
              setCopiedEndpoint(true);
              setTimeout(() => setCopiedEndpoint(false), 2000);
            }}
            className="min-h-[32px] px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            {copiedEndpoint ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                <span>Copiado</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copiar URL</span>
              </>
            )}
          </button>
        </div>
      </section>
    </div>
  );
};
