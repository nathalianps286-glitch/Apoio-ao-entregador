import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  X,
  Upload,
  Loader2,
  CheckCircle2,
  ScanLine,
  Mic,
  AlertCircle,
  Phone,
  MapPin,
  FileText,
} from 'lucide-react';
import {
  DeliveryPackage,
  DeliveryPlatform,
  GroupedStop,
  VehicleZoneConfig,
  VehicleZoneId,
} from '../types/logistics';
import { cleanPhone, parseBrazilianAddressString } from '../utils/spreadsheetParser';
import { sanitizeUserFacingError } from '../utils/errorSanitizer';

interface PackageScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  existingPackages: DeliveryPackage[];
  stops: GroupedStop[];
  zones: VehicleZoneConfig[];
  onAssignExistingZone: (pkgId: string, zoneId: VehicleZoneId) => void;
  onEnrichExistingPackage?: (pkgId: string, patch: Partial<DeliveryPackage>) => void;
  onAddScannedPackage: (pkg: DeliveryPackage) => void;
  onSpeakFeedback: (text: string) => void;
  onQuotaExceeded?: () => void;
}

interface ScannedFields {
  orderNumber: string;
  buyerName: string;
  phone: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  cep: string;
  platform: DeliveryPlatform;
  notes: string;
}

