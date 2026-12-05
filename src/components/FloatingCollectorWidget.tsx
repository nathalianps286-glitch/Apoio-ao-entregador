import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ClipboardPaste,
  FileSpreadsheet,
  FileText,
  Mic,
  MicOff,
  Minimize2,
  X,
  ExternalLink,
  Layers,
  SlidersHorizontal,
  CheckSquare,
  Square,
  Plus,
  Copy,
  Check,
  GripHorizontal,
  Trash2,
} from 'lucide-react';
import { DeliveryPackage, GroupedStop } from '../types/logistics';
import { getSpxAppLaunchUrl, SpxExtractedOrder } from '../utils/spxPartnerBridge';
import {
  extractContactsFromPlainOrHtml,
  parseSpokenContact,
} from '../utils/zeroPrintContactExtractor';
import {
  buildManifestRows,
  DEFAULT_MANIFEST_FIELDS,
  downloadShopeeStandardXlsx,
  downloadShopeeStyleRoutePdf,
  formatCustomManifestText,
  RouteManifestFieldKey,
} from '../utils/shopeeStylePdfGenerator';

const SCREEN_CAPTURE_FIELD_OPTIONS: Array<{
  key: RouteManifestFieldKey;
  shortLabel: string;
}> = [
  { key: 'orderNumber', shortLabel: 'Cód. SPX' },
  { key: 'buyerName', shortLabel: 'Nome' },
  { key: 'phone', shortLabel: 'Telefone' },
  { key: 'address', shortLabel: 'Endereço' },
  { key: 'complement', shortLabel: 'Compl.' },
  { key: 'neighborhoodCity', shortLabel: 'Bairro/Cid.' },
  { key: 'cep', shortLabel: 'CEP' },
  { key: 'notes', shortLabel: 'Obs.' },
];

interface FloatingCollectorWidgetProps {
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  routePackages: DeliveryPackage[];
  stops: GroupedStop[];
  driverName: string;
  collectedOrders: SpxExtractedOrder[];
  onClearCollectedOrders?: () => void;
  selectedFields?: RouteManifestFieldKey[];
  onChangeSelectedFields?: (fields: RouteManifestFieldKey[]) => void;
  onCapturedOrders?: (orders: SpxExtractedOrder[]) => void;
}

