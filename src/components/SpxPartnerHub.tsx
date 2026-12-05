import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Smartphone,
  Camera,
  ClipboardPaste,
  CheckCircle2,
  Loader2,
  AlertCircle,
  ExternalLink,
  Copy,
  Check,
  UserCheck,
  Phone,
  Plus,
  ListChecks,
  Code2,
  Download,
  FileSpreadsheet,
  Contact,
  MessageCircle,
  FileText,
  Mic,
  MicOff,
  Sparkles,
  Zap,
  Layers,
  CheckSquare,
  Square,
} from 'lucide-react';
import { DeliveryPackage, GroupedStop } from '../types/logistics';
import {
  copySpxOrderCodeForLaunch,
  getSpxAppLaunchUrl,
  mergeSpxOrdersIntoRoute,
  SPX_ANDROID_PACKAGE,
  SPX_PLAY_STORE_URL,
  SpxExtractedOrder,
} from '../utils/spxPartnerBridge';
import {
  buildUnifiedContactList,
  downloadContactListVcf,
  downloadTextFile,
  SPX_KOTLIN_ACCESSIBILITY_CODE,
  SPX_PYTHON_ADB_SCRIPT,
} from '../utils/spxContactListAndScripts';
import {
  buildManifestRows,
  DEFAULT_MANIFEST_FIELDS,
  downloadCustomManifestXlsx,
  downloadShopeeStandardCsv,
  downloadShopeeStandardXlsx,
  downloadShopeeStyleRoutePdf,
  formatCustomManifestText,
  MANIFEST_FIELD_OPTIONS,
  RouteManifestFieldKey,
} from '../utils/shopeeStylePdfGenerator';
import {
  extractContactsFromPlainOrHtml,
  extractContactsFromSpreadsheetBuffer,
  extractContactsFromVcf,
  extractContactsFromXmlNfe,
  parseSpokenContact,
} from '../utils/zeroPrintContactExtractor';
import { formatPhoneDisplay } from '../utils/spreadsheetParser';
import { sanitizeUserFacingError } from '../utils/errorSanitizer';

interface SpxPartnerHubProps {
  existingPackages: DeliveryPackage[];
  stops?: GroupedStop[];
  driverName?: string;
  floatingCollectorOpen?: boolean;
  onToggleFloatingCollector?: () => void;
  selectedManifestFields?: RouteManifestFieldKey[];
  onChangeManifestFields?: (fields: RouteManifestFieldKey[]) => void;
  onUpdatePackages: (packages: DeliveryPackage[]) => void;
  onAddNewPackages: (packages: DeliveryPackage[]) => void;
  onQuotaExceeded?: () => void;
}

type SpxSubTab = 'no_print' | 'list' | 'code' | 'prints';
type ContactListFilter = 'all' | 'with_phone' | 'missing_phone';
type CodeFlavor = 'kotlin_accessibility' | 'python_adb';

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Falha ao ler arquivo.'));
    reader.readAsDataURL(file);
  });
}

function normalizeExtractedOrder(o: Partial<SpxExtractedOrder>): SpxExtractedOrder {
  return {
    orderNumber: String(o.orderNumber || '').trim().toUpperCase(),
    buyerName: String(o.buyerName || '').trim(),
    phone: String(o.phone || '').trim(),
    street: String(o.street || '').trim(),
    number: String(o.number || '').trim(),
    complement: String(o.complement || '').trim(),
    neighborhood: String(o.neighborhood || '').trim(),
    city: String(o.city || '').trim(),
    cep: String(o.cep || '').trim(),
    notes: String(o.notes || '').trim(),
  };
}