export const PackageScannerModal: React.FC<PackageScannerModalProps> = ({
  isOpen,
  onClose,
  existingPackages,
  stops,
  zones,
  onAssignExistingZone,
  onEnrichExistingPackage,
  onAddScannedPackage,
  onSpeakFeedback,
  onQuotaExceeded,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [previewImg, setPreviewImg] = useState<string | null>(null);
  const [quickCodeInput, setQuickCodeInput] = useState('');

  const [matchedPkg, setMatchedPkg] = useState<DeliveryPackage | null>(null);
  const [selectedZone, setSelectedZone] = useState<VehicleZoneId>('trunk_front');
  const [extracted, setExtracted] = useState<ScannedFields | null>(null);
  const [detectedKeys, setDetectedKeys] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      setPreviewImg(null);
      setExtracted(null);
      setMatchedPkg(null);
      setDetectedKeys([]);
      setScanError('');
      setCameraError('');
    }
    return () => stopCamera();
  }, [isOpen]);

  if (!isOpen) return null;

  const startCamera = async () => {
    setCameraError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      setCameraError(
        'Câmera não disponível ou sem permissão. Você pode enviar uma foto da etiqueta ou digitar o código de rastreio abaixo.'
      );
    }
  };

  const normalizeName = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

  const findExistingMatch = (orderNumber: string, street: string, number: string) => {
    const cleanCode = orderNumber.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (cleanCode.length >= 3) {
      const byCode = existingPackages.find((p) => {
        const pkgCode = p.orderNumber.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!pkgCode) return false;
        return (
          pkgCode === cleanCode ||
          (cleanCode.length >= 5 && pkgCode.includes(cleanCode)) ||
          (pkgCode.length >= 5 && cleanCode.includes(pkgCode))
        );
      });
      if (byCode) return byCode;
    }
    if (street.trim() && number.trim() && number.trim().toUpperCase() !== 'S/N') {
      const normStreet = normalizeName(street);
      const normNum = number.trim().toLowerCase();
      if (normStreet.length >= 4) {
        return (
          existingPackages.find((p) => {
            const pStreet = normalizeName(p.street);
            return (
              (pStreet.includes(normStreet) || normStreet.includes(pStreet)) &&
              p.number.trim().toLowerCase() === normNum
            );
          }) || null
        );
      }
    }
    return null;
  };

  const normalizeUploadedImage = (file: File): Promise<{ dataUrl: string; mimeType: string }> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Falha ao carregar imagem da etiqueta.'));
      reader.onload = () => {
        const rawDataUrl = String(reader.result || '');
        const img = new Image();
        img.onload = () => {
          const maxDim = 1800;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = canvasRef.current || document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve({ dataUrl: rawDataUrl, mimeType: file.type || 'image/jpeg' });
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          resolve({
            dataUrl: canvas.toDataURL('image/jpeg', 0.9),
            mimeType: 'image/jpeg',
          });
        };
        img.onerror = () => resolve({ dataUrl: rawDataUrl, mimeType: file.type || 'image/jpeg' });
        img.src = rawDataUrl;
      };
      reader.readAsDataURL(file);
    });

  const analyzeImageBase64 = async (dataUrl: string, mimeType: string) => {
    setScanning(true);
    setScanError('');
    setMatchedPkg(null);
    setExtracted(null);
    setDetectedKeys([]);

    try {
      const resp = await fetch('/api/scan-package', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: dataUrl, mimeType }),
      });

      const json = (await resp.json()) as {
        data?: Partial<ScannedFields>;
        error?: string;
      };

      if (!resp.ok || !json.data) {
        throw new Error(
          sanitizeUserFacingError(
            json.error,
            'Leitura automática por foto indisponível no momento. Use o preenchimento manual abaixo ou localize pelo código.'
          )
        );
      }

      const raw = json.data;
      let rawStreet = (raw.street || '').trim();
      let rawNumber = (raw.number || '').trim();
      let rawComplement = (raw.complement || '').trim();
      let rawNeighborhood = (raw.neighborhood || '').trim();
      let rawCity = (raw.city || '').trim();
      let rawCep = (raw.cep || '').trim();

      // Safety net: if street contains a combined address line (e.g., "Rua X, 123 - Apto 45") and number is missing or S/N, parse it
      if (rawStreet && (!rawNumber || rawNumber.toUpperCase() === 'S/N' || /,|\b\d+\b/.test(rawStreet))) {
        const parsedAddr = parseBrazilianAddressString(
          [rawStreet, rawNumber && rawNumber !== 'S/N' ? rawNumber : '', rawComplement]
            .filter(Boolean)
            .join(', ')
        );
        if (parsedAddr.street) rawStreet = parsedAddr.street;
        if ((!rawNumber || rawNumber.toUpperCase() === 'S/N') && parsedAddr.number && parsedAddr.number !== 'S/N') {
          rawNumber = parsedAddr.number;
        }
        if (!rawComplement && parsedAddr.complement) rawComplement = parsedAddr.complement;
        if (!rawNeighborhood && parsedAddr.neighborhood) rawNeighborhood = parsedAddr.neighborhood;
        if (!rawCity && parsedAddr.city) rawCity = parsedAddr.city;
        if (!rawCep && parsedAddr.cep) rawCep = parsedAddr.cep;
      }

      // Record which fields were genuinely detected on the printed label
      const foundBadges: string[] = [];
      if (raw.orderNumber?.trim()) foundBadges.push('Nº Pedido');
      if (raw.buyerName?.trim()) foundBadges.push('Cliente');
      if (raw.phone?.trim()) foundBadges.push('Telefone');
      if (rawStreet) foundBadges.push('Rua');
      if (rawNumber && rawNumber.toUpperCase() !== 'S/N') foundBadges.push('Número');
      if (rawComplement) foundBadges.push('Complemento');
      if (rawNeighborhood) foundBadges.push('Bairro');
      if (rawCity) foundBadges.push('Cidade');
      if (rawCep) foundBadges.push('CEP');
      setDetectedKeys(foundBadges);

      // Default city from existing route packages if label omitted city
      const defaultRouteCity =
        existingPackages.find((p) => p.city && p.city.trim())?.city || 'São Paulo - SP';

      const fields: ScannedFields = {
        orderNumber: (raw.orderNumber || '').trim() || `BR${Date.now().toString().slice(-9)}SPX`,
        buyerName: (raw.buyerName || '').trim() || 'Destinatário',
        phone: cleanPhone(raw.phone || ''),
        street: rawStreet,
        number: rawNumber || 'S/N',
        complement: rawComplement,
        neighborhood: rawNeighborhood || 'Centro',
        city: rawCity || defaultRouteCity,
        cep: rawCep,
        platform: (['Shopee', 'Mercado Livre', 'Loggi', 'Amazon', 'Outro'].includes(
          raw.platform || ''
        )
          ? raw.platform
          : 'Shopee') as DeliveryPlatform,
        notes: (raw.notes || '').trim(),
      };

      setExtracted(fields);

      const existing = findExistingMatch(fields.orderNumber, fields.street, fields.number);
      if (existing) {
        setMatchedPkg(existing);
        setSelectedZone(
          existing.vehicleZone !== 'unassigned' ? existing.vehicleZone : 'trunk_front'
        );
        const stop = stops.find((s) => s.packages.some((p) => p.id === existing.id));
        onSpeakFeedback(
          `Pacote localizado! Parada ${stop?.stopNumber || ''}, ${existing.street}, número ${existing.number}, cliente ${
            fields.buyerName !== 'Destinatário' ? fields.buyerName : existing.buyerName
          }. Escolha onde vai guardar no carro.`
        );
      } else {
        onSpeakFeedback(
          `Etiqueta lida: ${fields.street || 'endereço'}, número ${fields.number}, cliente ${fields.buyerName}. Confira os dados e escolha o local no carro.`
        );
      }
    } catch (err) {
      setScanError(
        sanitizeUserFacingError(
          err,
          'Leitura automática por foto indisponível no momento. Use o preenchimento manual abaixo ou localize pelo código.'
        )
      );
    } finally {
      setScanning(false);
    }
  };

  const captureFrameAndScan = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    canvas.width = video.videoWidth || 1600;
    canvas.height = video.videoHeight || 900;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    setPreviewImg(dataUrl);
    stopCamera();
    void analyzeImageBase64(dataUrl, 'image/jpeg');
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const { dataUrl, mimeType } = await normalizeUploadedImage(file);
      setPreviewImg(dataUrl);
      await analyzeImageBase64(dataUrl, mimeType);
    } catch {
      setScanError('Não foi possível processar a imagem selecionada.');
    }
  };

  const handleQuickLookup = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickCodeInput.trim()) return;
    const found = findExistingMatch(quickCodeInput, '', '');
    if (found) {
      setMatchedPkg(found);
      setExtracted(null);
      setScanError('');
      setSelectedZone(
        found.vehicleZone !== 'unassigned' ? found.vehicleZone : 'trunk_front'
      );
      const stop = stops.find((s) => s.packages.some((p) => p.id === found.id));
      onSpeakFeedback(
        `Pedido encontrado! Parada ${stop?.stopNumber || ''}, ${found.street}, número ${found.number}, cliente ${found.buyerName}.`
      );
    } else {
      setScanError(`Pedido "${quickCodeInput}" não encontrado na rota atual.`);
    }
  };

  const handleConfirmExistingZone = () => {
    if (!matchedPkg) return;
    onAssignExistingZone(matchedPkg.id, selectedZone);

    // Enrich existing route package with any newly scanned label details (phone, complement, buyerName, cep, notes)
    if (extracted && onEnrichExistingPackage) {
      const patch: Partial<DeliveryPackage> = {};
      if (extracted.phone && !matchedPkg.phone) {
        patch.phone = cleanPhone(extracted.phone);
      }
      if (extracted.complement && !matchedPkg.complement) {
        patch.complement = extracted.complement.trim();
      }
      if (extracted.cep && !matchedPkg.cep) {
        patch.cep = extracted.cep.trim();
      }
      if (
        extracted.buyerName &&
        extracted.buyerName !== 'Destinatário' &&
        (matchedPkg.buyerName.startsWith('Cliente ') || matchedPkg.buyerName === 'Destinatário')
      ) {
        patch.buyerName = extracted.buyerName.trim();
      }
      if (extracted.notes && !matchedPkg.notes) {
        patch.notes = extracted.notes.trim();
      }
      if (Object.keys(patch).length > 0) {
        onEnrichExistingPackage(matchedPkg.id, patch);
      }
    }

    const zLabel = zones.find((z) => z.id === selectedZone)?.label || selectedZone;
    onSpeakFeedback(`Pacote de ${matchedPkg.buyerName} salvo em ${zLabel}.`);
    setMatchedPkg(null);
    setExtracted(null);
    setPreviewImg(null);
    setQuickCodeInput('');
  };

  const handleSaveNewScannedPackage = async () => {
    if (!extracted || !extracted.street.trim()) return;
    setSaving(true);

    // Base fallback near existing stops if geocoding is offline
    const refStop = stops[0];
    let lat = (refStop?.lat ?? -23.563) + (Math.random() - 0.5) * 0.004;
    let lng = (refStop?.lng ?? -46.685) + (Math.random() - 0.5) * 0.004;

    try {
      const resp = await fetch('/api/geocode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          address: [
            `${extracted.street}, ${extracted.number}`,
            extracted.neighborhood,
            extracted.city,
            extracted.cep,
          ]
            .filter(Boolean)
            .join(', '),
          street: extracted.street.trim(),
          number: extracted.number.trim(),
          neighborhood: extracted.neighborhood.trim(),
          city: extracted.city.trim(),
          cep: extracted.cep.trim(),
        }),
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
      // keep fallback coordinates
    }

    const newPkg: DeliveryPackage = {
      id: `pkg-scan-${Date.now()}`,
      orderNumber: extracted.orderNumber.trim() || `BR${Date.now().toString().slice(-9)}X`,
      buyerName: extracted.buyerName.trim() || 'Comprador',
      phone: cleanPhone(extracted.phone),
      street: extracted.street.trim(),
      number: extracted.number.trim() || 'S/N',
      complement: extracted.complement.trim(),
      neighborhood: extracted.neighborhood.trim() || 'Centro',
      city: extracted.city.trim() || 'São Paulo - SP',
      cep: extracted.cep.trim(),
      lat,
      lng,
      platform: extracted.platform,
      status: 'pending',
      vehicleZone: selectedZone,
      notes: extracted.notes.trim() || undefined,
    };

    onAddScannedPackage(newPkg);
    const zLabel = zones.find((z) => z.id === selectedZone)?.label || selectedZone;
    onSpeakFeedback(`Novo pacote de ${newPkg.buyerName} adicionado na rota e guardado em ${zLabel}.`);
    setSaving(false);
    setExtracted(null);
    setMatchedPkg(null);
    setPreviewImg(null);
  };

  const stopForMatched = matchedPkg
    ? stops.find((s) => s.packages.some((p) => p.id === matchedPkg.id))
    : null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl overflow-hidden my-auto">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <ScanLine className="w-4 h-4 text-blue-600" />
              Escanear Etiqueta & Organizar no Carro
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Lê código do pedido, cliente, WhatsApp, rua, número, complemento, bairro e CEP com geolocalização exata
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label="Fechar scanner"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          {/* Quick Barcode / Order Number Search */}
          <form onSubmit={handleQuickLookup} className="flex gap-2">
            <input
              type="text"
              value={quickCodeInput}
              onChange={(e) => setQuickCodeInput(e.target.value)}
              placeholder="Bipar ou digitar nº do pedido / código (ex: BR268940120384A ou #15)"
              className="flex-1 min-h-[42px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-white"
            />
            <button
              type="submit"
              className="min-h-[42px] px-4 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              Localizar
            </button>
          </form>

          {/* Camera / Photo Upload Area */}
          {!matchedPkg && !extracted && (
            <div className="space-y-3">
              {cameraActive ? (
                <div className="relative rounded-xl overflow-hidden bg-black aspect-video">
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-x-8 inset-y-6 border-2 border-dashed border-white/70 rounded-xl pointer-events-none" />
                  <div className="absolute bottom-3 inset-x-0 flex items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={captureFrameAndScan}
                      className="min-h-[46px] px-5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold flex items-center gap-2 shadow-lg cursor-pointer"
                    >
                      <Camera className="w-4 h-4" />
                      <span>Capturar e Ler Etiqueta</span>
                    </button>
                    <button
                      type="button"
                      onClick={stopCamera}
                      className="min-h-[46px] px-4 rounded-xl bg-slate-900/80 text-white text-xs font-semibold cursor-pointer"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={startCamera}
                    className="py-6 px-4 rounded-xl border-2 border-dashed border-blue-300 dark:border-blue-800 bg-blue-50/50 dark:bg-blue-950/30 hover:bg-blue-50 dark:hover:bg-blue-950/50 flex flex-col items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Camera className="w-7 h-7 text-blue-600" />
                    <span className="text-sm font-bold text-slate-900 dark:text-white">
                      Abrir Câmera do Celular (HD)
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      Aponte para a etiqueta Shopee / ML / Correios
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="py-6 px-4 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 hover:border-blue-500 flex flex-col items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Upload className="w-7 h-7 text-slate-600 dark:text-slate-300" />
                    <span className="text-sm font-bold text-slate-900 dark:text-white">
                      Enviar Foto da Etiqueta
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      Extrai pedido, cliente, telefone, endereço e CEP
                    </span>
                  </button>
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handlePhotoUpload}
                className="hidden"
              />
              <canvas ref={canvasRef} className="hidden" />

              {scanning && (
                <div className="p-4 rounded-xl bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 flex items-center gap-3 text-sm text-blue-800 dark:text-blue-200">
                  <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                  <span>
                    Lendo etiqueta em alta definição (código, cliente, telefone, endereço, complemento e CEP)...
                  </span>
                </div>
              )}

              {cameraError && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{cameraError}</span>
                </div>
              )}

              {scanError && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{scanError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const defaultCity =
                        existingPackages.find((p) => p.city && p.city.trim())?.city ||
                        'São Paulo - SP';
                      setScanError('');
                      setDetectedKeys([]);
                      setExtracted({
                        orderNumber: quickCodeInput.trim() || `BR${Date.now().toString().slice(-9)}SPX`,
                        buyerName: '',
                        phone: '',
                        street: '',
                        number: '',
                        complement: '',
                        neighborhood: '',
                        city: defaultCity,
                        cep: '',
                        platform: 'Shopee',
                        notes: '',
                      });
                    }}
                    className="min-h-[32px] px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-bold text-xs cursor-pointer whitespace-nowrap"
                  >
                    Preencher Etiqueta Manualmente
                  </button>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    const defaultCity =
                      existingPackages.find((p) => p.city && p.city.trim())?.city ||
                      'São Paulo - SP';
                    setScanError('');
                    setDetectedKeys([]);
                    setExtracted({
                      orderNumber: quickCodeInput.trim() || `BR${Date.now().toString().slice(-9)}SPX`,
                      buyerName: '',
                      phone: '',
                      street: '',
                      number: '',
                      complement: '',
                      neighborhood: '',
                      city: defaultCity,
                      cep: '',
                      platform: 'Shopee',
                      notes: '',
                    });
                  }}
                  className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Ou preencher dados da etiqueta manualmente →
                </button>
              </div>
            </div>
          )}

          {/* Result A: Matched Existing Package -> Assign Car Location & Enrich Missing Info */}
          {matchedPkg && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      Pacote encontrado na rota — Parada #{stopForMatched?.stopNumber || '-'}
                    </span>
                  </div>
                  {extracted && (
                    <button
                      type="button"
                      onClick={() => setMatchedPkg(null)}
                      className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      Cadastrar como novo pacote
                    </button>
                  )}
                </div>
                <div className="text-lg font-extrabold text-slate-900 dark:text-white mt-1">
                  {matchedPkg.street}, {matchedPkg.number}
                  {(matchedPkg.complement || extracted?.complement) && (
                    <span className="text-sm font-semibold text-slate-600 dark:text-slate-300">
                      {' '}
                      · {matchedPkg.complement || extracted?.complement}
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-700 dark:text-slate-300 mt-1 flex flex-wrap items-center gap-2">
                  <span className="font-bold">
                    {matchedPkg.buyerName}
                  </span>
                  <span>·</span>
                  <span>
                    Pedido <span className="font-mono font-semibold">{matchedPkg.orderNumber}</span>
                  </span>
                  {(matchedPkg.phone || extracted?.phone) && (
                    <>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1 font-mono text-emerald-700 dark:text-emerald-300">
                        <Phone className="w-3 h-3" />
                        {matchedPkg.phone || extracted?.phone}
                      </span>
                    </>
                  )}
                </div>
                {extracted && (extracted.phone || extracted.complement || extracted.cep) && (
                  <div className="mt-2 pt-2 border-t border-emerald-200/70 dark:border-emerald-800/70 text-[11px] text-emerald-800 dark:text-emerald-200">
                    Dados lidos da etiqueta serão vinculados automaticamente ao pedido (
                    {[
                      extracted.phone ? `Tel: ${extracted.phone}` : '',
                      extracted.complement ? `Compl: ${extracted.complement}` : '',
                      extracted.cep ? `CEP: ${extracted.cep}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    ).
                  </div>
                )}
              </div>

              <div>
                <div className="text-xs font-bold text-slate-800 dark:text-slate-200 mb-2">
                  Onde você vai guardar este pacote no carro? (Pinta a cor automaticamente)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {zones
                    .filter((z) => z.id !== 'unassigned')
                    .map((z) => (
                      <button
                        key={z.id}
                        type="button"
                        onClick={() => setSelectedZone(z.id)}
                        className={`min-h-[48px] px-3 py-2 rounded-xl text-xs font-bold border-2 transition-all cursor-pointer text-left ${
                          selectedZone === z.id
                            ? 'border-slate-950 dark:border-white scale-[1.02]'
                            : 'border-transparent opacity-80 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: z.colorHex, color: z.textOnColor }}
                      >
                        {z.label}
                      </button>
                    ))}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={handleConfirmExistingZone}
                  className="flex-1 min-h-[46px] rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm cursor-pointer"
                >
                  Confirmar Local & Pintar Pacote
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMatchedPkg(null);
                    setExtracted(null);
                    setPreviewImg(null);
                  }}
                  className="min-h-[46px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Escanear Outro
                </button>
              </div>
            </div>
          )}

          {/* Result B: New Package Scanned from Label -> Inspect/Edit All Fields & Place in Car */}
          {!matchedPkg && extracted && (
            <div className="space-y-4">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex items-center gap-3">
                  {previewImg && (
                    <img
                      src={previewImg}
                      alt="Foto da etiqueta escaneada"
                      className="w-16 h-16 rounded-lg object-cover shrink-0 border border-slate-200 dark:border-slate-700"
                    />
                  )}
                  <div className="text-xs min-w-0 flex-1">
                    <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>
                        Etiqueta lida ({detectedKeys.length}{' '}
                        {detectedKeys.length === 1 ? 'informação identificada' : 'informações identificadas'})
                      </span>
                    </div>
                    <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                      Confira ou complemente qualquer dado abaixo antes de adicionar à rota.
                    </div>
                  </div>
                </div>

                {detectedKeys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {detectedKeys.map((badge) => (
                      <span
                        key={badge}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 text-[10px] font-semibold"
                      >
                        ✓ {badge}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Nº do Pedido / Rastreio
                  </label>
                  <input
                    type="text"
                    value={extracted.orderNumber}
                    onChange={(e) =>
                      setExtracted({ ...extracted, orderNumber: e.target.value })
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Nome do Cliente (Comprador)
                  </label>
                  <input
                    type="text"
                    value={extracted.buyerName}
                    onChange={(e) =>
                      setExtracted({ ...extracted, buyerName: e.target.value })
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    WhatsApp / Telefone (se impresso)
                  </label>
                  <input
                    type="tel"
                    value={extracted.phone}
                    onChange={(e) =>
                      setExtracted({ ...extracted, phone: e.target.value })
                    }
                    placeholder="Ex: 11999998888"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Plataforma
                  </label>
                  <select
                    value={extracted.platform}
                    onChange={(e) =>
                      setExtracted({
                        ...extracted,
                        platform: e.target.value as DeliveryPlatform,
                      })
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="Shopee">Shopee SPX</option>
                    <option value="Mercado Livre">Mercado Livre</option>
                    <option value="Loggi">Loggi</option>
                    <option value="Amazon">Amazon</option>
                    <option value="Outro">Correios / Outra</option>
                  </select>
                </div>

                <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Rua / Avenida
                    </label>
                    <input
                      type="text"
                      value={extracted.street}
                      onChange={(e) => setExtracted({ ...extracted, street: e.target.value })}
                      className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Número
                    </label>
                    <input
                      type="text"
                      value={extracted.number}
                      onChange={(e) =>
                        setExtracted({ ...extracted, number: e.target.value })
                      }
                      className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Complemento (Apto, Bloco, Casa)
                  </label>
                  <input
                    type="text"
                    value={extracted.complement}
                    onChange={(e) =>
                      setExtracted({ ...extracted, complement: e.target.value })
                    }
                    placeholder="Ex: Apto 82 Bloco B"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Bairro
                  </label>
                  <input
                    type="text"
                    value={extracted.neighborhood}
                    onChange={(e) =>
                      setExtracted({ ...extracted, neighborhood: e.target.value })
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                    <MapPin className="w-3 h-3 text-blue-600" />
                    <span>CEP (Geolocalização Precisa)</span>
                  </label>
                  <input
                    type="text"
                    value={extracted.cep}
                    onChange={(e) =>
                      setExtracted({ ...extracted, cep: e.target.value })
                    }
                    placeholder="00000-000"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Cidade - UF
                  </label>
                  <input
                    type="text"
                    value={extracted.city}
                    onChange={(e) =>
                      setExtracted({ ...extracted, city: e.target.value })
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1 flex items-center gap-1">
                    <FileText className="w-3 h-3 text-slate-400" />
                    <span>Observações da Etiqueta (opcional)</span>
                  </label>
                  <input
                    type="text"
                    value={extracted.notes}
                    onChange={(e) =>
                      setExtracted({ ...extracted, notes: e.target.value })
                    }
                    placeholder="Referência, portaria, código da gaiola/rota..."
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <div className="text-xs font-bold text-slate-800 dark:text-slate-200 mb-2 flex items-center gap-1.5">
                  <Mic className="w-3.5 h-3.5 text-blue-600" />
                  <span>Guardar no compartimento do carro (pinta automaticamente):</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {zones
                    .filter((z) => z.id !== 'unassigned')
                    .map((z) => (
                      <button
                        key={z.id}
                        type="button"
                        onClick={() => setSelectedZone(z.id)}
                        className={`min-h-[46px] px-3 py-2 rounded-xl text-xs font-bold border-2 transition-all cursor-pointer text-left ${
                          selectedZone === z.id
                            ? 'border-slate-950 dark:border-white scale-[1.02]'
                            : 'border-transparent opacity-80 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: z.colorHex, color: z.textOnColor }}
                      >
                        {z.label}
                      </button>
                    ))}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveNewScannedPackage}
                  className="flex-1 min-h-[46px] rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {saving ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Geocodificando com precisão e adicionando...</span>
                    </>
                  ) : (
                    <span>Adicionar na Rota & Guardar no Carro</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExtracted(null);
                    setPreviewImg(null);
                  }}
                  className="min-h-[46px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Refazer
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