export const FloatingCollectorWidget: React.FC<FloatingCollectorWidgetProps> = ({
  isOpen,
  onOpen,
  onClose,
  routePackages,
  stops,
  driverName,
  collectedOrders,
  onClearCollectedOrders,
  selectedFields = DEFAULT_MANIFEST_FIELDS,
  onChangeSelectedFields,
  onCapturedOrders,
}) => {
  const [showFieldPicker, setShowFieldPicker] = useState(false);
  const [showManualScreenPicker, setShowManualScreenPicker] = useState(false);
  const [screenRawText, setScreenRawText] = useState('');
  const [selectedScreenLines, setSelectedScreenLines] = useState<Record<number, boolean>>({});
  const [quickPasteValue, setQuickPasteValue] = useState('');
  const [autoCaptureOnFocus, setAutoCaptureOnFocus] = useState(true);
  const [isListening, setIsListening] = useState(false);
  const [copiedFeedback, setCopiedFeedback] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'info' | 'warn'; msg: string } | null>(null);

  // Draggable FAB position (offset from bottom-right)
  const [fabOffset, setFabOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStateRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, origX: 0, origY: 0 });

  const lastClipRef = useRef('');
  const quickPasteInputRef = useRef<HTMLTextAreaElement>(null);
  const manualTextareaRef = useRef<HTMLTextAreaElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recRef = useRef<any>(null);

  const showToast = useCallback((msg: string, type: 'ok' | 'info' | 'warn' = 'ok') => {
    setToast({ type, msg });
    window.setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, 3600);
  }, []);

  const toggleField = (key: RouteManifestFieldKey) => {
    const exists = selectedFields.includes(key);
    const next = exists
      ? selectedFields.filter((f) => f !== key)
      : [...selectedFields, key];
    if (next.length === 0) {
      showToast('Mantenha pelo menos 1 campo marcado.', 'warn');
      return;
    }
    onChangeSelectedFields?.(next);
  };

  /** Filter each captured order so only the fields selected by the user for this screen are kept */
  const applyFieldMask = useCallback(
    (order: SpxExtractedOrder): SpxExtractedOrder => {
      const keep = (k: RouteManifestFieldKey) => selectedFields.includes(k);
      return {
        orderNumber: keep('orderNumber') ? order.orderNumber : '',
        buyerName: keep('buyerName') ? order.buyerName : '',
        phone: keep('phone') ? order.phone : '',
        street: keep('address') ? order.street : '',
        number: keep('address') ? order.number : '',
        complement: keep('complement') ? order.complement : '',
        neighborhood: keep('neighborhoodCity') ? order.neighborhood : '',
        city: keep('neighborhoodCity') ? order.city : '',
        cep: keep('cep') ? order.cep : '',
        notes: keep('notes') ? order.notes : '',
      };
    },
    [selectedFields]
  );

  const addCaptured = useCallback(
    (items: SpxExtractedOrder[]) => {
      const masked = items
        .map(applyFieldMask)
        .filter((o) =>
          Boolean(
            o.orderNumber ||
              o.buyerName ||
              o.phone ||
              o.street ||
              o.complement ||
              o.neighborhood ||
              o.cep ||
              o.notes
          )
        );
      if (masked.length === 0) return 0;
      onCapturedOrders?.(masked);
      return masked.length;
    },
    [applyFieldMask, onCapturedOrders]
  );

  const openLinePickerWithText = useCallback((text: string) => {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    setScreenRawText(text);
    const initSel: Record<number, boolean> = {};
    lines.forEach((_, i) => {
      initSel[i] = true;
    });
    setSelectedScreenLines(initSel);
    setShowManualScreenPicker(true);
    window.setTimeout(() => manualTextareaRef.current?.focus(), 60);
  }, []);

  const processIncomingText = useCallback(
    (rawText: string, openPickerOnFallback = true) => {
      const text = rawText.trim();
      if (!text) return false;
      const parsed = extractContactsFromPlainOrHtml(text);
      if (parsed.length > 0) {
        const count = addCaptured(parsed);
        if (count > 0) {
          showToast(
            `+${count} salvo (${parsed[0].buyerName || parsed[0].phone || parsed[0].orderNumber})`,
            'ok'
          );
          return true;
        }
        showToast('Os campos encontrados estão desmarcados acima. Marque os campos desejados.', 'warn');
        setShowFieldPicker(true);
        return false;
      }
      if (openPickerOnFallback) {
        openLinePickerWithText(text);
        showToast('Marque abaixo exatamente quais linhas desta tela deseja salvar.', 'info');
      }
      return false;
    },
    [addCaptured, openLinePickerWithText, showToast]
  );

  const readClipboardNow = useCallback(
    async (silentIfSame = false) => {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        if (!silentIfSame) {
          quickPasteInputRef.current?.focus();
          showToast('Segure no campo "Cole aqui" abaixo e toque em Colar.', 'info');
        }
        return;
      }
      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (!text) {
          if (!silentIfSame) {
            quickPasteInputRef.current?.focus();
            showToast('Área de transferência vazia. Copie o contato no SPX e cole aqui.', 'info');
          }
          return;
        }
        if (silentIfSame && text === lastClipRef.current) return;
        lastClipRef.current = text;
        processIncomingText(text, !silentIfSame);
      } catch {
        // Browsers inside iframes or mobile Safari/Chrome often block async clipboard.readText().
        // Focus the always-working native paste input so the user can paste immediately in 1 tap!
        if (!silentIfSame) {
          quickPasteInputRef.current?.focus();
          showToast('Navegador bloqueou leitura direta. Segure no campo abaixo e toque em Colar.', 'info');
        }
      }
    },
    [processIncomingText, showToast]
  );

  const handleLoadClipboardIntoLinePicker = async () => {
    const nextOpen = !showManualScreenPicker;
    setShowManualScreenPicker(nextOpen);
    if (nextOpen) {
      if (navigator.clipboard?.readText) {
        try {
          const text = (await navigator.clipboard.readText()).trim();
          if (text) {
            openLinePickerWithText(text);
            return;
          }
        } catch {
          // fall through to manual paste
        }
      }
      window.setTimeout(() => manualTextareaRef.current?.focus(), 60);
    }
  };

  const screenLines = useMemo(
    () =>
      screenRawText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean),
    [screenRawText]
  );

  const handleConfirmSelectedScreenLines = () => {
    const chosen = screenLines.filter((_, idx) => selectedScreenLines[idx] !== false);
    if (chosen.length === 0) {
      showToast('Marque pelo menos 1 linha da tela.', 'warn');
      return;
    }
    const joined = chosen.join('\n');
    const parsed = extractContactsFromPlainOrHtml(joined);
    if (parsed.length > 0) {
      const saved = addCaptured(parsed);
      showToast(
        saved > 0
          ? `+${saved} registro(s) salvo(s) com os dados selecionados!`
          : 'Marque os campos desejados em "Dados a obter desta tela".',
        saved > 0 ? 'ok' : 'warn'
      );
    } else {
      addCaptured([
        {
          orderNumber: '',
          buyerName: chosen[0] || 'Registro da Tela',
          phone: '',
          street: chosen[1] || '',
          number: '',
          complement: '',
          neighborhood: '',
          city: '',
          cep: '',
          notes: chosen.slice(2).join(' | '),
        },
      ]);
      showToast('Dados selecionados desta tela salvos na lista!', 'ok');
    }
    setScreenRawText('');
    setSelectedScreenLines({});
    setShowManualScreenPicker(false);
  };

  useEffect(() => {
    if (!isOpen || !autoCaptureOnFocus) return;
    const onFocus = () => {
      void readClipboardNow(true);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [isOpen, autoCaptureOnFocus, readClipboardNow]);

  useEffect(() => {
    return () => recRef.current?.stop?.();
  }, []);

  const toggleVoice = () => {
    if (isListening) {
      try {
        recRef.current?.stop?.();
      } catch {
        // ignore
      }
      setIsListening(false);
      showToast('Microfone pausado.', 'info');
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      showToast('Ditado por voz não disponível neste navegador. Use Chrome no Android.', 'warn');
      return;
    }
    try {
      const rec = new SpeechRec();
      rec.lang = 'pt-BR';
      rec.continuous = false;
      rec.interimResults = false;
      rec.onstart = () => {
        setIsListening(true);
        showToast('Ouvindo... Fale nome e telefone com DDD.', 'info');
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      rec.onresult = (ev: any) => {
        const spoken = String(ev?.results?.[0]?.[0]?.transcript || '').trim();
        const parsed = parseSpokenContact(spoken);
        if (parsed) {
          addCaptured([parsed]);
          showToast(
            `Salvo por voz: ${parsed.buyerName}${parsed.phone ? ` · ${parsed.phone}` : ''}`,
            'ok'
          );
        } else if (spoken) {
          showToast(`Ouvido "${spoken}", mas faltou nome ou telefone.`, 'warn');
        }
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      rec.onerror = (ev: any) => {
        setIsListening(false);
        const code = String(ev?.error || '');
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          showToast('Permissão de microfone bloqueada. Libere o microfone no navegador.', 'warn');
        } else if (code === 'no-speech') {
          showToast('Nenhuma voz detectada. Toque em Falar e tente novamente.', 'info');
        } else {
          showToast('Não foi possível ativar o microfone agora.', 'warn');
        }
      };
      rec.onend = () => setIsListening(false);
      recRef.current = rec;
      rec.start();
    } catch {
      setIsListening(false);
      showToast('Não foi possível iniciar o reconhecimento de voz neste aparelho.', 'warn');
    }
  };

  const manifestRows = useMemo(
    () => buildManifestRows(routePackages, stops, collectedOrders),
    [routePackages, stops, collectedOrders]
  );

  // Keep fresh refs for PiP window callbacks
  const latestExportRef = useRef({
    manifestRows,
    selectedFields,
    driverName,
    stopsCount: stops.length,
    readClipboardNow,
  });
  latestExportRef.current = {
    manifestRows,
    selectedFields,
    driverName,
    stopsCount: stops.length,
    readClipboardNow,
  };

  const handleDownloadShopeeExcel = useCallback(() => {
    const rows = latestExportRef.current.manifestRows;
    if (rows.length === 0) {
      showToast('Capture pelo menos 1 contato ou importe uma rota.', 'warn');
      return;
    }
    try {
      downloadShopeeStandardXlsx(rows, latestExportRef.current.selectedFields);
      showToast(`Excel Padrão Shopee (.xlsx) gerado com ${rows.length} linhas!`, 'ok');
    } catch {
      showToast('Falha ao baixar Excel. Tente o botão Copiar Lista.', 'warn');
    }
  }, [showToast]);

  const handleDownloadPdf = useCallback(() => {
    const rows = latestExportRef.current.manifestRows;
    if (rows.length === 0) {
      showToast('Capture pelo menos 1 contato ou importe uma rota.', 'warn');
      return;
    }
    try {
      downloadShopeeStyleRoutePdf({
        rows,
        selectedFields: latestExportRef.current.selectedFields,
        orientation: 'landscape',
        driverName: latestExportRef.current.driverName,
        totalStops: latestExportRef.current.stopsCount || undefined,
      });
      showToast(`PDF de rota estilo Shopee gerado com ${rows.length} linhas!`, 'ok');
    } catch {
      showToast('Falha ao gerar PDF. Tente novamente.', 'warn');
    }
  }, [showToast]);

  const handleCopyList = useCallback(async () => {
    if (manifestRows.length === 0) {
      showToast('Nenhum dado na lista ainda.', 'warn');
      return;
    }
    const text = formatCustomManifestText(manifestRows, selectedFields);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFeedback(true);
      showToast(`Lista com ${manifestRows.length} registros copiada!`, 'ok');
      window.setTimeout(() => setCopiedFeedback(false), 2000);
    } catch {
      // Fallback copy via temporary textarea (works in iframes where clipboard.writeText is blocked)
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        setCopiedFeedback(true);
        showToast(`Lista com ${manifestRows.length} registros copiada!`, 'ok');
        window.setTimeout(() => setCopiedFeedback(false), 2000);
      } catch {
        showToast('Use os botões Excel Shopee ou PDF Rota para baixar o arquivo.', 'warn');
      }
    }
  }, [manifestRows, selectedFields, showToast]);

  // Optional Chrome Document Picture-in-Picture floating window (Desktop Chrome / Edge)
  const handleOpenBrowserPip = async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dpip = (window as any).documentPictureInPicture;
    if (!dpip || typeof dpip.requestWindow !== 'function') {
      showToast(
        'No celular Android, use Tela Dividida com o SPX ou baixe o Código Flutuante Android na aba 3.',
        'info'
      );
      return;
    }
    try {
      const pipWin = await dpip.requestWindow({ width: 330, height: 300 });
      pipWin.document.body.style.cssText =
        'margin:0;padding:12px;font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;flex-direction:column;gap:8px;';
      const activeLabels = SCREEN_CAPTURE_FIELD_OPTIONS.filter((f) =>
        selectedFields.includes(f.key)
      )
        .map((f) => f.shortLabel)
        .join(', ');
      pipWin.document.body.innerHTML = `
        <div style="font-weight:800;font-size:13px;color:#fb923c;">Coletor Flutuante · Padrão Shopee</div>
        <div style="font-size:11px;color:#cbd5e1;">Campos ativos: <strong style="color:#fff;">${activeLabels || 'Todos'}</strong></div>
        <button id="pip-paste" style="padding:10px;border:none;border-radius:8px;background:#059669;color:#fff;font-weight:700;cursor:pointer;">+ Capturar da Tela (Colar)</button>
        <div style="display:flex;gap:6px;">
          <button id="pip-xlsx" style="flex:1;padding:9px;border:none;border-radius:8px;background:#2563eb;color:#fff;font-weight:700;cursor:pointer;">Excel Shopee</button>
          <button id="pip-pdf" style="flex:1;padding:9px;border:none;border-radius:8px;background:#ea580c;color:#fff;font-weight:700;cursor:pointer;">PDF Rota</button>
        </div>
        <div id="pip-status" style="font-size:11px;color:#86efac;">${manifestRows.length} registros prontos</div>
      `;
      pipWin.document.getElementById('pip-paste')?.addEventListener('click', () => {
        void latestExportRef.current.readClipboardNow(false);
      });
      pipWin.document.getElementById('pip-xlsx')?.addEventListener('click', () => {
        handleDownloadShopeeExcel();
      });
      pipWin.document.getElementById('pip-pdf')?.addEventListener('click', () => {
        handleDownloadPdf();
      });
    } catch {
      showToast(
        'Janela externa bloqueada nesta visualização. Use este painel flutuante aqui ou Tela Dividida no celular.',
        'info'
      );
    }
  };

  const wasDraggedRef = useRef(false);

  // Pointer drag handlers for the Floating Action Bubble (FAB)
  const handleFabPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    wasDraggedRef.current = false;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture is unsupported
    }
    dragStateRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: fabOffset.x,
      origY: fabOffset.y,
    };
  };

  const handleFabPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
      st.moved = true;
      wasDraggedRef.current = true;
    }
    if (!st.moved) return;
    const maxLeft = Math.max(0, window.innerWidth - 170);
    const maxUp = Math.max(0, window.innerHeight - 150);
    const nextX = Math.max(-maxLeft, Math.min(0, st.origX + dx));
    const nextY = Math.max(-maxUp, Math.min(0, st.origY + dy));
    setFabOffset({ x: nextX, y: nextY });
  };

  const handleFabPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    st.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleFabClick = () => {
    if (wasDraggedRef.current) {
      wasDraggedRef.current = false;
      return;
    }
    onOpen();
  };

  // ALWAYS-AVAILABLE DRAGGABLE FLOATING BUTTON WHEN PANEL IS CLOSED
  if (!isOpen) {
    return (
      <button
        type="button"
        onPointerDown={handleFabPointerDown}
        onPointerMove={handleFabPointerMove}
        onPointerUp={handleFabPointerUp}
        onClick={handleFabClick}
        style={{
          transform: `translate3d(${fabOffset.x}px, ${fabOffset.y}px, 0)`,
          touchAction: 'none',
        }}
        className="fixed bottom-20 md:bottom-5 right-4 z-[90] flex items-center gap-2 bg-orange-600 hover:bg-orange-700 active:scale-95 text-white rounded-full shadow-2xl px-3.5 py-2.5 border-2 border-white/80 dark:border-slate-900 cursor-grab active:cursor-grabbing select-none transition-colors"
        title="Abrir Coletor Flutuante (Excel Padrão Shopee & PDF Rota) — arraste para mover"
        aria-label="Abrir Coletor Flutuante"
      >
        <GripHorizontal className="w-3.5 h-3.5 opacity-75 shrink-0" />
        <Layers className="w-4 h-4 shrink-0" />
        <span className="text-xs font-extrabold whitespace-nowrap">
          Flutuante ({manifestRows.length})
        </span>
      </button>
    );
  }

  return (
    <div className="fixed bottom-20 md:bottom-5 right-3 left-3 sm:left-auto sm:right-4 sm:w-[355px] max-h-[76dvh] z-[100] flex flex-col rounded-2xl bg-slate-950 text-white border border-slate-700 shadow-2xl overflow-hidden">
      {/* Header */}
      <div className="px-3.5 py-2.5 bg-orange-600 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Layers className="w-4 h-4 shrink-0" />
          <span className="text-xs font-extrabold truncate">
            Coletor Flutuante ({manifestRows.length})
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void handleOpenBrowserPip()}
            className="px-1.5 py-0.5 rounded hover:bg-orange-700 text-[10px] font-bold cursor-pointer"
            title="Abrir janela flutuante externa (Picture-in-Picture no Chrome)"
          >
            PiP
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-orange-700 cursor-pointer"
            title="Minimizar para bolha flutuante"
            aria-label="Minimizar coletor flutuante"
          >
            <Minimize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-orange-700 cursor-pointer"
            title="Fechar painel flutuante"
            aria-label="Fechar painel flutuante"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-3 space-y-2.5 text-xs overflow-y-auto overscroll-contain">
        {/* Per-Screen Selectable Data Fields */}
        <div className="rounded-xl bg-slate-900 border border-slate-800 p-2 space-y-1.5">
          <button
            type="button"
            onClick={() => setShowFieldPicker((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] font-bold text-slate-200 cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <SlidersHorizontal className="w-3 h-3 text-orange-400" />
              <span>Dados a obter desta tela ({selectedFields.length})</span>
            </span>
            <span className="text-[10px] text-orange-400">
              {showFieldPicker ? 'Ocultar' : 'Alterar'}
            </span>
          </button>

          {showFieldPicker && (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {SCREEN_CAPTURE_FIELD_OPTIONS.map((opt) => {
                const active = selectedFields.includes(opt.key);
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => toggleField(opt.key)}
                    className={`px-2 py-1 rounded-md text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                      active
                        ? 'bg-orange-600 text-white'
                        : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {active ? (
                      <CheckSquare className="w-2.5 h-2.5" />
                    ) : (
                      <Square className="w-2.5 h-2.5" />
                    )}
                    <span>{opt.shortLabel}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Always-working Multiline Batch Paste Field (accepts 1 or dozens of contacts at once!) */}
        <div className="flex items-start gap-1.5">
          <textarea
            ref={quickPasteInputRef}
            rows={2}
            value={quickPasteValue}
            onChange={(e) => setQuickPasteValue(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData?.getData('text') || '';
              if (pasted.trim()) {
                e.preventDefault();
                processIncomingText(pasted, true);
                setQuickPasteValue('');
              }
            }}
            placeholder="Cole 1 ou VÁRIOS contatos de uma vez (uma lista inteira)..."
            className="flex-1 min-w-0 px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500 resize-none leading-snug"
          />
          {quickPasteValue.trim() && (
            <button
              type="button"
              onClick={() => {
                processIncomingText(quickPasteValue, true);
                setQuickPasteValue('');
              }}
              className="min-h-[44px] px-2.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs cursor-pointer shrink-0 inline-flex items-center justify-center"
              title="Extrair todos os contatos colados/digitados"
            >
              <Plus className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Capture Controls */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => void readClipboardNow(false)}
            className="min-h-[36px] px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
            <span>Colar 1-Toque</span>
          </button>
          <button
            type="button"
            onClick={toggleVoice}
            className={`min-h-[36px] px-2.5 rounded-lg font-bold inline-flex items-center justify-center gap-1 cursor-pointer ${
              isListening
                ? 'bg-rose-600 text-white animate-pulse'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
            }`}
          >
            {isListening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
            <span>{isListening ? 'Parar' : 'Falar'}</span>
          </button>
        </div>

        {/* Interactive per-screen line selector */}
        <button
          type="button"
          onClick={() => void handleLoadClipboardIntoLinePicker()}
          className="w-full min-h-[32px] px-2.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <CheckSquare className="w-3.5 h-3.5 text-amber-400" />
          <span>
            {showManualScreenPicker
              ? 'Fechar Seletor de Linhas da Tela'
              : 'Escolher Informações Específicas da Tela'}
          </span>
        </button>

        {showManualScreenPicker && (
          <div className="rounded-xl bg-slate-900 border border-slate-700 p-2 space-y-2">
            <textarea
              ref={manualTextareaRef}
              rows={2}
              value={screenRawText}
              onChange={(e) => {
                const val = e.target.value;
                setScreenRawText(val);
                const next: Record<number, boolean> = {};
                val
                  .split(/\r?\n/)
                  .map((l) => l.trim())
                  .filter(Boolean)
                  .forEach((_, idx) => {
                    next[idx] = true;
                  });
                setSelectedScreenLines(next);
              }}
              placeholder="Cole o texto da tela/página aqui para marcar só as linhas que quer..."
              className="w-full rounded-md bg-slate-950 border border-slate-700 p-1.5 text-[11px] text-slate-100 font-mono focus:outline-none focus:ring-1 focus:ring-orange-500"
            />
            {screenLines.length > 0 && (
              <div className="max-h-28 overflow-y-auto space-y-1">
                {screenLines.map((line, idx) => {
                  const checked = selectedScreenLines[idx] !== false;
                  return (
                    <label
                      key={idx}
                      className="flex items-start gap-1.5 text-[10px] text-slate-200 cursor-pointer bg-slate-950/70 rounded px-1.5 py-1"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedScreenLines((prev) => ({
                            ...prev,
                            [idx]: !checked,
                          }))
                        }
                        className="mt-0.5 accent-orange-500"
                      />
                      <span className="truncate">{line}</span>
                    </label>
                  );
                })}
              </div>
            )}
            <button
              type="button"
              onClick={handleConfirmSelectedScreenLines}
              disabled={screenLines.length === 0}
              className="w-full min-h-[30px] rounded-md bg-orange-600 hover:bg-orange-700 text-white text-[11px] font-bold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <Plus className="w-3 h-3" />
              <span>Salvar Dados Selecionados</span>
            </button>
          </div>
        )}

        <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={autoCaptureOnFocus}
            onChange={(e) => setAutoCaptureOnFocus(e.target.checked)}
            className="rounded accent-emerald-500 w-3.5 h-3.5"
          />
          <span>Auto-capturar ao voltar de outro app</span>
        </label>

        {/* Export Actions: Padrão Shopee Excel + PDF Rota + Copy */}
        <div className="grid grid-cols-3 gap-1.5 pt-1.5 border-t border-slate-800">
          <button
            type="button"
            onClick={handleDownloadShopeeExcel}
            className="min-h-[38px] px-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold inline-flex items-center justify-center gap-1 cursor-pointer text-[11px]"
            title="Baixa planilha .xlsx no padrão oficial Shopee SPX com os campos selecionados"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
            <span>Excel</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadPdf}
            className="min-h-[38px] px-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-bold inline-flex items-center justify-center gap-1 cursor-pointer text-[11px]"
            title="Baixa PDF de rota estilo Shopee com Nome, Telefone e campos selecionados"
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span>PDF</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopyList()}
            className="min-h-[38px] px-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold inline-flex items-center justify-center gap-1 cursor-pointer text-[11px]"
            title="Copiar lista personalizada"
          >
            {copiedFeedback ? (
              <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <Copy className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{copiedFeedback ? 'OK' : 'Copiar'}</span>
          </button>
        </div>

        {/* Footer info & SPX quick link */}
        <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
          <div className="inline-flex items-center gap-1.5">
            <span>+{collectedOrders.length} capturados</span>
            {collectedOrders.length > 0 && onClearCollectedOrders && (
              <button
                type="button"
                onClick={() => {
                  onClearCollectedOrders();
                  showToast('Lista de capturados limpa.', 'info');
                }}
                className="text-slate-500 hover:text-rose-400 cursor-pointer"
                title="Limpar capturados"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </div>
          <a
            href={getSpxAppLaunchUrl()}
            target="_blank"
            rel="noopener noreferrer"
            className="text-orange-400 hover:underline inline-flex items-center gap-0.5 font-semibold"
          >
            <span>Abrir SPX</span>
            <ExternalLink className="w-2.5 h-2.5" />
          </a>
        </div>

        {toast && (
          <div
            className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium ${
              toast.type === 'warn'
                ? 'bg-amber-950/70 border-amber-700 text-amber-200'
                : toast.type === 'info'
                ? 'bg-slate-900 border-blue-700 text-blue-200'
                : 'bg-slate-900 border-emerald-700 text-emerald-300'
            }`}
          >
            {toast.msg}
          </div>
        )}
      </div>
    </div>
  );
};