export const SpxPartnerHub: React.FC<SpxPartnerHubProps> = ({
  existingPackages,
  stops,
  driverName = '',
  floatingCollectorOpen = false,
  onToggleFloatingCollector,
  selectedManifestFields,
  onChangeManifestFields,
  onUpdatePackages,
  onAddNewPackages,
  onQuotaExceeded,
}) => {
  const docFileInputRef = useRef<HTMLInputElement>(null);
  const screenshotInputRef = useRef<HTMLInputElement>(null);
  const lastClipboardHashRef = useRef<string>('');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const speechRecognitionRef = useRef<any>(null);

  const [subTab, setSubTab] = useState<SpxSubTab>('no_print');
  const [contactFilter, setContactFilter] = useState<ContactListFilter>('all');
  const [codeFlavor, setCodeFlavor] = useState<CodeFlavor>('kotlin_accessibility');
  const [localManifestFields, setLocalManifestFields] = useState<RouteManifestFieldKey[]>(
    DEFAULT_MANIFEST_FIELDS
  );
  const [pdfOrientation, setPdfOrientation] = useState<'landscape' | 'portrait'>('landscape');
  const [pdfTitle, setPdfTitle] = useState('ROMANEIO DE ROTA SPX — ENTREGAS E CONTATOS');

  const activeManifestFields = selectedManifestFields ?? localManifestFields;
  const setActiveManifestFields = useCallback(
    (next: RouteManifestFieldKey[]) => {
      if (onChangeManifestFields) {
        onChangeManifestFields(next);
      } else {
        setLocalManifestFields(next);
      }
    },
    [onChangeManifestFields]
  );

  const toggleManifestField = (key: RouteManifestFieldKey) => {
    const exists = activeManifestFields.includes(key);
    const next = exists
      ? activeManifestFields.filter((f) => f !== key)
      : [...activeManifestFields, key];
    if (next.length === 0) return;
    setActiveManifestFields(next);
  };

  const [isReadingDocs, setIsReadingDocs] = useState(false);
  const [docProgress, setDocProgress] = useState('');
  const [isReadingPrints, setIsReadingPrints] = useState(false);
  const [printProgress, setPrintProgress] = useState('');
  const [isAiParsingText, setIsAiParsingText] = useState(false);
  const [autoClipboardWatch, setAutoClipboardWatch] = useState(false);

  // Hands-free voice dictation for contacts (zero prints)
  const [isDictating, setIsDictating] = useState(false);
  const [lastSpokenText, setLastSpokenText] = useState('');

  const [extractedOrders, setExtractedOrders] = useState<SpxExtractedOrder[]>([]);
  const [rawPaste, setRawPaste] = useState('');
  const [statusMsg, setStatusMsg] = useState<{
    type: 'idle' | 'success' | 'error' | 'info';
    text: string;
  }>({ type: 'idle', text: '' });
  const [addingUnmatched, setAddingUnmatched] = useState(false);
  const [copiedCodeId, setCopiedCodeId] = useState<string | null>(null);
  const [copiedListFeedback, setCopiedListFeedback] = useState(false);
  const [copiedScriptFeedback, setCopiedScriptFeedback] = useState(false);

  const routeContactStats = useMemo(() => {
    const total = existingPackages.length;
    const withPhone = existingPackages.filter((p) => Boolean(p.phone)).length;
    const missingPhonePkgs = existingPackages.filter((p) => !p.phone);
    return { total, withPhone, missingPhonePkgs };
  }, [existingPackages]);

  const previewMerge = useMemo(() => {
    if (extractedOrders.length === 0) return null;
    return mergeSpxOrdersIntoRoute(extractedOrders, existingPackages);
  }, [extractedOrders, existingPackages]);

  const unifiedContacts = useMemo(
    () => buildUnifiedContactList(existingPackages, extractedOrders),
    [existingPackages, extractedOrders]
  );

  const filteredContacts = useMemo(() => {
    if (contactFilter === 'with_phone') {
      return unifiedContacts.filter((c) => Boolean(c.phone));
    }
    if (contactFilter === 'missing_phone') {
      return unifiedContacts.filter((c) => !c.phone);
    }
    return unifiedContacts;
  }, [unifiedContacts, contactFilter]);

  const manifestRowsAll = useMemo(
    () => buildManifestRows(existingPackages, stops, extractedOrders),
    [existingPackages, stops, extractedOrders]
  );

  const filteredManifestRows = useMemo(() => {
    if (contactFilter === 'with_phone') {
      return manifestRowsAll.filter((r) => Boolean(r.phone));
    }
    if (contactFilter === 'missing_phone') {
      return manifestRowsAll.filter((r) => !r.phone);
    }
    return manifestRowsAll;
  }, [manifestRowsAll, contactFilter]);

  const contactsWithPhoneCount = useMemo(
    () => unifiedContacts.filter((c) => Boolean(c.phone)).length,
    [unifiedContacts]
  );

  const appendUniqueExtracted = useCallback((incoming: SpxExtractedOrder[]) => {
    if (incoming.length === 0) return 0;
    let added = 0;
    setExtractedOrders((prev) => {
      const existingKeys = new Set(
        prev.map(
          (o) =>
            `${o.orderNumber.toUpperCase()}|${o.phone.replace(/\D/g, '')}|${o.buyerName.toLowerCase()}`
        )
      );
      const fresh: SpxExtractedOrder[] = [];
      for (const item of incoming) {
        const key = `${item.orderNumber.toUpperCase()}|${item.phone.replace(/\D/g, '')}|${item.buyerName.toLowerCase()}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          fresh.push(item);
          added++;
        }
      }
      return fresh.length > 0 ? [...fresh, ...prev] : prev;
    });
    return added;
  }, []);

  // 1. ZERO-PRINT FILE EXTRACTOR: PDF, Excel, CSV, XML NF-e, TXT, HTML, VCF
  const handleDocumentFilesSelected = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;

    setIsReadingDocs(true);
    setStatusMsg({ type: 'idle', text: '' });
    const allExtracted: SpxExtractedOrder[] = [];
    let failedCount = 0;

    try {
      for (let i = 0; i < list.length; i++) {
        const file = list[i];
        const lower = file.name.toLowerCase();
        setDocProgress(`Processando ${i + 1}/${list.length}: ${file.name}...`);

        try {
          if (lower.endsWith('.xml')) {
            const text = await file.text();
            allExtracted.push(...extractContactsFromXmlNfe(text));
          } else if (lower.endsWith('.vcf')) {
            const text = await file.text();
            allExtracted.push(...extractContactsFromVcf(text));
          } else if (
            lower.endsWith('.xlsx') ||
            lower.endsWith('.xls') ||
            lower.endsWith('.ods') ||
            lower.endsWith('.csv') ||
            lower.endsWith('.tsv')
          ) {
            const buf = await file.arrayBuffer();
            allExtracted.push(...extractContactsFromSpreadsheetBuffer(buf, file.name));
          } else if (lower.endsWith('.txt') || lower.endsWith('.html') || lower.endsWith('.htm')) {
            const text = await file.text();
            const parsedLocal = extractContactsFromPlainOrHtml(text);
            if (parsedLocal.length > 0) {
              allExtracted.push(...parsedLocal);
            } else if (text.trim().length >= 6) {
              // Fallback to smart AI text extraction for unstructured TXT/WhatsApp export
              const resp = await fetch('/api/contacts/extract-text', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ rawText: text }),
              });
              if (resp.ok) {
                const json = (await resp.json()) as { orders?: Array<Partial<SpxExtractedOrder>> };
                if (Array.isArray(json.orders)) {
                  allExtracted.push(...json.orders.map(normalizeExtractedOrder));
                }
              }
            }
          } else if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
            const dataUrl = await readFileAsDataUrl(file);
            const resp = await fetch('/api/contacts/extract-document', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                fileBase64: dataUrl,
                mimeType: 'application/pdf',
                fileName: file.name,
              }),
            });
            const json = (await resp.json()) as {
              error?: string;
              orders?: Array<Partial<SpxExtractedOrder>>;
            };
            if (!resp.ok) {
              failedCount++;
              setStatusMsg({
                type: 'error',
                text: sanitizeUserFacingError(
                  json.error,
                  'Leitura automática de PDF indisponível no momento. Utilize planilhas XLSX/CSV ou colagem de texto.'
                ),
              });
              continue;
            }
            if (Array.isArray(json.orders)) {
              allExtracted.push(...json.orders.map(normalizeExtractedOrder));
            }
          } else {
            // Try reading as plain text
            const text = await file.text();
            allExtracted.push(...extractContactsFromPlainOrHtml(text));
          }
        } catch {
          failedCount++;
        }
      }

      if (allExtracted.length > 0) {
        appendUniqueExtracted(allExtracted);
        setStatusMsg({
          type: 'success',
          text: `${allExtracted.length} ${
            allExtracted.length === 1 ? 'contato extraído' : 'contatos extraídos'
          } sem print! Vincule à rota abaixo ou abra "Gerar Lista de Contatos".`,
        });
      } else if (failedCount === 0) {
        setStatusMsg({
          type: 'info',
          text: 'Nenhum nome de cliente ou telefone foi encontrado neste arquivo. Verifique se o PDF/planilha/XML contém dados de destinatário.',
        });
      }
    } finally {
      setIsReadingDocs(false);
      setDocProgress('');
      if (docFileInputRef.current) docFileInputRef.current.value = '';
    }
  };

  // 2. ZERO-PRINT 1-TAP CLIPBOARD CAPTURE (AND AUTO-WATCH ON TAB FOCUS)
  const captureFromClipboard = useCallback(
    async (silentIfUnchanged = false) => {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        if (!silentIfUnchanged) {
          setStatusMsg({
            type: 'error',
            text: 'Seu navegador bloqueou leitura direta da área de transferência. Cole manualmente na caixa de texto abaixo (Ctrl+V).',
          });
        }
        return;
      }

      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (!text) {
          if (!silentIfUnchanged) {
            setStatusMsg({
              type: 'info',
              text: 'Área de transferência vazia. Copie o contato no app SPX ou WhatsApp e toque novamente.',
            });
          }
          return;
        }
        if (silentIfUnchanged && text === lastClipboardHashRef.current) {
          return;
        }
        lastClipboardHashRef.current = text;

        const parsed = extractContactsFromPlainOrHtml(text);
        if (parsed.length > 0) {
          appendUniqueExtracted(parsed);
          setStatusMsg({
            type: 'success',
            text: `Capturado automaticamente da área de transferência: ${parsed.length} ${
              parsed.length === 1 ? 'contato' : 'contatos'
            } (${parsed[0].buyerName || parsed[0].phone || parsed[0].orderNumber}).`,
          });
        } else if (!silentIfUnchanged) {
          setRawPaste(text);
          setStatusMsg({
            type: 'info',
            text: 'Texto colado na caixa abaixo. Clique em "Extrair com IA" se estiver fora do padrão.',
          });
        }
      } catch {
        if (!silentIfUnchanged) {
          setStatusMsg({
            type: 'info',
            text: 'Permita acesso à área de transferência ou cole direto na caixa de texto abaixo.',
          });
        }
      }
    },
    [appendUniqueExtracted]
  );

  useEffect(() => {
    if (!autoClipboardWatch) return;
    const onFocus = () => {
      void captureFromClipboard(true);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [autoClipboardWatch, captureFromClipboard]);

  // 3. ZERO-PRINT VOICE DICTATION (pt-BR)
  const handleToggleVoiceDictation = () => {
    if (isDictating) {
      speechRecognitionRef.current?.stop?.();
      setIsDictating(false);
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setStatusMsg({
        type: 'error',
        text: 'Ditado por voz não suportado neste navegador. Use Chrome no Android ou computador.',
      });
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'pt-BR';
    rec.continuous = false;
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      setIsDictating(true);
      setLastSpokenText('');
      setStatusMsg({
        type: 'info',
        text: 'Ouvindo... Fale o nome do cliente e o telefone com DDD (ex: "Ana Paula Silva, 11 98765 4321").',
      });
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rec.onresult = (event: any) => {
      const transcript = String(event?.results?.[0]?.[0]?.transcript || '').trim();
      setLastSpokenText(transcript);
      const parsed = parseSpokenContact(transcript);
      if (parsed) {
        appendUniqueExtracted([parsed]);
        setStatusMsg({
          type: 'success',
          text: `Contato salvo por voz: ${parsed.buyerName}${
            parsed.phone ? ` · ${formatPhoneDisplay(parsed.phone)}` : ' (sem telefone detectado)'
          }.`,
        });
      } else {
        setStatusMsg({
          type: 'error',
          text: `Não foi possível identificar nome/telefone em "${transcript}". Tente falar pausadamente.`,
        });
      }
    };

    rec.onerror = () => {
      setIsDictating(false);
      setStatusMsg({
        type: 'error',
        text: 'Não foi possível captar o áudio. Verifique a permissão do microfone.',
      });
    };

    rec.onend = () => {
      setIsDictating(false);
    };

    speechRecognitionRef.current = rec;
    rec.start();
  };

  useEffect(() => {
    return () => {
      speechRecognitionRef.current?.stop?.();
    };
  }, []);

  // 4. TEXT EXTRACTION (INSTANT LOCAL + SMART AI FOR MESSY TEXT)
  const handleParsePastedSpxText = () => {
    if (!rawPaste.trim()) return;
    const parsed = extractContactsFromPlainOrHtml(rawPaste);
    if (parsed.length === 0) {
      setStatusMsg({
        type: 'info',
        text: 'Formato não reconhecido no modo rápido. Clique em "Extrair com IA (Texto Bagunçado)" ao lado.',
      });
      return;
    }
    appendUniqueExtracted(parsed);
    setRawPaste('');
    setStatusMsg({
      type: 'success',
      text: `${parsed.length} ${
        parsed.length === 1 ? 'contato extraído' : 'contatos extraídos'
      } do texto! Vincule à rota ou abra "Gerar Lista de Contatos".`,
    });
  };

  const handleAiParsePastedText = async () => {
    const trimmed = rawPaste.trim();
    if (!trimmed) return;
    setIsAiParsingText(true);
    setStatusMsg({ type: 'idle', text: '' });
    try {
      const resp = await fetch('/api/contacts/extract-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText: trimmed }),
      });
      const json = (await resp.json()) as {
        error?: string;
        orders?: Array<Partial<SpxExtractedOrder>>;
      };
      if (!resp.ok) {
        throw new Error(
          sanitizeUserFacingError(
            json.error,
            'Leitura inteligente indisponível no momento. Use o botão "Extrair Rápido (Instantâneo)" ao lado.'
          )
        );
      }
      const orders = Array.isArray(json.orders) ? json.orders.map(normalizeExtractedOrder) : [];
      if (orders.length === 0) {
        setStatusMsg({
          type: 'info',
          text: 'Nenhum nome de cliente ou telefone foi encontrado no texto colado.',
        });
        return;
      }
      appendUniqueExtracted(orders);
      setRawPaste('');
      setStatusMsg({
        type: 'success',
        text: `${orders.length} ${
          orders.length === 1 ? 'contato extraído' : 'contatos extraídos'
        } com IA! Confira abaixo ou gere sua lista.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: sanitizeUserFacingError(
          err,
          'Leitura inteligente indisponível no momento. Use o botão "Extrair Rápido (Instantâneo)".'
        ),
      });
    } finally {
      setIsAiParsingText(false);
    }
  };

  // OPTIONAL SCREENSHOT EXTRACTOR (TAB 4)
  const handleScreenshotsSelected = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (list.length === 0) {
      setStatusMsg({
        type: 'error',
        text: 'Selecione imagens/prints (PNG, JPG ou WebP) do app SPX Motorista Parceiro.',
      });
      return;
    }

    setIsReadingPrints(true);
    setStatusMsg({ type: 'idle', text: '' });
    const allExtracted: SpxExtractedOrder[] = [];
    let failedCount = 0;

    try {
      for (let i = 0; i < list.length; i++) {
        const file = list[i];
        setPrintProgress(`Lendo print ${i + 1} de ${list.length} (${file.name})...`);
        try {
          const dataUrl = await readFileAsDataUrl(file);
          const resp = await fetch('/api/spx/extract-screenshots', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              imageBase64: dataUrl,
              mimeType: file.type || 'image/jpeg',
            }),
          });
          const json = (await resp.json()) as {
            error?: string;
            orders?: Array<Partial<SpxExtractedOrder>>;
          };
          if (!resp.ok) {
            failedCount++;
            setStatusMsg({
              type: 'error',
              text: sanitizeUserFacingError(
                json.error,
                'Leitura automática de print indisponível no momento. Use a aba "Extrair Sem Print".'
              ),
            });
            continue;
          }
          const orders = Array.isArray(json.orders) ? json.orders : [];
          allExtracted.push(...orders.map(normalizeExtractedOrder));
        } catch {
          failedCount++;
        }
      }

      if (allExtracted.length > 0) {
        appendUniqueExtracted(allExtracted);
        setStatusMsg({
          type: 'success',
          text: `${allExtracted.length} ${
            allExtracted.length === 1 ? 'cliente extraído' : 'clientes extraídos'
          } dos prints.`,
        });
      } else if (failedCount === 0) {
        setStatusMsg({
          type: 'info',
          text: 'Nenhum nome de cliente ou pedido visível foi detectado nesse print.',
        });
      }
    } finally {
      setIsReadingPrints(false);
      setPrintProgress('');
      if (screenshotInputRef.current) screenshotInputRef.current.value = '';
    }
  };

  const handleSyncToCurrentRoute = () => {
    if (!previewMerge) return;
    onUpdatePackages(previewMerge.updatedPackages);
    setStatusMsg({
      type: 'success',
      text: `Sincronização concluída: ${previewMerge.matchedUpdatedCount} pedidos atualizados (${previewMerge.namesFilledCount} nomes e ${previewMerge.phonesFilledCount} telefones preenchidos).`,
    });
    if (previewMerge.unmatchedNewOrders.length === 0) {
      setExtractedOrders([]);
    } else {
      setExtractedOrders(previewMerge.unmatchedNewOrders);
    }
  };

  const handleAddUnmatchedToRoute = async () => {
    if (!previewMerge || previewMerge.unmatchedNewOrders.length === 0) return;
    setAddingUnmatched(true);
    try {
      const baseLat = existingPackages[0]?.lat ?? -23.564;
      const baseLng = existingPackages[0]?.lng ?? -46.685;
      const newPackages: DeliveryPackage[] = [];

      for (let i = 0; i < previewMerge.unmatchedNewOrders.length; i++) {
        const o = previewMerge.unmatchedNewOrders[i];
        let lat = baseLat + (Math.random() - 0.5) * 0.008;
        let lng = baseLng + (Math.random() - 0.5) * 0.008;

        const addrQuery = [
          o.street && o.number ? `${o.street}, ${o.number}` : o.street,
          o.neighborhood,
          o.city,
          o.cep,
          'Brasil',
        ]
          .filter(Boolean)
          .join(', ');

        if (o.street) {
          try {
            const resp = await fetch('/api/geocode', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ address: addrQuery }),
            });
            if (resp.status === 429) {
              onQuotaExceeded?.();
            } else if (resp.ok) {
              const geo = (await resp.json()) as { lat?: number; lng?: number };
              if (typeof geo.lat === 'number' && typeof geo.lng === 'number') {
                lat = geo.lat;
                lng = geo.lng;
              }
            }
          } catch {
            // keep fallback coords
          }
        }

        newPackages.push({
          id: `pkg-spx-${Date.now()}-${i}`,
          orderNumber: o.orderNumber || `BR${Date.now().toString().slice(-9)}SPX`,
          buyerName: o.buyerName || `Cliente SPX #${i + 1}`,
          phone: o.phone,
          street: o.street || 'Endereço via SPX',
          number: o.number || 'S/N',
          complement: o.complement,
          neighborhood: o.neighborhood,
          city: o.city,
          cep: o.cep,
          lat,
          lng,
          platform: 'Shopee',
          status: 'pending',
          vehicleZone: 'unassigned',
          notes: o.notes || undefined,
        });
      }

      if (previewMerge.matchedUpdatedCount > 0) {
        onUpdatePackages(previewMerge.updatedPackages);
      }
      onAddNewPackages(newPackages);
      setExtractedOrders([]);
      setStatusMsg({
        type: 'success',
        text: `${newPackages.length} novos pedidos adicionados à rota com nome e telefone.`,
      });
    } finally {
      setAddingUnmatched(false);
    }
  };

  const handleOpenSpxFeedback = (orderNumber?: string, pkgId?: string) => {
    const msg = copySpxOrderCodeForLaunch(orderNumber);
    setStatusMsg({ type: 'info', text: msg });
    if (pkgId) {
      setCopiedCodeId(pkgId);
      window.setTimeout(() => setCopiedCodeId(null), 2000);
    }
  };

  const handleCopyContactList = async () => {
    if (filteredManifestRows.length === 0) return;
    const text = formatCustomManifestText(filteredManifestRows, activeManifestFields);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedListFeedback(true);
      setStatusMsg({
        type: 'success',
        text: `Lista personalizada com ${filteredManifestRows.length} registros copiada! Cole no WhatsApp, bloco de notas ou planilha.`,
      });
      window.setTimeout(() => setCopiedListFeedback(false), 2500);
    } catch {
      setStatusMsg({
        type: 'error',
        text: 'Não foi possível copiar automaticamente. Use os botões de PDF, Excel Padrão Shopee ou .vcf.',
      });
    }
  };

  const activeScriptCode =
    codeFlavor === 'python_adb' ? SPX_PYTHON_ADB_SCRIPT : SPX_KOTLIN_ACCESSIBILITY_CODE;
  const activeScriptFilename =
    codeFlavor === 'python_adb' ? 'spx_extrator_adb.py' : 'UniversalFloatingExcelService.kt';

  const handleCopyScriptCode = async () => {
    try {
      await navigator.clipboard.writeText(activeScriptCode);
      setCopiedScriptFeedback(true);
      setStatusMsg({
        type: 'success',
        text: `Código ${activeScriptFilename} copiado para a área de transferência.`,
      });
      window.setTimeout(() => setCopiedScriptFeedback(false), 2500);
    } catch {
      setStatusMsg({
        type: 'error',
        text: 'Não foi possível copiar automaticamente. Clique em Baixar Arquivo.',
      });
    }
  };

  const spxLaunchHref = getSpxAppLaunchUrl();

  return (
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
      {/* Header + Launch App SPX */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-950 dark:text-white flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-orange-600" />
            Extrator de Nome e Telefone (Sem Print) + App SPX
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Extraia clientes direto de <strong>arquivos (PDF, Excel, CSV, XML NF-e, TXT, VCF)</strong>, por <strong>captura 1-toque da área de transferência</strong>, <strong>ditado por voz</strong> ou <strong>colagem em lote</strong> — sem precisar tirar prints.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onToggleFloatingCollector && (
            <button
              type="button"
              onClick={onToggleFloatingCollector}
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                floatingCollectorOpen
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 text-white dark:text-slate-950'
              }`}
              title="Abrir barra flutuante para selecionar dados da tela e gerar Excel Padrão Shopee / PDF"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{floatingCollectorOpen ? 'Flutuante Ativo' : 'Ferramenta Flutuante'}</span>
            </button>
          )}
          <a
            href={spxLaunchHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => handleOpenSpxFeedback()}
            className="min-h-[38px] px-3.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            title={`Abrir o aplicativo SPX Motorista Parceiro (${SPX_ANDROID_PACKAGE})`}
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Abrir App SPX Motorista</span>
          </a>
          <a
            href={SPX_PLAY_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap"
            title="Abrir página oficial do SPX Motorista Parceiro na Google Play"
          >
            <span>Play Store</span>
          </a>
        </div>
      </div>

      {/* Contact coverage strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 text-xs">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700 dark:text-slate-300 tabular-nums">
          <span className="inline-flex items-center gap-1 font-semibold">
            <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
            {unifiedContacts.length} contatos na lista
          </span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1 font-semibold">
            <Phone className="w-3.5 h-3.5 text-blue-600" />
            {contactsWithPhoneCount}/{unifiedContacts.length} com telefone
          </span>
        </div>

        {routeContactStats.missingPhonePkgs.length > 0 && (
          <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
            Faltam {routeContactStats.missingPhonePkgs.length} telefones na rota
          </span>
        )}
      </div>

      {/* Sub-navigation inside SPX / Contacts Hub */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-3">
        <button
          type="button"
          onClick={() => setSubTab('no_print')}
          className={`min-h-[36px] px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
            subTab === 'no_print'
              ? 'bg-blue-600 text-white'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <Zap className="w-3.5 h-3.5" />
          <span>1. Extrair Sem Print</span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('list')}
          className={`min-h-[36px] px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
            subTab === 'list'
              ? 'bg-orange-600 text-white'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <ListChecks className="w-3.5 h-3.5" />
          <span>2. PDF Rota & Lista Padrão Shopee ({manifestRowsAll.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('code')}
          className={`min-h-[36px] px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
            subTab === 'code'
              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <Code2 className="w-3.5 h-3.5" />
          <span>3. Código Flutuante Android</span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('prints')}
          className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
            subTab === 'prints'
              ? 'bg-orange-600 text-white'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <Camera className="w-3.5 h-3.5" />
          <span>Prints (Opcional)</span>
        </button>
      </div>

      {/* TAB 1: ZERO-PRINT EXTRACTOR */}
      {subTab === 'no_print' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Method A: Documents & Files (PDF, Excel, CSV, NF-e XML, TXT, VCF) */}
            <div className="p-4 rounded-xl border-2 border-dashed border-blue-300 dark:border-blue-800/80 bg-blue-50/40 dark:bg-blue-950/20 flex flex-col justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-slate-950 dark:text-white flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-blue-600" />
                  <span>A. Extrair de Arquivo (PDF, Excel, CSV, NF-e XML, TXT, VCF)</span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  Envie <strong>romaneio em PDF</strong>, <strong>etiquetas em PDF</strong>, <strong>planilha Excel/CSV</strong>, <strong>notas fiscais XML (NF-e)</strong>, <strong>conversa exportada do WhatsApp (.txt)</strong> ou <strong>agenda (.vcf)</strong>. Pode selecionar vários arquivos de uma vez.
                </p>
              </div>

              <input
                ref={docFileInputRef}
                type="file"
                accept=".pdf,.xlsx,.xls,.csv,.tsv,.ods,.xml,.txt,.html,.htm,.vcf,application/pdf"
                multiple
                onChange={(e) => {
                  if (e.target.files) handleDocumentFilesSelected(e.target.files);
                }}
                className="hidden"
              />

              <button
                type="button"
                onClick={() => docFileInputRef.current?.click()}
                disabled={isReadingDocs}
                className="w-full min-h-[42px] px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                {isReadingDocs ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{docProgress || 'Extraindo contatos do arquivo...'}</span>
                  </>
                ) : (
                  <>
                    <FileText className="w-4 h-4" />
                    <span>Selecionar PDF / Excel / XML / TXT</span>
                  </>
                )}
              </button>
            </div>

            {/* Method B: 1-Tap Clipboard Capture + Hands-Free Voice Dictation */}
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex flex-col justify-between gap-3">
              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-950 dark:text-white flex items-center gap-1.5">
                  <Zap className="w-4 h-4 text-emerald-600" />
                  <span>B. Captura Rápida (Sem Print e Sem Digitar)</span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                  Copie no app SPX ou WhatsApp e toque em <strong>Colar 1-Toque</strong> — ou apenas <strong>fale o nome e telefone</strong> olhando o pacote/tela.
                </p>

                <label className="flex items-center gap-2 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none pt-0.5">
                  <input
                    type="checkbox"
                    checked={autoClipboardWatch}
                    onChange={(e) => setAutoClipboardWatch(e.target.checked)}
                    className="rounded accent-emerald-600 w-3.5 h-3.5"
                  />
                  <span>Auto-capturar ao voltar do App SPX (tela dividida)</span>
                </label>

                {lastSpokenText && (
                  <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md px-2.5 py-1.5 truncate">
                    Ouvido: "{lastSpokenText}"
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void captureFromClipboard(false)}
                  className="min-h-[40px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  <span>Colar 1-Toque</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleVoiceDictation}
                  className={`min-h-[40px] px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    isDictating
                      ? 'bg-rose-600 hover:bg-rose-700 text-white animate-pulse'
                      : 'bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 text-white dark:text-slate-950'
                  }`}
                >
                  {isDictating ? (
                    <>
                      <MicOff className="w-3.5 h-3.5" />
                      <span>Parar Voz</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-3.5 h-3.5" />
                      <span>Falar Contato</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Method C: Bulk Paste Text / WhatsApp Hub Message (Fast Regex + Smart AI) */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-950 dark:text-white flex items-center gap-1.5">
                <ClipboardPaste className="w-4 h-4 text-blue-600" />
                <span>C. Colar Texto em Lote (Mensagem do Grupo WhatsApp, SPX ou Tabela Copiada)</span>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Aceita vários clientes de uma vez
              </span>
            </div>
            <textarea
              rows={3}
              value={rawPaste}
              onChange={(e) => setRawPaste(e.target.value)}
              placeholder={
                'Cole aqui mensagens do grupo do Hub, texto copiado do SPX ou lista de contatos:\nEx: BR268940120384A - Ana Paula Silva (11) 98765-4321 - Rua das Flores, 120'
              }
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 text-xs font-mono text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleParsePastedSpxText}
                disabled={!rawPaste.trim() || isAiParsingText}
                className="min-h-[38px] px-4 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold cursor-pointer disabled:opacity-40"
              >
                Extrair Rápido (Instantâneo)
              </button>

              <button
                type="button"
                onClick={handleAiParsePastedText}
                disabled={!rawPaste.trim() || isAiParsingText}
                className="min-h-[38px] px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                {isAiParsingText ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>Extrair com IA (Texto Bagunçado)</span>
              </button>
            </div>
          </div>

          {/* Missing phones quick jump strip */}
          {routeContactStats.missingPhonePkgs.length > 0 && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                Pedidos da rota ainda sem telefone — toque para copiar o código e consultar no SPX:
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                {routeContactStats.missingPhonePkgs.slice(0, 12).map((pkg) => (
                  <a
                    key={pkg.id}
                    href={spxLaunchHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => handleOpenSpxFeedback(pkg.orderNumber, pkg.id)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-orange-400 text-[11px] font-mono text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                    title={`Copiar ${pkg.orderNumber} (${pkg.buyerName}) e abrir app SPX`}
                  >
                    {copiedCodeId === pkg.id ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3 text-orange-600" />
                    )}
                    <span className="font-bold">{pkg.orderNumber}</span>
                    <span className="font-sans text-slate-500 truncate max-w-[110px]">
                      {pkg.buyerName}
                    </span>
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: OPTIONAL SCREENSHOTS */}
      {subTab === 'prints' && (
        <div className="p-4 rounded-xl border-2 border-dashed border-orange-300 dark:border-orange-800/80 bg-orange-50/40 dark:bg-orange-950/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-xs font-bold text-slate-950 dark:text-white flex items-center gap-1.5">
              <Camera className="w-4 h-4 text-orange-600" />
              <span>Leitura Opcional de Prints do App SPX</span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">
              Caso prefira em alguma entrega avulsa, envie 1 ou mais prints da tela do SPX Motorista Parceiro.
            </p>
          </div>

          <input
            ref={screenshotInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => {
              if (e.target.files) handleScreenshotsSelected(e.target.files);
            }}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => screenshotInputRef.current?.click()}
            disabled={isReadingPrints}
            className="min-h-[40px] px-4 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
          >
            {isReadingPrints ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{printProgress || 'Lendo prints...'}</span>
              </>
            ) : (
              <>
                <Camera className="w-4 h-4" />
                <span>Enviar Prints</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* SHARED PREVIEW & SYNC BOX WHEN CONTACTS WERE EXTRACTED */}
      {(subTab === 'no_print' || subTab === 'prints') && extractedOrders.length > 0 && previewMerge && (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-slate-950 dark:text-white">
                {extractedOrders.length}{' '}
                {extractedOrders.length === 1 ? 'contato extraído' : 'contatos extraídos'}
              </div>
              <div className="text-[11px] text-slate-600 dark:text-slate-400">
                {previewMerge.matchedUpdatedCount} correspondem à rota atual ·{' '}
                {previewMerge.unmatchedNewOrders.length} novos fora da rota atual
              </div>
            </div>
            <button
              type="button"
              onClick={() => setExtractedOrders([])}
              className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Limpar prévia
            </button>
          </div>

          <div className="overflow-x-auto max-h-56 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-[11px] text-slate-500 dark:text-slate-400 sticky top-0">
                <tr>
                  <th className="px-2.5 py-2 font-semibold">Código SPX</th>
                  <th className="px-2.5 py-2 font-semibold">Cliente</th>
                  <th className="px-2.5 py-2 font-semibold">Telefone</th>
                  <th className="px-2.5 py-2 font-semibold">Endereço</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {extractedOrders.map((o, idx) => (
                  <tr key={`${o.orderNumber}-${idx}`} className="text-slate-800 dark:text-slate-200">
                    <td className="px-2.5 py-2 font-mono text-[11px] whitespace-nowrap">
                      {o.orderNumber || '—'}
                    </td>
                    <td className="px-2.5 py-2 font-semibold">{o.buyerName || '—'}</td>
                    <td className="px-2.5 py-2 font-mono text-[11px] whitespace-nowrap text-emerald-700 dark:text-emerald-400">
                      {o.phone ? formatPhoneDisplay(o.phone) : 'Sem telefone'}
                    </td>
                    <td className="px-2.5 py-2 text-[11px] text-slate-600 dark:text-slate-400 max-w-[220px] truncate">
                      {[o.street, o.number, o.neighborhood].filter(Boolean).join(', ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {previewMerge.matchedUpdatedCount > 0 && (
              <button
                type="button"
                onClick={handleSyncToCurrentRoute}
                className="min-h-[40px] px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  Vincular {previewMerge.matchedUpdatedCount} Nomes/Telefones na Rota
                </span>
              </button>
            )}

            {previewMerge.unmatchedNewOrders.length > 0 && (
              <button
                type="button"
                onClick={handleAddUnmatchedToRoute}
                disabled={addingUnmatched}
                className="min-h-[40px] px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {addingUnmatched ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Plus className="w-4 h-4" />
                )}
                <span>
                  Adicionar {previewMerge.unmatchedNewOrders.length} Novos Pedidos na Rota
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSubTab('list')}
              className="min-h-[40px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ListChecks className="w-4 h-4 text-emerald-600" />
              <span>Gerar Lista de Contatos</span>
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: SHOPEE-STYLE ROUTE PDF + SHOPEE STANDARD EXCEL + CUSTOM LIST */}
      {subTab === 'list' && (
        <div className="space-y-4">
          {/* Selectable Fields & PDF Configuration Card */}
          <div className="p-4 rounded-xl bg-orange-50/50 dark:bg-orange-950/20 border border-orange-200 dark:border-orange-900/70 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-slate-950 dark:text-white flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-orange-600" />
                  <span>Personalizar Informações do Romaneio (PDF Estilo Shopee & Planilha)</span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                  Marque exatamente quais informações deseja baixar no <strong>PDF de Rota estilo Shopee</strong>, no <strong>Excel Padrão Shopee (.xlsx)</strong> ou na lista personalizada.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setActiveManifestFields(DEFAULT_MANIFEST_FIELDS)}
                  className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-orange-400 cursor-pointer"
                >
                  Padrão Shopee + Tel
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setActiveManifestFields(['stopNumber', 'orderNumber', 'buyerName', 'phone'])
                  }
                  className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-orange-400 cursor-pointer"
                >
                  Só Nome + Telefone
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setActiveManifestFields(MANIFEST_FIELD_OPTIONS.map((f) => f.key))
                  }
                  className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:border-orange-400 cursor-pointer"
                >
                  Todos ({MANIFEST_FIELD_OPTIONS.length})
                </button>
              </div>
            </div>

            {/* Selectable Field Checkboxes */}
            <div className="flex flex-wrap gap-1.5">
              {MANIFEST_FIELD_OPTIONS.map((field) => {
                const selected = activeManifestFields.includes(field.key);
                return (
                  <button
                    key={field.key}
                    type="button"
                    onClick={() => toggleManifestField(field.key)}
                    className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer border ${
                      selected
                        ? 'bg-orange-600 border-orange-600 text-white'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-orange-400'
                    }`}
                  >
                    {selected ? (
                      <CheckSquare className="w-3.5 h-3.5" />
                    ) : (
                      <Square className="w-3.5 h-3.5 opacity-60" />
                    )}
                    <span>{field.label}</span>
                  </button>
                );
              })}
            </div>

            {/* PDF Title + Orientation */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Título do Cabeçalho do PDF
                </label>
                <input
                  type="text"
                  value={pdfTitle}
                  onChange={(e) => setPdfTitle(e.target.value)}
                  className="w-full min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Orientação da Folha A4
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPdfOrientation('landscape')}
                    className={`min-h-[36px] rounded-lg text-xs font-bold cursor-pointer border ${
                      pdfOrientation === 'landscape'
                        ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-950 border-slate-900 dark:border-white'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    Paisagem
                  </button>
                  <button
                    type="button"
                    onClick={() => setPdfOrientation('portrait')}
                    className={`min-h-[36px] rounded-lg text-xs font-bold cursor-pointer border ${
                      pdfOrientation === 'portrait'
                        ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-950 border-slate-900 dark:border-white'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    Retrato
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Filter + Primary Export Buttons (PDF Shopee, Excel Padrão Shopee, Excel Custom, CSV, Copy, VCF) */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: `Todos (${unifiedContacts.length})` },
                  { id: 'with_phone', label: `Com telefone (${contactsWithPhoneCount})` },
                  {
                    id: 'missing_phone',
                    label: `Sem telefone (${unifiedContacts.length - contactsWithPhoneCount})`,
                  },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setContactFilter(f.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                    contactFilter === f.id
                      ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-950'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={filteredManifestRows.length === 0}
                onClick={() => {
                  downloadShopeeStyleRoutePdf({
                    rows: filteredManifestRows,
                    selectedFields: activeManifestFields,
                    orientation: pdfOrientation,
                    title: pdfTitle.trim() || 'ROMANEIO DE ROTA SPX — ENTREGAS E CONTATOS',
                    driverName,
                    totalStops: stops?.length || undefined,
                  });
                  setStatusMsg({
                    type: 'success',
                    text: `PDF de Rota (estilo Shopee + Nome/Telefone) gerado com ${filteredManifestRows.length} pacotes e ${activeManifestFields.length} colunas selecionadas.`,
                  });
                }}
                className="min-h-[36px] px-3.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Baixar PDF Rota (Estilo Shopee)</span>
              </button>

              <button
                type="button"
                disabled={filteredManifestRows.length === 0}
                onClick={() => {
                  downloadShopeeStandardXlsx(filteredManifestRows, activeManifestFields);
                  setStatusMsg({
                    type: 'success',
                    text: `Arquivo Excel no Padrão Oficial Shopee SPX (.xlsx) baixado com ${filteredManifestRows.length} linhas (Sequence, SPX TN, Buyer Name, Buyer Phone, Destination Address...).`,
                  });
                }}
                className="min-h-[36px] px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                title="Gera arquivo .xlsx com as colunas oficiais da Shopee SPX (Sequence, SPX TN, Buyer Name, Buyer Phone, Destination Address, Complemento, Bairro, Cidade, CEP, Latitude, Longitude)"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Excel Padrão Shopee (.xlsx)</span>
              </button>

              <button
                type="button"
                disabled={filteredManifestRows.length === 0}
                onClick={() => {
                  downloadCustomManifestXlsx(filteredManifestRows, activeManifestFields);
                  setStatusMsg({
                    type: 'success',
                    text: `Excel personalizado (.xlsx) baixado apenas com os ${activeManifestFields.length} campos marcados.`,
                  });
                }}
                className="min-h-[36px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                title="Baixa planilha contendo exclusivamente as colunas selecionadas acima"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Excel Só Selecionados</span>
              </button>

              <button
                type="button"
                disabled={filteredManifestRows.length === 0}
                onClick={() => {
                  downloadShopeeStandardCsv(filteredManifestRows, activeManifestFields);
                  setStatusMsg({
                    type: 'success',
                    text: `Arquivo CSV no Padrão Shopee SPX baixado com ${filteredManifestRows.length} linhas.`,
                  });
                }}
                className="min-h-[36px] px-2.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5" />
                <span>CSV Shopee</span>
              </button>

              <button
                type="button"
                disabled={filteredManifestRows.length === 0}
                onClick={handleCopyContactList}
                className="min-h-[36px] px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 text-slate-800 dark:text-slate-100 text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
              >
                {copiedListFeedback ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-slate-600" />
                )}
                <span>{copiedListFeedback ? 'Copiado!' : 'Copiar'}</span>
              </button>

              <button
                type="button"
                disabled={contactsWithPhoneCount === 0}
                onClick={() => {
                  downloadContactListVcf(filteredContacts);
                  setStatusMsg({
                    type: 'success',
                    text: 'Arquivo Agenda Celular (.vcf) baixado! Toque nele no celular para importar os clientes e vê-los por nome no WhatsApp.',
                  });
                }}
                className="min-h-[36px] px-2.5 rounded-lg bg-slate-700 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                title="Baixa arquivo vCard (.vcf) para salvar todos os clientes na agenda do celular e abrir no WhatsApp com nome"
              >
                <Contact className="w-3.5 h-3.5" />
                <span>Agenda (.vcf)</span>
              </button>
            </div>
          </div>

          {filteredContacts.length === 0 ? (
            <div className="p-6 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
              Nenhum contato neste filtro. Use a aba "1. Extrair Sem Print" para carregar contatos de arquivos, texto ou voz.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-[11px] text-slate-500 dark:text-slate-400 sticky top-0 z-10">
                  <tr>
                    <th className="px-3 py-2 font-semibold">#</th>
                    <th className="px-3 py-2 font-semibold">Nome do Cliente</th>
                    <th className="px-3 py-2 font-semibold">Telefone</th>
                    <th className="px-3 py-2 font-semibold">Código SPX</th>
                    <th className="px-3 py-2 font-semibold text-right">Contato</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                  {filteredContacts.map((c, idx) => (
                    <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-400 tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-bold text-slate-900 dark:text-white">{c.buyerName}</div>
                        {c.address && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[240px]">
                            {c.address}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] whitespace-nowrap">
                        {c.formattedPhone ? (
                          <span className="font-bold text-emerald-700 dark:text-emerald-400">
                            {c.formattedPhone}
                          </span>
                        ) : (
                          <span className="text-slate-400">Sem telefone</span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {c.orderNumber || '—'}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {c.phone ? (
                          <div className="inline-flex items-center gap-1.5">
                            <a
                              href={c.whatsappUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1"
                              title={`Enviar WhatsApp para ${c.buyerName}`}
                            >
                              <MessageCircle className="w-3 h-3" />
                              <span>Zap</span>
                            </a>
                            <a
                              href={`tel:${c.phone}`}
                              className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold inline-flex items-center gap-1"
                              title={`Ligar para ${c.buyerName}`}
                            >
                              <Phone className="w-3 h-3" />
                              <span>Ligar</span>
                            </a>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: FLOATING ANDROID OVERLAY (ANY APP -> SHOPEE EXCEL) & PYTHON ADB */}
      {subTab === 'code' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCodeFlavor('kotlin_accessibility')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                  codeFlavor === 'kotlin_accessibility'
                    ? 'bg-orange-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                Botão Flutuante Android (Qualquer App → Excel Shopee)
              </button>
              <button
                type="button"
                onClick={() => setCodeFlavor('python_adb')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                  codeFlavor === 'python_adb'
                    ? 'bg-orange-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                Python + ADB (Sem Root · Sem Print)
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleCopyScriptCode}
                className="min-h-[34px] px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copiedScriptFeedback ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400 dark:text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedScriptFeedback ? 'Copiado!' : 'Copiar Código'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  downloadTextFile(activeScriptFilename, activeScriptCode);
                  setStatusMsg({
                    type: 'success',
                    text: `Arquivo ${activeScriptFilename} baixado com sucesso.`,
                  });
                }}
                className="min-h-[34px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 text-slate-800 dark:text-slate-100 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Baixar {codeFlavor === 'python_adb' ? '.py' : '.kt'}</span>
              </button>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 space-y-1">
            {codeFlavor === 'kotlin_accessibility' ? (
              <>
                <div className="font-bold text-slate-900 dark:text-white">
                  Bolha Flutuante Nativa Android — Funciona sobre QUALQUER app aberto (SPX, ML Flex, Loggi, WhatsApp):
                </div>
                <p>
                  1. Fica flutuando na tela do celular (<span className="font-mono">SYSTEM_ALERT_WINDOW</span> + <span className="font-mono">AccessibilityService</span> sem trava de aplicativo).
                </p>
                <p>
                  2. Em qualquer tela aberta, toque em <strong>"+ Capturar Tela"</strong> (automático) ou <strong>"Selecionar Dados da Tela"</strong> para abrir caixinhas de marcação e escolher exatamente quais textos daquela tela deseja salvar.
                </p>
                <p>
                  3. Toque em <strong>"Excel Padrão Shopee (.xls)"</strong> para salvar direto em <strong>Downloads</strong> no formato oficial da Shopee (<span className="font-mono">Sequence, SPX TN, Buyer Name, Buyer Phone, Destination Address...</span>) e compartilhar no WhatsApp ou importar no Apoio ao Entregador.
                </p>
              </>
            ) : (
              <>
                <div className="font-bold text-slate-900 dark:text-white">
                  Extração direta do App SPX sem tirar print ({SPX_ANDROID_PACKAGE}):
                </div>
                <p>
                  1. Conecte o Android via USB (ou ADB sem fio) com <strong>Depuração USB</strong> ativa e rode <span className="font-mono font-semibold">python spx_extrator_adb.py</span>.
                </p>
                <p>
                  2. Ele lê a árvore de textos direta da tela do app SPX via <span className="font-mono">uiautomator</span> (sem imagens/prints e sem root) e gera <span className="font-mono">lista_contatos_spx.csv</span>, <span className="font-mono">contatos_spx_whatsapp.vcf</span> e <span className="font-mono">colar_no_rotavoz.txt</span>.
                </p>
              </>
            )}
          </div>

          <pre className="p-3.5 rounded-xl bg-slate-950 text-slate-100 text-[11px] font-mono overflow-x-auto max-h-72 overflow-y-auto border border-slate-800 leading-relaxed">
            <code>{activeScriptCode}</code>
          </pre>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
            <span>
              Quer usar agora mesmo no navegador/tela dividida sem compilar APK?
            </span>
            {onToggleFloatingCollector && (
              <button
                type="button"
                onClick={onToggleFloatingCollector}
                className="font-bold text-orange-600 hover:underline cursor-pointer"
              >
                Abrir Ferramenta Flutuante Web agora →
              </button>
            )}
          </div>
        </div>
      )}

      {statusMsg.text && (
        <div
          className={`p-3 rounded-lg text-xs flex items-center gap-2 ${
            statusMsg.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
              : statusMsg.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
              : 'bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800'
          }`}
        >
          {statusMsg.type === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}
    </section>
  );
};
