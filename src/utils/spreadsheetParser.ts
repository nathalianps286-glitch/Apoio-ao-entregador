import * as XLSX from 'xlsx';
import { DeliveryPackage, DeliveryPlatform } from '../types/logistics';
import {
  extractBrazilianPhoneFromText,
  extractContactsAcrossSheets,
  scanRowForPhone,
} from './shopeeContactExtractor';

export type RouteFieldKey =
  | 'orderNumber'
  | 'address'
  | 'number'
  | 'complement'
  | 'buyerName'
  | 'phone'
  | 'neighborhood'
  | 'city'
  | 'state'
  | 'cep'
  | 'lat'
  | 'lng'
  | 'coordinates'
  | 'notes'
  | 'sequence'
  | 'platform';

export type RouteColumnMapping = Record<RouteFieldKey, number>;

export interface SheetTableData {
  name: string;
  rawRows: string[][];
  headerRowIndex: number;
  headers: string[];
  dataRows: string[][];
  autoMapping: RouteColumnMapping;
  score: number;
  detectedFormat: string;
}

export interface InspectedSpreadsheet {
  fileName: string;
  sheets: SheetTableData[];
  selectedSheetIndex: number;
}

export interface ParsedRouteResult {
  packages: DeliveryPackage[];
  detectedFormat: string;
  needsGeocodingCount: number;
  geocodingNeededIds: string[];
  skippedRowsCount: number;
}

function normHeader(value: string): string {
  return String(value || '')
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_\-/.#°º()[\]:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasWholeWord(haystack: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`).test(haystack);
}

interface FieldRule {
  exact: string[];
  contains: string[];
  forbidden?: string[];
}

const FIELD_RULES: Record<RouteFieldKey, FieldRule> = {
  orderNumber: {
    exact: [
      'spx tn',
      'spx tracking number',
      'spx tracking no',
      'tracking number',
      'tracking no',
      'tracking code',
      'tracking',
      'waybill',
      'waybill no',
      'awb',
      'order sn',
      'order id',
      'order number',
      'order no',
      'id do pedido',
      'id pedido',
      'numero do pedido',
      'numero pedido',
      'n do pedido',
      'n pedido',
      'no pedido',
      'pedido',
      'codigo de rastreio',
      'codigo rastreio',
      'cod rastreio',
      'rastreio',
      'rastreamento',
      'codigo do cliente',
      'cod do cliente',
      'cod cliente',
      'codigo cliente',
      'id do cliente',
      'id cliente',
      'codigo do comprador',
      'cod do comprador',
      'codigo comprador',
      'cod comprador',
      'codigo do pedido',
      'cod do pedido',
      'cod pedido',
      'codigo pedido',
      'ref cliente',
      'referencia cliente',
      'codigo',
      'cod',
      'pacote',
      'shipment id',
      'at id',
      'barcode',
      'codigo de barras',
      'etiqueta',
      'nf',
      'nota fiscal',
      'id',
    ],
    contains: [
      'spx tn',
      'tracking',
      'waybill',
      'order sn',
      'order id',
      'order num',
      'rastreio',
      'rastreamento',
      'codigo do cliente',
      'cod cliente',
      'codigo cliente',
      'id cliente',
      'id do cliente',
      'codigo comprador',
      'cod pedido',
      'codigo pedido',
      'pedido',
      'codigo de barras',
      'barcode',
      'awb',
      'shipment',
      'codigo',
      'cod',
    ],
    forbidden: [
      'cidade',
      'city',
      'estado',
      'uf',
      'cep',
      'zip',
      'codigo postal',
      'cod postal',
      'telefone',
      'phone',
      'celular',
      'whatsapp',
      'endereco',
      'address',
      'bairro',
      'latitude',
      'longitude',
      'data',
      'date',
      'hora',
      'status',
      'valor',
      'peso',
    ],
  },
  address: {
    exact: [
      'destination address',
      'delivery address',
      'buyer address',
      'receiver address',
      'recipient address',
      'shipping address',
      'full address',
      'street address',
      'address',
      'address line 1',
      'address 1',
      'endereco de entrega',
      'endereco entrega',
      'endereco completo',
      'endereco destinatario',
      'endereco do destinatario',
      'endereco comprador',
      'endereco cliente',
      'endereco',
      'end entrega',
      'end completo',
      'end',
      'logradouro',
      'rua',
      'rua av',
      'rua avenida',
      'street',
      'via',
      'destino',
      'local',
      'localizacao',
    ],
    contains: [
      'destination address',
      'delivery address',
      'buyer address',
      'receiver address',
      'recipient address',
      'shipping address',
      'full address',
      'endereco',
      'logradouro',
      'street',
      'address',
    ],
    forbidden: [
      'email',
      'e mail',
      'ip',
      'remetente',
      'sender',
      'origin',
      'origem',
      'hub',
      'depot',
      'estacao',
      'station',
      'complemento',
      'complement',
      'detail',
      'line 2',
      'address 2',
      'tipo',
      'lat',
      'lng',
      'lon',
      'cep',
      'zip',
    ],
  },
  number: {
    exact: [
      'numero',
      'num',
      'nro',
      'no',
      'n',
      'number',
      'house number',
      'house no',
      'street number',
      'street no',
      'numero da casa',
      'numero do imovel',
      'numero imovel',
      'numero endereco',
      'n endereco',
    ],
    contains: ['house num', 'street num', 'numero da casa', 'numero imovel', 'nro'],
    forbidden: [
      'tracking',
      'order',
      'pedido',
      'phone',
      'tel',
      'fone',
      'cel',
      'whats',
      'contato',
      'contact',
      'mobile',
      'zip',
      'cep',
      'postal',
      'stop',
      'parada',
      'seq',
      'ordem',
      'spx',
      'awb',
      'waybill',
      'nf',
      'nota',
      'cpf',
      'cnpj',
      'doc',
      'pacote',
      'volume',
      'qtd',
      'quant',
    ],
  },
  complement: {
    exact: [
      'complemento',
      'complement',
      'address line 2',
      'address 2',
      'detail address',
      'address detail',
      'apto',
      'apartamento',
      'bloco',
      'casa',
      'referencia',
      'ponto de referencia',
      'reference',
      'detalhes',
      'info adicional',
      'informacoes adicionais',
    ],
    contains: ['complement', 'referencia', 'reference', 'apto', 'apartamento', 'bloco', 'address line 2'],
    forbidden: ['telefone', 'phone', 'email'],
  },
  buyerName: {
    exact: [
      'buyer name',
      'recipient name',
      'receiver name',
      'customer name',
      'client name',
      'consignee',
      'consignee name',
      'nome do destinatario',
      'nome destinatario',
      'nome do comprador',
      'nome comprador',
      'nome do cliente',
      'nome cliente',
      'destinatario',
      'comprador',
      'recebedor',
      'cliente',
      'nome',
      'name',
      'receiver',
      'recipient',
      'buyer',
    ],
    contains: [
      'buyer name',
      'recipient',
      'receiver',
      'consignee',
      'destinatario',
      'comprador',
      'recebedor',
      'cliente',
      'customer',
    ],
    forbidden: [
      'codigo',
      'cod',
      'rastreio',
      'tracking',
      'pedido',
      'order',
      'spx',
      'numero',
      'num',
      'rua',
      'street',
      'endereco',
      'address',
      'bairro',
      'cidade',
      'city',
      'estado',
      'motorista',
      'driver',
      'entregador',
      'hub',
      'station',
      'transportadora',
      'carrier',
      'vendedor',
      'seller',
      'loja',
      'store',
      'remetente',
      'sender',
      'phone',
      'tel',
      'telefone',
      'celular',
      'whatsapp',
      'email',
      'id',
      'arquivo',
    ],
  },
  phone: {
    exact: [
      'buyer phone',
      'recipient phone',
      'receiver phone',
      'customer phone',
      'phone number',
      'phone',
      'mobile',
      'mobile number',
      'contact number',
      'contact phone',
      'telephone',
      'telefone do destinatario',
      'telefone destinatario',
      'telefone comprador',
      'telefone cliente',
      'telefone',
      'celular',
      'whatsapp',
      'whats',
      'zap',
      'fone',
      'tel',
      'contato',
    ],
    contains: ['phone', 'telefone', 'celular', 'whatsapp', 'mobile', 'fone', 'contato'],
    forbidden: ['remetente', 'sender', 'vendedor', 'seller', 'motorista', 'driver', 'email'],
  },
  neighborhood: {
    exact: [
      'bairro',
      'neighborhood',
      'neighbourhood',
      'district',
      'subdistrict',
      'sub district',
      'town',
      'setor',
      'vila',
      'distrito',
      'regiao',
    ],
    contains: ['bairro', 'neighborhood', 'neighbourhood', 'subdistrict', 'district'],
    forbidden: ['cep', 'zip', 'cidade', 'city'],
  },
  city: {
    exact: [
      'cidade',
      'city',
      'municipio',
      'localidade',
      'destino cidade',
      'destination city',
      'buyer city',
    ],
    contains: ['cidade', 'city', 'municipio'],
    forbidden: ['cep', 'zip', 'estado', 'uf', 'origem', 'origin', 'sender'],
  },
  state: {
    exact: ['uf', 'estado', 'state', 'province', 'sigla uf'],
    contains: ['estado', 'province'],
    forbidden: ['status', 'situacao', 'cidade'],
  },
  cep: {
    exact: [
      'cep',
      'zipcode',
      'zip code',
      'zip',
      'postal code',
      'postcode',
      'codigo postal',
      'cod postal',
    ],
    contains: ['cep', 'zipcode', 'zip code', 'postal', 'postcode'],
    forbidden: ['origem', 'origin', 'remetente', 'sender'],
  },
  lat: {
    exact: [
      'latitude',
      'lat',
      'dest lat',
      'destination lat',
      'destination latitude',
      'coord lat',
      'coordenada lat',
      'lat destino',
    ],
    contains: ['latitude', 'dest lat', 'coord lat'],
    forbidden: ['plataforma', 'platform', 'relatorio', 'late'],
  },
  lng: {
    exact: [
      'longitude',
      'lng',
      'lon',
      'long',
      'dest lng',
      'dest lon',
      'destination lng',
      'destination longitude',
      'coord lng',
      'coordenada lng',
      'lng destino',
    ],
    contains: ['longitude', 'dest lng', 'dest lon', 'coord lng'],
    forbidden: ['longo', 'along'],
  },
  coordinates: {
    exact: [
      'coordenadas',
      'coordinates',
      'lat lng',
      'lat long',
      'lat lon',
      'gps',
      'geolocalizacao',
      'geo',
      'ponto gps',
    ],
    contains: ['coordenada', 'coordinate', 'lat lng', 'lat long', 'geolocaliz'],
    forbidden: [],
  },
  notes: {
    exact: [
      'observacao',
      'observacoes',
      'obs',
      'notes',
      'note',
      'nota',
      'instrucoes',
      'instrucoes de entrega',
      'delivery instructions',
      'remark',
      'remarks',
      'comentario',
      'comentarios',
      'mensagem',
    ],
    contains: ['observac', 'instruc', 'remark', 'comment', 'comentari', 'delivery note'],
    forbidden: ['nota fiscal', 'nf'],
  },
  sequence: {
    exact: [
      'sequence',
      'seq',
      'stop',
      'stop number',
      'stop no',
      'parada',
      'n parada',
      'ordem',
      'ordem de entrega',
      'index',
      'rota seq',
      'sequencia',
    ],
    contains: ['sequence', 'sequencia', 'stop num', 'parada', 'ordem'],
    forbidden: ['coordenada', 'pedido', 'order'],
  },
  platform: {
    exact: [
      'plataforma',
      'platform',
      'app',
      'canal',
      'channel',
      'origem',
      'transportadora',
      'carrier',
      'marketplace',
      'servico',
    ],
    contains: ['plataforma', 'platform', 'transportadora', 'marketplace', 'carrier'],
    forbidden: [],
  },
};

function createEmptyMapping(): RouteColumnMapping {
  return {
    orderNumber: -1,
    address: -1,
    number: -1,
    complement: -1,
    buyerName: -1,
    phone: -1,
    neighborhood: -1,
    city: -1,
    state: -1,
    cep: -1,
    lat: -1,
    lng: -1,
    coordinates: -1,
    notes: -1,
    sequence: -1,
    platform: -1,
  };
}

function matchHeaderToField(
  headers: string[],
  field: RouteFieldKey,
  usedCols: Set<number>
): number {
  const rule = FIELD_RULES[field];
  const normHeaders = headers.map((h) => normHeader(h));

  const isForbidden = (nh: string) =>
    Boolean(rule.forbidden?.some((f) => nh === f || hasWholeWord(nh, f) || nh.includes(f)));

  // Pass 1: exact match
  for (const exact of rule.exact) {
    for (let i = 0; i < normHeaders.length; i++) {
      if (usedCols.has(i)) continue;
      const nh = normHeaders[i];
      if (!nh || isForbidden(nh)) continue;
      if (nh === exact) return i;
    }
  }

  // Pass 2: whole word match against exact list (only for words >= 3 chars)
  for (const exact of rule.exact) {
    if (exact.length < 3) continue;
    for (let i = 0; i < normHeaders.length; i++) {
      if (usedCols.has(i)) continue;
      const nh = normHeaders[i];
      if (!nh || isForbidden(nh)) continue;
      if (hasWholeWord(nh, exact)) return i;
    }
  }

  // Pass 3: safe substring contains
  for (const cand of rule.contains) {
    for (let i = 0; i < normHeaders.length; i++) {
      if (usedCols.has(i)) continue;
      const nh = normHeaders[i];
      if (!nh || isForbidden(nh)) continue;
      if (nh.includes(cand)) return i;
    }
  }

  return -1;
}

function inferMappingFromDataContent(
  mapping: RouteColumnMapping,
  dataRows: string[][],
  colCount: number
): RouteColumnMapping {
  const sample = dataRows.slice(0, 20);
  if (sample.length === 0) return mapping;

  const updated = { ...mapping };
  const used = new Set(Object.values(updated).filter((v) => v >= 0));

  const colStats = Array.from({ length: colCount }, (_, colIdx) => {
    const vals = sample.map((r) => String(r[colIdx] || '').trim()).filter(Boolean);
    let addressHits = 0;
    let latHits = 0;
    let lngHits = 0;
    let coordPairHits = 0;
    let cepHits = 0;
    let phoneHits = 0;
    let trackingHits = 0;
    let customerCodeHits = 0;

    for (const v of vals) {
      if (/\b(rua|r\.|av\.|avenida|alameda|al\.|travessa|estrada|rodovia|praca|largo|servidao)\b/i.test(v)) {
        addressHits++;
      } else if (v.length >= 12 && /[a-zA-ZÀ-ÿ]{3,}/.test(v) && /\d{1,5}/.test(v) && !/^\+?\d[\d\s()-]{8,}$/.test(v)) {
        addressHits += 0.5;
      }

      if (/^-?\d{1,2}[.,]\d{4,}$/.test(v)) {
        const n = parseFloat(v.replace(',', '.'));
        if (n >= -35 && n <= 6) latHits++;
        if (n >= -75 && n <= -30) lngHits++;
      }

      if (/^-?\d{1,2}[.,]\d{3,}\s*[,;/\s]\s*-?\d{1,3}[.,]\d{3,}$/.test(v)) {
        coordPairHits++;
      }

      if (/^\d{5}-?\d{3}$/.test(v)) {
        cepHits++;
      }

      const digits = v.replace(/\D/g, '');
      const hasExtractedPhone = Boolean(extractBrazilianPhoneFromText(v));
      if (
        hasExtractedPhone ||
        (digits.length >= 10 && digits.length <= 13 && !/[a-zA-Z]{2,}/.test(v) && !v.includes('.'))
      ) {
        phoneHits++;
      }

      if (/^(br|spx|ml|amz|lg)[a-z0-9]{5,}$/i.test(v) || /^[A-Z]{2}\d{7,}[A-Z0-9]*$/i.test(v)) {
        trackingHits++;
      } else if (
        !hasExtractedPhone &&
        !/^\d{5}-?\d{3}$/.test(v) &&
        !/^-?\d{1,3}[.,]\d{3,}$/.test(v) &&
        /^[A-Za-z0-9#\-_/]{1,22}$/.test(v) &&
        /\d/.test(v)
      ) {
        customerCodeHits++;
      }
    }

    return {
      colIdx,
      count: vals.length,
      addressHits,
      latHits,
      lngHits,
      coordPairHits,
      cepHits,
      phoneHits,
      trackingHits,
      customerCodeHits,
    };
  });

  if (updated.address < 0) {
    const best = [...colStats]
      .filter((s) => !used.has(s.colIdx) && s.addressHits >= Math.max(1, s.count * 0.35))
      .sort((a, b) => b.addressHits - a.addressHits)[0];
    if (best) {
      updated.address = best.colIdx;
      used.add(best.colIdx);
    }
  }

  if (updated.phone < 0) {
    const best = [...colStats]
      .filter((s) => !used.has(s.colIdx) && s.phoneHits >= Math.max(1, s.count * 0.45))
      .sort((a, b) => b.phoneHits - a.phoneHits)[0];
    if (best) {
      updated.phone = best.colIdx;
      used.add(best.colIdx);
    }
  }

  if (updated.orderNumber < 0) {
    const bestTracking = [...colStats]
      .filter((s) => !used.has(s.colIdx) && s.trackingHits >= Math.max(1, s.count * 0.35))
      .sort((a, b) => b.trackingHits - a.trackingHits)[0];
    if (bestTracking) {
      updated.orderNumber = bestTracking.colIdx;
      used.add(bestTracking.colIdx);
    } else {
      const bestCode = [...colStats]
        .filter((s) => !used.has(s.colIdx) && s.customerCodeHits >= Math.max(1, s.count * 0.45))
        .sort((a, b) => b.customerCodeHits - a.customerCodeHits)[0];
      if (bestCode) {
        updated.orderNumber = bestCode.colIdx;
        used.add(bestCode.colIdx);
      }
    }
  }

  if (updated.cep < 0) {
    const best = [...colStats]
      .filter((s) => !used.has(s.colIdx) && s.cepHits >= Math.max(1, s.count * 0.5))
      .sort((a, b) => b.cepHits - a.cepHits)[0];
    if (best) {
      updated.cep = best.colIdx;
      used.add(best.colIdx);
    }
  }

  if (updated.coordinates < 0 && updated.lat < 0 && updated.lng < 0) {
    const bestPair = [...colStats]
      .filter((s) => !used.has(s.colIdx) && s.coordPairHits >= Math.max(1, s.count * 0.4))
      .sort((a, b) => b.coordPairHits - a.coordPairHits)[0];
    if (bestPair) {
      updated.coordinates = bestPair.colIdx;
      used.add(bestPair.colIdx);
    } else {
      const bestLat = [...colStats]
        .filter((s) => !used.has(s.colIdx) && s.latHits >= Math.max(1, s.count * 0.5))
        .sort((a, b) => b.latHits - a.latHits)[0];
      if (bestLat) {
        updated.lat = bestLat.colIdx;
        used.add(bestLat.colIdx);
      }
      const bestLng = [...colStats]
        .filter((s) => !used.has(s.colIdx) && s.lngHits >= Math.max(1, s.count * 0.5))
        .sort((a, b) => b.lngHits - a.lngHits)[0];
      if (bestLng) {
        updated.lng = bestLng.colIdx;
        used.add(bestLng.colIdx);
      }
    }
  }

  return updated;
}

export function autoDetectColumnMapping(
  headers: string[],
  dataRows: string[][]
): RouteColumnMapping {
  const mapping = createEmptyMapping();
  const usedCols = new Set<number>();

  // Match highest-specificity fields first to prevent collisions
  const priorityOrder: RouteFieldKey[] = [
    'address',
    'orderNumber',
    'buyerName',
    'phone',
    'lat',
    'lng',
    'coordinates',
    'cep',
    'neighborhood',
    'city',
    'state',
    'complement',
    'number',
    'sequence',
    'platform',
    'notes',
  ];

  for (const field of priorityOrder) {
    const idx = matchHeaderToField(headers, field, usedCols);
    if (idx >= 0) {
      mapping[field] = idx;
      usedCols.add(idx);
    }
  }

  return inferMappingFromDataContent(mapping, dataRows, headers.length);
}

function scoreHeaderCandidate(row: string[]): number {
  const cleaned = row.map((c) => normHeader(c));
  const nonEmpty = cleaned.filter(Boolean);
  if (nonEmpty.length === 0) return 0;

  let score = 0;
  const mapping = autoDetectColumnMapping(row, []);

  if (mapping.address >= 0) score += 8;
  if (mapping.orderNumber >= 0) score += 5;
  if (mapping.buyerName >= 0) score += 4;
  if (mapping.phone >= 0) score += 4;
  if (mapping.neighborhood >= 0) score += 3;
  if (mapping.city >= 0) score += 3;
  if (mapping.cep >= 0) score += 3;
  if (mapping.lat >= 0) score += 3;
  if (mapping.lng >= 0) score += 3;
  if (mapping.coordinates >= 0) score += 4;
  if (mapping.sequence >= 0) score += 2;
  if (mapping.number >= 0) score += 2;
  if (mapping.complement >= 0) score += 2;

  // Penalize rows that look like data rows (contain long numeric tracking IDs or coordinates)
  const dataLikeCells = row.filter((c) => {
    const t = String(c || '').trim();
    return (
      /^-?\d{1,2}[.,]\d{4,}$/.test(t) ||
      /^br\d{10,}/i.test(t) ||
      /^\d{5}-?\d{3}$/.test(t)
    );
  }).length;

  score -= dataLikeCells * 4;
  return score;
}

/**
 * Decode text file bytes trying strict UTF-8 first, falling back to Windows-1252 (common in Brazilian Excel CSVs).
 */
function decodeTextBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return utf8.replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(bytes).replace(/^\uFEFF/, '');
  }
}

/**
 * Auto-detect delimiter (semicolon, comma, tab, pipe) for CSV/TSV/TXT files.
 */
function detectDelimiter(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 15);

  if (lines.length === 0) return ',';

  const candidates = [';', '\t', ',', '|'];
  let bestDelim = ',';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = lines.map((line) => {
      let count = 0;
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (ch === delim && !inQuotes) {
          count++;
        }
      }
      return count;
    });

    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length === 0) continue;

    // Prefer consistent column count across lines
    const modeCount = nonZero[0];
    const consistency = nonZero.filter((c) => c === modeCount).length / lines.length;
    const avg = nonZero.reduce((a, b) => a + b, 0) / nonZero.length;
    // Slight preference for ';' and '\t' in Brazilian CSVs where commas appear inside addresses
    const brazilBias = delim === ';' || delim === '\t' ? 1.15 : 1.0;
    const score = consistency * Math.min(avg, 12) * brazilBias;

    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

/**
 * Quote-aware RFC-4180 CSV parser supporting custom delimiters and multiline quoted cells.
 */
function parseDelimitedText(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(cell.trim());
        cell = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(cell.trim());
        if (row.some((c) => c !== '')) rows.push(row);
        row = [];
        cell = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(cell.trim());
        if (row.some((c) => c !== '')) rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c !== '')) rows.push(row);
  }

  return rows;
}

function buildSheetTableData(name: string, rawRowsInput: string[][], fileName: string): SheetTableData {
  // Trim trailing empty rows and normalize row lengths
  const nonEmptyRows = rawRowsInput
    .map((r) => r.map((c) => String(c ?? '').trim()))
    .filter((r) => r.some((c) => c !== ''));

  if (nonEmptyRows.length === 0) {
    return {
      name,
      rawRows: [],
      headerRowIndex: 0,
      headers: [],
      dataRows: [],
      autoMapping: createEmptyMapping(),
      score: 0,
      detectedFormat: 'Planilha vazia',
    };
  }

  const maxCols = nonEmptyRows.reduce((m, r) => Math.max(m, r.length), 0);
  const paddedRows = nonEmptyRows.map((r) => {
    if (r.length >= maxCols) return r;
    return [...r, ...new Array(maxCols - r.length).fill('')];
  });

  // Scan up to first 25 rows to find the true header row
  let bestHeaderIdx = -1;
  let bestHeaderScore = 0;

  const scanLimit = Math.min(25, paddedRows.length);
  for (let i = 0; i < scanLimit; i++) {
    const score = scoreHeaderCandidate(paddedRows[i]);
    if (score > bestHeaderScore) {
      bestHeaderScore = score;
      bestHeaderIdx = i;
    }
  }

  let headers: string[];
  let dataRows: string[][];
  let headerRowIndex: number;

  if (bestHeaderIdx >= 0 && bestHeaderScore >= 4) {
    headerRowIndex = bestHeaderIdx;
    headers = paddedRows[bestHeaderIdx].map((h, idx) => h || `Coluna ${idx + 1}`);
    dataRows = paddedRows.slice(bestHeaderIdx + 1);
  } else {
    // No recognizable header row — treat all rows as data and infer columns from content
    headerRowIndex = -1;
    headers = Array.from({ length: maxCols }, (_, idx) => `Coluna ${idx + 1}`);
    dataRows = paddedRows;
  }

  const autoMapping = autoDetectColumnMapping(headers, dataRows);

  // Detect format label
  const joinedHeaders = headers.map(normHeader).join(' ');
  const fileLower = fileName.toLowerCase();
  let detectedFormat = 'Planilha de Entregas';
  if (autoMapping.address < 0 && autoMapping.phone >= 0) {
    detectedFormat = 'Planilha de Telefones (Associar Código do Cliente à Rota)';
  } else if (
    joinedHeaders.includes('spx') ||
    joinedHeaders.includes('destination address') ||
    joinedHeaders.includes('order sn') ||
    fileLower.includes('spx') ||
    fileLower.includes('shopee')
  ) {
    detectedFormat = 'Planilha Shopee SPX';
  } else if (
    fileLower.includes('mercado') ||
    fileLower.includes('meli') ||
    fileLower.includes('flex') ||
    joinedHeaders.includes('meli')
  ) {
    detectedFormat = 'Mercado Livre Flex';
  } else if (fileLower.includes('loggi') || joinedHeaders.includes('loggi')) {
    detectedFormat = 'Loggi';
  } else if (fileLower.includes('circuit') || joinedHeaders.includes('stop')) {
    detectedFormat = 'Lista de Paradas (CSV/Excel)';
  }

  const totalScore =
    bestHeaderScore +
    (autoMapping.address >= 0 ? 15 : autoMapping.phone >= 0 ? 10 : 0) +
    Math.min(dataRows.length, 50) * 0.2;

  return {
    name,
    rawRows: paddedRows,
    headerRowIndex,
    headers,
    dataRows,
    autoMapping,
    score: totalScore,
    detectedFormat,
  };
}

/**
 * Inspect an uploaded route spreadsheet (.xlsx, .xls, .csv, .tsv, .txt) and return all sheets
 * with auto-detected header rows and column mappings for preview or immediate import.
 */
function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function tryParseSpreadsheetMlXml(text: string, fileName: string): SheetTableData[] | null {
  const trimmed = text.trim();
  if (
    !trimmed.includes('<Workbook') ||
    !trimmed.includes('<Row') ||
    !trimmed.includes('<Cell')
  ) {
    return null;
  }

  const worksheetRegex = /<Worksheet\b[^>]*?(?:ss:Name="([^"]*)")?[^>]*>([\s\S]*?)<\/Worksheet>/gi;
  const sheets: SheetTableData[] = [];
  let wsMatch: RegExpExecArray | null;

  while ((wsMatch = worksheetRegex.exec(trimmed)) !== null) {
    const sheetName = decodeXmlEntities(wsMatch[1] || 'Planilha 1');
    const wsBody = wsMatch[2] || '';
    const rows: string[][] = [];

    const rowRegex = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = rowRegex.exec(wsBody)) !== null) {
      const rowBody = rowMatch[1] || '';
      const cells: string[] = [];
      const cellRegex = /<Cell\b[^>]*>([\s\S]*?)<\/Cell>/gi;
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
        const cellBody = cellMatch[1] || '';
        const dataMatch = cellBody.match(/<Data\b[^>]*>([\s\S]*?)<\/Data>/i);
        const rawVal = dataMatch ? dataMatch[1] : cellBody.replace(/<[^>]+>/g, '');
        cells.push(decodeXmlEntities(rawVal).trim());
      }
      if (cells.some((c) => c !== '')) {
        rows.push(cells);
      }
    }

    if (rows.length > 0) {
      sheets.push(buildSheetTableData(sheetName, rows, fileName));
    }
  }

  return sheets.length > 0 ? sheets : null;
}

export async function inspectRouteSpreadsheet(file: File): Promise<InspectedSpreadsheet> {
  const buffer = await file.arrayBuffer();
  const ext = file.name.split('.').pop()?.toLowerCase() || '';

  // Check if file is UTF-8 XML SpreadsheetML (.xls generated by RotaVoz Excel APK or Shopee)
  const decodedPreview = decodeTextBuffer(buffer);
  const xmlSheets = tryParseSpreadsheetMlXml(decodedPreview, file.name);
  if (xmlSheets && xmlSheets.length > 0) {
    let bestXmlIdx = 0;
    let bestXmlScore = -1;
    xmlSheets.forEach((s, idx) => {
      if (s.dataRows.length > 0 && s.score > bestXmlScore) {
        bestXmlScore = s.score;
        bestXmlIdx = idx;
      }
    });
    return {
      fileName: file.name,
      sheets: xmlSheets,
      selectedSheetIndex: bestXmlIdx,
    };
  }

  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
    const delimiter = ext === 'tsv' ? '\t' : detectDelimiter(decodedPreview);
    const rows = parseDelimitedText(decodedPreview, delimiter);
    const table = buildSheetTableData(file.name, rows, file.name);
    return {
      fileName: file.name,
      sheets: [table],
      selectedSheetIndex: 0,
    };
  }

  // Binary Excel / OpenDocument (.xlsx, .xls, .ods)
  const workbook = XLSX.read(buffer, { type: 'array', raw: false });
  if (!workbook.SheetNames.length) {
    throw new Error('O arquivo não contém nenhuma aba de planilha.');
  }

  const sheets: SheetTableData[] = workbook.SheetNames.map((sheetName) => {
    const sheet = workbook.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      raw: false,
      blankrows: false,
    });
    const stringMatrix = matrix.map((row) =>
      Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []
    );
    return buildSheetTableData(sheetName, stringMatrix, file.name);
  });

  // Select the sheet with highest score and at least 1 data row
  let bestIdx = 0;
  let bestScore = -1;
  sheets.forEach((s, idx) => {
    if (s.dataRows.length > 0 && s.score > bestScore) {
      bestScore = s.score;
      bestIdx = idx;
    }
  });

  return {
    fileName: file.name,
    sheets,
    selectedSheetIndex: bestIdx,
  };
}

/**
 * Parse a rich Brazilian address string (common in Shopee SPX single-column Destination Address)
 * into structured street, number, complement, neighborhood, city, and CEP.
 */
export function parseBrazilianAddressString(rawAddress: string): {
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  cep: string;
} {
  let working = String(rawAddress || '')
    .replace(/\s+/g, ' ')
    .replace(/\bBrasil\b/gi, '')
    .trim();

  // 1. Extract CEP if present
  let cep = '';
  const cepMatch = working.match(/(?:CEP\s*:?\s*)?(\d{5}-?\d{3})/i);
  if (cepMatch) {
    const digits = cepMatch[1].replace(/\D/g, '');
    cep = `${digits.slice(0, 5)}-${digits.slice(5)}`;
    working = working.replace(cepMatch[0], ' ').replace(/[,\-\s]+$/g, '').trim();
  }

  // 2. Extract UF / State if trailing (e.g., "São Paulo - SP", "Curitiba/PR", "Campinas, SP")
  let city = '';
  const ufMatch = working.match(/[,/-]\s*([A-Za-zÀ-ÿ\s]{2,35})\s*(?:[-/,]\s*|\s+)([A-Z]{2})\s*$/);
  if (ufMatch) {
    const candidateCity = ufMatch[1].trim();
    const uf = ufMatch[2].toUpperCase();
    const validUfs = new Set([
      'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS',
      'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC',
      'SP', 'SE', 'TO',
    ]);
    if (validUfs.has(uf) && candidateCity.length >= 2) {
      city = `${candidateCity} - ${uf}`;
      working = working.slice(0, working.length - ufMatch[0].length).trim();
    }
  }

  let street = '';
  let number = '';
  let complement = '';
  let neighborhood = '';

  // 3. Split by comma first (standard Shopee SPX: "Rua X, 498, Apto 72, Pinheiros")
  const commaParts = working
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  if (commaParts.length >= 2) {
    street = commaParts[0];
    const second = commaParts[1];
    const numMatch = second.match(/^(?:n[°º.]?\s*)?(\d+[A-Za-z]?|s\/?n)\b(.*)$/i);

    let extraParts: string[] = [];
    if (numMatch) {
      number = numMatch[1].toUpperCase() === 'SN' ? 'S/N' : numMatch[1];
      const remainder = numMatch[2].replace(/^[\s\-–,]+/, '').trim();
      if (remainder) extraParts.push(remainder);
      extraParts.push(...commaParts.slice(2));
    } else {
      // Maybe number is at the end of street part: "Rua X 498, Pinheiros"
      const streetInline = street.match(/^(.*?)\s+(?:n[°º.]?\s*)?(\d+[A-Za-z]?)$/i);
      if (streetInline && streetInline[1].trim().length >= 3) {
        street = streetInline[1].trim();
        number = streetInline[2];
        extraParts = commaParts.slice(1);
      } else {
        number = 'S/N';
        extraParts = commaParts.slice(1);
      }
    }

    // Separate complement vs neighborhood from extraParts
    const compPattern = /\b(apto|ap\.?|apartamento|bloco|bl\.?|casa|cs\.?|sala|sl\.?|loja|lj\.?|andar|torre|cond|condominio|lote|lt\.?|quadra|qd\.?|fundos|frente|portao|galpao|sobreloja|kitnet|ed\.?|edificio)\b/i;

    for (const part of extraParts) {
      // Split dash-separated sub-parts like "Apto 72 - Pinheiros"
      const subParts = part.split(/\s+[-–]\s+/).map((s) => s.trim()).filter(Boolean);
      for (const sp of subParts) {
        if (!sp) continue;
        if (compPattern.test(sp) || /^\d+[a-z]?$/i.test(sp)) {
          complement = complement ? `${complement} · ${sp}` : sp;
        } else if (!neighborhood) {
          neighborhood = sp;
        } else {
          complement = complement ? `${complement} · ${sp}` : sp;
        }
      }
    }
  } else {
    // No comma — try "Rua X 123 - Apto 4 - Bairro"
    const dashParts = working.split(/\s+[-–]\s+/).map((s) => s.trim()).filter(Boolean);
    const firstPart = dashParts[0] || working;
    const inlineMatch = firstPart.match(/^(.*?)\s+(?:n[°º.]?\s*)?(\d+[A-Za-z]?)(?:\s+(.*))?$/i);

    if (inlineMatch && inlineMatch[1].trim().length >= 3) {
      street = inlineMatch[1].trim();
      number = inlineMatch[2].trim();
      if (inlineMatch[3]) complement = inlineMatch[3].trim();
    } else {
      street = firstPart;
      number = 'S/N';
    }

    if (dashParts.length >= 2) {
      const rest = dashParts.slice(1);
      if (rest.length === 1) {
        const compPattern = /\b(apto|ap\.?|bloco|casa|sala|loja|andar|torre|fundos)\b/i;
        if (compPattern.test(rest[0])) {
          complement = complement ? `${complement} · ${rest[0]}` : rest[0];
        } else {
          neighborhood = rest[0];
        }
      } else {
        neighborhood = rest[rest.length - 1];
        const mid = rest.slice(0, -1).join(' · ');
        complement = complement ? `${complement} · ${mid}` : mid;
      }
    }
  }

  return {
    street: street || rawAddress.trim(),
    number: number || 'S/N',
    complement,
    neighborhood,
    city,
    cep,
  };
}

function parseCoordinateValue(raw: string, isLat: boolean): number | null {
  if (!raw) return null;
  const cleaned = String(raw).trim().replace(',', '.').replace(/[^\d.-]/g, '');
  if (!cleaned) return null;
  const val = parseFloat(cleaned);
  if (!Number.isFinite(val) || val === 0) return null;
  if (isLat && (val < -90 || val > 90)) return null;
  if (!isLat && (val < -180 || val > 180)) return null;
  return val;
}

function parseCombinedCoordinates(raw: string): { lat: number; lng: number } | null {
  if (!raw) return null;
  const matches = String(raw).match(/-?\d{1,3}[.,]\d{3,}/g);
  if (!matches || matches.length < 2) return null;
  const lat = parseCoordinateValue(matches[0], true);
  const lng = parseCoordinateValue(matches[1], false);
  if (lat === null || lng === null) return null;
  return { lat, lng };
}

function detectPlatform(orderNumber: string, rawPlatform: string, fileName: string): DeliveryPlatform {
  const combined = `${orderNumber} ${rawPlatform} ${fileName}`.toLowerCase();
  if (combined.includes('shopee') || combined.includes('spx') || /^br\d{10,}/i.test(orderNumber)) {
    return 'Shopee';
  }
  if (combined.includes('mercado') || combined.includes('meli') || /\bml\b/.test(combined)) {
    return 'Mercado Livre';
  }
  if (combined.includes('loggi')) return 'Loggi';
  if (combined.includes('amazon') || combined.includes('amz')) return 'Amazon';
  return 'Shopee';
}

export function cleanPhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits || digits.length < 8) return '';
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

export function formatPhoneDisplay(raw: string): string {
  const digits = cleanPhone(raw);
  if (!digits) return 'Sem contato';
  const local = digits.startsWith('55') && digits.length >= 12 ? digits.slice(2) : digits;
  if (local.length === 11) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }
  if (local.length === 10) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  }
  return raw;
}

/**
 * Build DeliveryPackage[] from an inspected sheet and a (possibly user-adjusted) column mapping.
 * Also supports phone-only spreadsheets (Código do Cliente / Nº do Pedido + Telefone) by associating
 * each row with the matching order in `existingPackages` and updating the Customer Name and Address
 * according to the order in the active route!
 */
export function buildPackagesFromSheet(
  sheet: SheetTableData,
  mapping: RouteColumnMapping,
  fileName: string,
  defaultCenter: { lat: number; lng: number } = { lat: -23.5614, lng: -46.6559 },
  crossSheetContacts?: {
    byOrder: Record<string, string>;
    byName: Record<string, string>;
    nameByOrder?: Record<string, string>;
    orderByName?: Record<string, string>;
  },
  existingPackages: DeliveryPackage[] = []
): ParsedRouteResult {
  const getCell = (row: string[], field: RouteFieldKey): string => {
    const idx = mapping[field];
    if (idx < 0 || idx >= row.length) return '';
    return String(row[idx] ?? '').trim();
  };

  const packages: DeliveryPackage[] = [];
  const geocodingNeededIds: string[] = [];
  let skippedRowsCount = 0;
  const alreadyMatchedRouteIds = new Set<string>();

  // Keep track of valid coords found so fallback jitter can anchor near the real city if partial
  const validCoords: Array<{ lat: number; lng: number }> = [];

  sheet.dataRows.forEach((row, idx) => {
    if (!row || row.every((c) => !String(c || '').trim())) {
      skippedRowsCount++;
      return;
    }

    const rawAddress = getCell(row, 'address');
    const explicitCep = getCell(row, 'cep');
    const explicitNeighborhood = getCell(row, 'neighborhood');

    // Extract phone, customer/order code, buyer name, and sequence early so phone spreadsheets work even without an address column
    const rawMappedPhone = getCell(row, 'phone');
    const scannedRowPhone =
      extractBrazilianPhoneFromText(rawMappedPhone) ||
      cleanPhone(rawMappedPhone) ||
      scanRowForPhone(row, [mapping.orderNumber, mapping.cep, mapping.lat, mapping.lng, mapping.coordinates]) ||
      '';

    let rawOrder = getCell(row, 'orderNumber');
    if (!rawOrder) {
      const scannedOrd = row.find((cell) =>
        /\b(?:BR[A-Z0-9]{5,20}|SPX[A-Z0-9]{4,20}|MLB\d{6,20}|LP\d{6,20})\b/i.test(String(cell || ''))
      );
      if (scannedOrd) {
        const m = String(scannedOrd).match(
          /\b(BR[A-Z0-9]{5,20}|SPX[A-Z0-9]{4,20}|MLB\d{6,20}|LP\d{6,20})\b/i
        );
        rawOrder = m ? m[1].toUpperCase() : String(scannedOrd).trim();
      }
    }
    // Also check if any unmapped cell matches an existing package order suffix or code
    if (!rawOrder && existingPackages.length > 0) {
      for (let cIdx = 0; cIdx < row.length; cIdx++) {
        if (cIdx === mapping.phone || cIdx === mapping.address || cIdx === mapping.buyerName) continue;
        const cellVal = String(row[cIdx] || '').trim();
        const normCell = normAlnumOrder(cellVal);
        if (normCell.length >= 3 && normCell.length <= 20 && /\d/.test(normCell)) {
          const hit = existingPackages.find((p) => {
            const pOrd = normAlnumOrder(p.orderNumber);
            return pOrd === normCell || pOrd.endsWith(normCell);
          });
          if (hit) {
            rawOrder = hit.orderNumber;
            break;
          }
        }
      }
    }

    const seqStr = getCell(row, 'sequence');
    const parsedSeq = seqStr && Number.isFinite(Number(seqStr)) ? Number(seqStr) : -1;

    let rawBuyer = getCell(row, 'buyerName');
    if (!rawBuyer && rawOrder && crossSheetContacts?.nameByOrder?.[rawOrder.toLowerCase().trim()]) {
      rawBuyer = crossSheetContacts.nameByOrder[rawOrder.toLowerCase().trim()];
    }
    if (!rawOrder && rawBuyer && crossSheetContacts?.orderByName?.[rawBuyer.toLowerCase().trim()]) {
      rawOrder = crossSheetContacts.orderByName[rawBuyer.toLowerCase().trim()];
    }

    // Skip repeated header rows or total/summary footer rows inside spreadsheets
    const normAddr = normHeader(rawAddress);
    const normOrd = normHeader(rawOrder);
    if (
      normAddr === 'endereco' ||
      normAddr === 'destination address' ||
      normAddr === 'address' ||
      normAddr === 'logradouro' ||
      normAddr.startsWith('total de ') ||
      normAddr === 'total' ||
      normOrd === 'spx tn' ||
      normOrd === 'pedido' ||
      normOrd === 'numero do pedido' ||
      normOrd === 'codigo do cliente' ||
      normOrd === 'cod cliente' ||
      normOrd === 'codigo'
    ) {
      skippedRowsCount++;
      return;
    }

    const parsedAddr =
      rawAddress || explicitCep
        ? parseBrazilianAddressString(rawAddress || `CEP ${explicitCep}`)
        : { street: '', number: 'S/N', complement: '', neighborhood: '', city: '', cep: '' };

    // Sanitize explicit house number (avoid accidentally using a long tracking code or phone)
    const rawExplicitNum = getCell(row, 'number');
    const safeExplicitNum =
      rawExplicitNum && rawExplicitNum.length <= 10 && !/^br\d{6,}/i.test(rawExplicitNum)
        ? rawExplicitNum
        : '';

    // Match against the active route (`existingPackages`) by Código do Cliente / Nº do Pedido / Sequência / Endereço / Nome!
    const hasRealSheetAddress =
      Boolean(parsedAddr.street) &&
      parsedAddr.street !== 'Endereço da Planilha' &&
      parsedAddr.street !== 'Endereço capturado via APK';

    const allowPositionalRouteMatch =
      !hasRealSheetAddress ||
      (Boolean(scannedRowPhone) && !rawOrder && !isValidCustomerName(rawBuyer));

    const matchedRoutePkg =
      existingPackages.length > 0
        ? findMatchingRoutePackage(
            existingPackages,
            {
              orderNumber: rawOrder,
              buyerName: isValidCustomerName(rawBuyer) ? rawBuyer : undefined,
              street: hasRealSheetAddress ? parsedAddr.street : undefined,
              number: safeExplicitNum || parsedAddr.number,
              sequence: parsedSeq > 0 ? parsedSeq : undefined,
              fallbackIndex: idx,
            },
            allowPositionalRouteMatch,
            alreadyMatchedRouteIds
          )
        : null;

    if (matchedRoutePkg) {
      alreadyMatchedRouteIds.add(matchedRoutePkg.id);
    }

    // If this row has no address, no CEP, no phone, no order number, and didn't match any route package, skip it
    if (!hasRealSheetAddress && !explicitCep && !scannedRowPhone && !rawOrder && !matchedRoutePkg) {
      skippedRowsCount++;
      return;
    }

    const street =
      (hasRealSheetAddress ? parsedAddr.street : '') ||
      matchedRoutePkg?.street ||
      'Endereço da Planilha';
    const number =
      safeExplicitNum ||
      (hasRealSheetAddress && parsedAddr.number && parsedAddr.number !== 'S/N'
        ? parsedAddr.number
        : '') ||
      matchedRoutePkg?.number ||
      'S/N';

    const explicitComplement = getCell(row, 'complement');
    const complement =
      [hasRealSheetAddress ? parsedAddr.complement : '', explicitComplement]
        .filter((v, i, arr) => v && arr.indexOf(v) === i)
        .join(' · ') ||
      matchedRoutePkg?.complement ||
      '';

    const neighborhood =
      explicitNeighborhood ||
      (hasRealSheetAddress ? parsedAddr.neighborhood : '') ||
      matchedRoutePkg?.neighborhood ||
      '';
    const explicitCity = getCell(row, 'city');
    const explicitState = getCell(row, 'state');
    const combinedCity =
      (explicitCity && explicitState && !explicitCity.toUpperCase().includes(explicitState.toUpperCase())
        ? `${explicitCity} - ${explicitState.toUpperCase()}`
        : explicitCity || (hasRealSheetAddress ? parsedAddr.city : '')) ||
      matchedRoutePkg?.city ||
      '';

    const cep = explicitCep || (hasRealSheetAddress ? parsedAddr.cep : '') || matchedRoutePkg?.cep || '';

    const orderNumber =
      matchedRoutePkg?.orderNumber ||
      (rawOrder && !/^\d{1,3}$/.test(rawOrder) ? rawOrder : '') ||
      rawOrder ||
      `BR${Date.now().toString().slice(-7)}${String(idx + 1).padStart(3, '0')}`;

    // When associating a phone spreadsheet or order code with an active route order, update buyerName from the active route order!
    const routeBuyerValid =
      matchedRoutePkg && isValidCustomerName(matchedRoutePkg.buyerName);
    const sheetBuyerValid = Boolean(rawBuyer && isValidCustomerName(rawBuyer));

    const buyerName =
      (routeBuyerValid && matchedRoutePkg ? matchedRoutePkg.buyerName : '') ||
      (sheetBuyerValid ? rawBuyer : '') ||
      crossSheetContacts?.nameByOrder?.[orderNumber.toLowerCase().trim()] ||
      matchedRoutePkg?.buyerName ||
      rawBuyer ||
      `Cliente #${idx + 1}`;

    const phone =
      scannedRowPhone ||
      crossSheetContacts?.byOrder[orderNumber.toLowerCase().trim()] ||
      crossSheetContacts?.byName[buyerName.toLowerCase().trim()] ||
      matchedRoutePkg?.phone ||
      '';
    const notes = getCell(row, 'notes') || matchedRoutePkg?.notes || '';
    const rawPlatform = getCell(row, 'platform');

    let lat = parseCoordinateValue(getCell(row, 'lat'), true);
    let lng = parseCoordinateValue(getCell(row, 'lng'), false);

    if (lat === null || lng === null) {
      const combined = parseCombinedCoordinates(getCell(row, 'coordinates'));
      if (combined) {
        lat = combined.lat;
        lng = combined.lng;
      }
    }

    if ((lat === null || lng === null) && matchedRoutePkg) {
      lat = matchedRoutePkg.lat;
      lng = matchedRoutePkg.lng;
    }

    const id =
      matchedRoutePkg?.id ||
      `pkg-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
    const hasValidCoords = lat !== null && lng !== null;

    if (hasValidCoords && lat !== null && lng !== null) {
      validCoords.push({ lat, lng });
    } else {
      geocodingNeededIds.push(id);
      lat = defaultCenter.lat;
      lng = defaultCenter.lng;
    }

    packages.push({
      id,
      orderNumber,
      buyerName,
      phone,
      street,
      number,
      complement,
      neighborhood,
      city: combinedCity,
      cep,
      lat,
      lng,
      platform: matchedRoutePkg?.platform || detectPlatform(orderNumber, rawPlatform, fileName),
      status: matchedRoutePkg?.status || 'pending',
      vehicleZone: matchedRoutePkg?.vehicleZone || 'unassigned',
      notes: notes || undefined,
      importedSequence:
        parsedSeq > 0
          ? parsedSeq
          : matchedRoutePkg?.importedSequence ?? idx + 1,
    });
  });

  // If some packages need geocoding, apply deterministic spread around the anchor centroid (never stacked at 0 distance)
  const anchor =
    validCoords.length > 0
      ? {
          lat: validCoords.reduce((s, c) => s + c.lat, 0) / validCoords.length,
          lng: validCoords.reduce((s, c) => s + c.lng, 0) / validCoords.length,
        }
      : defaultCenter;

  const neededSet = new Set(geocodingNeededIds);
  let jitterIdx = 0;
  const finalPackages = packages.map((pkg) => {
    if (!neededSet.has(pkg.id)) return pkg;
    const angle = (jitterIdx * 137.5 * Math.PI) / 180;
    const radius = 0.0025 + (jitterIdx % 8) * 0.0014;
    jitterIdx++;
    return {
      ...pkg,
      lat: Number((anchor.lat + Math.cos(angle) * radius).toFixed(6)),
      lng: Number((anchor.lng + Math.sin(angle) * radius).toFixed(6)),
    };
  });

  return {
    packages: finalPackages,
    detectedFormat: sheet.detectedFormat,
    needsGeocodingCount: geocodingNeededIds.length,
    geocodingNeededIds,
    skippedRowsCount,
  };
}

export async function parseRouteSpreadsheet(
  file: File,
  defaultCenter: { lat: number; lng: number } = { lat: -23.5614, lng: -46.6559 },
  existingPackages: DeliveryPackage[] = []
): Promise<ParsedRouteResult> {
  const inspected = await inspectRouteSpreadsheet(file);
  const sheet = inspected.sheets[inspected.selectedSheetIndex];
  if (!sheet || sheet.dataRows.length === 0) {
    throw new Error('A planilha está vazia ou não possui linhas de entrega legíveis.');
  }
  const crossContacts =
    inspected.sheets.length > 1 ? extractContactsAcrossSheets(inspected.sheets) : undefined;
  const result = buildPackagesFromSheet(
    sheet,
    sheet.autoMapping,
    file.name,
    defaultCenter,
    crossContacts,
    existingPackages
  );
  if (result.packages.length === 0) {
    throw new Error(
      'Nenhum endereço ou código de pedido válido foi identificado automaticamente. Use o mapeamento de colunas para escolher as colunas.'
    );
  }
  return result;
}

/**
 * Parse raw pasted text (e.g. copied from Excel, WhatsApp, or plain list of addresses).
 */
export function parseRawRouteText(
  rawText: string,
  defaultCenter: { lat: number; lng: number } = { lat: -23.5614, lng: -46.6559 },
  existingPackages: DeliveryPackage[] = []
): ParsedRouteResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Cole pelo menos uma linha com endereço ou contato para importar.');
  }

  const delimiter = detectDelimiter(trimmed);
  const rows = parseDelimitedText(trimmed, delimiter);

  // If only 1 column, treat every line as a full address (with optional "Nome - Endereço")
  if (rows.every((r) => r.length === 1)) {
    const matrix = rows.map((r, i) => [String(i + 1), r[0]]);
    const table = buildSheetTableData('Lista Colada', [['Ordem', 'Endereço'], ...matrix], 'lista.txt');
    return buildPackagesFromSheet(table, table.autoMapping, 'lista.txt', defaultCenter, undefined, existingPackages);
  }

  const table = buildSheetTableData('Lista Colada', rows, 'lista.csv');
  return buildPackagesFromSheet(table, table.autoMapping, 'lista.csv', defaultCenter, undefined, existingPackages);
}

function normAlnumOrder(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function isValidCustomerName(name: string): boolean {
  const trimmed = String(name || '').trim();
  if (trimmed.length < 2 || trimmed.length > 70) return false;
  const lower = normHeader(trimmed);
  if (!lower) return false;
  if (
    lower === 'cliente' ||
    lower === 'comprador' ||
    lower === 'destinatario' ||
    lower === 'recebedor' ||
    lower === 'sem nome' ||
    /^cliente\s*\d+$/.test(lower) ||
    /^comprador\s*\d+$/.test(lower) ||
    /^ped\s*\d+$/.test(lower) ||
    /^cod(?:igo)?\s*\d+$/.test(lower) ||
    /^cli\s*\d+$/.test(lower)
  ) {
    return false;
  }
  // Reject status, platform, and address keywords that are not person names
  if (
    /^(pendente|entregue|em rota|ausente|problema|shopee|spx|mercado livre|meli|loggi|amazon|sim|nao|ok|rota|total|observacao|portaria)$/i.test(
      lower
    )
  ) {
    return false;
  }
  if (/^\d+$/.test(trimmed.replace(/[\s()-+./-]/g, ''))) return false;
  // Reject alphanumeric customer/tracking codes with digits like "CLI-102", "C001", "BR268940120384A"
  if (/^[A-Z]{1,5}[-_]?\d{1,18}[A-Z0-9]*$/i.test(trimmed)) return false;
  if (/\b(BR\d{5,}|SPX[A-Z0-9]{4,}|MLB\d{6,}|LP\d{6,})\b/i.test(trimmed)) return false;
  return /[A-Za-zÀ-ÿ]{2,}/.test(trimmed);
}

/**
 * Finds the matching package in the active route (`existingPackages`) by:
 * 1. Exact order number / customer code
 * 2. Suffix / partial order number (3+ chars, e.g. last 3-10 chars of BR tracking code or customer code)
 * 3. Route sequence / stop index (1-based, including codes like "CLI-01", "COD-2", "#3", "01")
 * 4. Street + house number
 * 5. Valid customer name
 * 6. Optional positional index in route (when extracting a phone list/spreadsheet for the current route)
 */
export function findMatchingRoutePackage(
  existingPackages: DeliveryPackage[],
  candidate: {
    orderNumber?: string;
    buyerName?: string;
    street?: string;
    number?: string;
    sequence?: number;
    fallbackIndex?: number;
  },
  allowPositionalFallback = false,
  alreadyMatchedIds?: Set<string>
): DeliveryPackage | null {
  if (!existingPackages || existingPackages.length === 0) return null;

  const rawOrd = String(candidate.orderNumber || '').trim();
  const cleanOrd = normAlnumOrder(rawOrd);
  const isFakeOrd = /^ped\d+$/i.test(cleanOrd);

  // 1. Exact order number / customer code match
  if (cleanOrd && !isFakeOrd) {
    const exact = existingPackages.find(
      (p) => normAlnumOrder(p.orderNumber) === cleanOrd
    );
    if (exact) return exact;
  }

  // 2. Partial / Suffix order number match (e.g., last 3-10 chars of BR268940120384A or customer code)
  if (cleanOrd && !isFakeOrd && cleanOrd.length >= 3) {
    const suffixMatch = existingPackages.find((p) => {
      const pOrd = normAlnumOrder(p.orderNumber);
      if (!pOrd || pOrd.length < 3) return false;
      return (
        pOrd.endsWith(cleanOrd) ||
        cleanOrd.endsWith(pOrd) ||
        (cleanOrd.length >= 5 &&
          (pOrd.includes(cleanOrd) || cleanOrd.includes(pOrd)))
      );
    });
    if (suffixMatch) return suffixMatch;
  }

  // 3. If rawOrd is a small integer (1..N) or prefixed customer code like "CLI-01", "COD 2", "C03", "#4",
  //    match against route sequence / stop order number
  const prefixedSeqMatch = rawOrd.match(/^(?:cli|cliente|cod|codigo|parada|seq|ordem|p|c|#)?[-_\s#0]*(\d{1,3})$/i);
  const numericSeq =
    candidate.sequence && candidate.sequence > 0
      ? candidate.sequence
      : prefixedSeqMatch
      ? Number(prefixedSeqMatch[1])
      : -1;

  if (numericSeq > 0 && numericSeq <= existingPackages.length) {
    const bySeqField = existingPackages.find(
      (p) => p.importedSequence === numericSeq && (!alreadyMatchedIds || !alreadyMatchedIds.has(p.id))
    );
    if (bySeqField) return bySeqField;
    const byPos = existingPackages[numericSeq - 1];
    if (byPos && (!alreadyMatchedIds || !alreadyMatchedIds.has(byPos.id))) {
      return byPos;
    }
  }

  // 4. Match by Street + House Number (or flexible street substring + house number, or unique street name)
  const normSt = normHeader(candidate.street || '');
  const normNum = normHeader(candidate.number || '');
  const stripStreetPrefix = (s: string) =>
    s
      .replace(
        /^(?:rua|r|avenida|av|alameda|al|travessa|tv|estrada|est|rodovia|rod|praca|pca)\s+/,
        ''
      )
      .trim();

  if (
    normSt &&
    normSt !== 'endereco da planilha' &&
    normSt !== 'endereco capturado via apk'
  ) {
    const coreCandSt = stripStreetPrefix(normSt);
    if (normNum && normNum !== 'sn') {
      // Exact street + number
      const byExactAddr = existingPackages.find(
        (p) => normHeader(p.street) === normSt && normHeader(p.number) === normNum
      );
      if (byExactAddr) return byExactAddr;

      // Core street substring + exact number (e.g. " Vergueiro" vs "Rua Vergueiro")
      if (coreCandSt.length >= 3) {
        const byCoreAddr = existingPackages.find((p) => {
          const pCoreSt = stripStreetPrefix(normHeader(p.street));
          const pNum = normHeader(p.number);
          return (
            pNum === normNum &&
            pCoreSt.length >= 3 &&
            (pCoreSt === coreCandSt ||
              pCoreSt.includes(coreCandSt) ||
              coreCandSt.includes(pCoreSt))
          );
        });
        if (byCoreAddr) return byCoreAddr;
      }
    }

    // If street name is distinctive and matches an unmatched route package on that same street
    if (coreCandSt.length >= 4) {
      const byStreetOnly = existingPackages.find((p) => {
        if (alreadyMatchedIds && alreadyMatchedIds.has(p.id)) return false;
        const pCoreSt = stripStreetPrefix(normHeader(p.street));
        return (
          pCoreSt.length >= 4 &&
          (pCoreSt === coreCandSt ||
            pCoreSt.includes(coreCandSt) ||
            coreCandSt.includes(pCoreSt))
        );
      });
      if (byStreetOnly) return byStreetOnly;
    }
  }

  // 5. Match by Customer Name (if valid)
  if (candidate.buyerName && isValidCustomerName(candidate.buyerName)) {
    const normBuyer = normHeader(candidate.buyerName);
    const byName = existingPackages.find((p) => {
      const pName = normHeader(p.buyerName);
      return (
        pName === normBuyer ||
        (pName.length >= 4 &&
          normBuyer.length >= 4 &&
          (pName.includes(normBuyer) || normBuyer.includes(pName)))
      );
    });
    if (byName) return byName;
  }

  // 6. Positional route fallback (when extracting/associating a phone spreadsheet or list for the current route)
  if (
    allowPositionalFallback &&
    typeof candidate.fallbackIndex === 'number' &&
    candidate.fallbackIndex >= 0 &&
    candidate.fallbackIndex < existingPackages.length
  ) {
    const posPkg = existingPackages[candidate.fallbackIndex];
    if (posPkg && (!alreadyMatchedIds || !alreadyMatchedIds.has(posPkg.id))) {
      return posPkg;
    }
  }

  return null;
}

/**
 * Extracts phone numbers (and optional order numbers / customer names / addresses) from
 * pasted text or screen captures, associates each order number with the customer, and
 * automatically updates the customer's name according to the order in the active route.
 */
export function extractPhonesAndSyncWithRoute(
  rawText: string,
  existingPackages: DeliveryPackage[]
): {
  packages: DeliveryPackage[];
  extractedItems: DeliveryPackage[];
  extractedPhonesCount: number;
  matchedRouteOrdersCount: number;
  updatedNamesFromRouteCount: number;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      packages: existingPackages,
      extractedItems: [],
      extractedPhonesCount: 0,
      matchedRouteOrdersCount: 0,
      updatedNamesFromRouteCount: 0,
    };
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Check if each line is a separate entry (either contains a phone number, a delimiter, or an order code)
  const linesWithPhones = lines.filter(
    (l) => Boolean(extractBrazilianPhoneFromText(l)) || l.replace(/\D/g, '').length >= 10
  );
  const treatLineByLine =
    lines.length > 1 &&
    (linesWithPhones.length >= Math.ceil(lines.length * 0.5) ||
      lines.filter((l) => /[;|\t,]/.test(l)).length >= Math.ceil(lines.length * 0.5));

  const chunks = treatLineByLine
    ? lines
    : trimmed
        .split(/\n\s*\n|^---+$/m)
        .map((b) => b.trim())
        .filter(Boolean);

  const baseLat = existingPackages[0]?.lat ?? -23.564;
  const baseLng = existingPackages[0]?.lng ?? -46.685;
  const alreadyMatchedIds = new Set<string>();
  const extractedItems: DeliveryPackage[] = [];
  let extractedPhonesCount = 0;
  let matchedRouteOrdersCount = 0;
  let updatedNamesFromRouteCount = 0;

  chunks.forEach((chunk, idx) => {
    const chunkLines = chunk
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (chunkLines.length === 0) return;

    let orderNumber = '';
    let sequenceNum = -1;
    let phone = '';
    let rawAddress = '';
    let buyerName = '';

    // Tokenize if single line with delimiters
    const tokens =
      chunkLines.length === 1 && /[;|\t]/.test(chunkLines[0])
        ? chunkLines[0]
            .split(/[;|\t]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : chunkLines;

    for (const tok of tokens) {
      // 1. Check for standard tracking code (BR..., SPX..., ML..., LP...)
      const ordMatch = tok.match(
        /\b(BR[A-Z0-9]{5,20}|SPX[A-Z0-9]{4,20}|ML[B]?\d{6,20}|LP\d{6,20}|PED-\d+)\b/i
      );
      if (ordMatch && !orderNumber) {
        orderNumber = ordMatch[1].toUpperCase();
      }

      // 2. Check for phone number (strip any found tracking code first so BR digits aren't confused with phones)
      const tokWithoutOrder = orderNumber ? tok.replace(new RegExp(orderNumber, 'ig'), ' ') : tok;
      const foundPhone =
        extractBrazilianPhoneFromText(tokWithoutOrder) ||
        (tokWithoutOrder.replace(/\D/g, '').length >= 10 &&
        tokWithoutOrder.replace(/\D/g, '').length <= 13 &&
        !/[A-Za-z]{3,}/.test(tokWithoutOrder)
          ? cleanPhone(tokWithoutOrder)
          : '');
      if (foundPhone && !phone) {
        phone = cleanPhone(foundPhone);
      }

      // 3. Check for explicit sequence / stop number (e.g. "#1", "Parada 2", "Pedido 3", or standalone "1")
      if (sequenceNum < 0) {
        const seqMatch =
          tok.match(/^(?:parada|pedido|seq|ordem|#)\s*(\d{1,3})\b/i) ||
          (/^\d{1,3}$/.test(tok) ? [tok, tok] : null);
        if (seqMatch) {
          sequenceNum = Number(seqMatch[1]);
        }
      }

      // 4. Check for partial order code matching an existing package in route (e.g. last 4-8 chars typed by driver)
      if (!orderNumber && existingPackages.length > 0) {
        const cleanTok = tokWithoutOrder
          .replace(/(?:\+?55\s*)?\(?[1-9]{2}\)?\s*9?\d{4}[-.\s]?\d{4}/g, ' ')
          .trim();
        const candidateCodes = cleanTok.match(/\b[A-Z0-9]{4,18}\b/gi) || [];
        for (const cand of candidateCodes) {
          const normCand = normAlnumOrder(cand);
          if (normCand.length >= 4 && /\d/.test(normCand)) {
            const routeHit = existingPackages.find((p) => {
              const pOrd = normAlnumOrder(p.orderNumber);
              return pOrd === normCand || pOrd.endsWith(normCand);
            });
            if (routeHit) {
              orderNumber = routeHit.orderNumber;
              break;
            }
          }
        }
      }

      // 5. Check for street/address
      if (
        !rawAddress &&
        (/\b(rua|av\.?|avenida|alameda|travessa|estrada|rodovia|praça|praca)\b/i.test(tok) ||
          /\bcep\s*:?\s*\d{5}-?\d{3}\b/i.test(tok))
      ) {
        rawAddress = tok
          .replace(/^(endereço|endereco|destination address)\s*:\s*/i, '')
          .trim();
      }
    }

    // 6. Extract Customer Name (removing order code, phone, and address from the text)
    for (const tok of tokens) {
      if (rawAddress && tok.includes(rawAddress)) continue;
      let candidate = tok
        .replace(/^(comprador|cliente|destinatário|destinatario|nome|buyer name)\s*[:\-]\s*/i, '')
        .trim();
      if (orderNumber) {
        const escapedOrder = orderNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        candidate = candidate.replace(new RegExp(escapedOrder, 'ig'), ' ').trim();
      }
      candidate = candidate
        .replace(/(?:\+?55[\s.-]?)?\(?0?[1-9][0-9]\)?[\s.-]?(?:9[\s.-]?\d{4}|\d{4})[\s.-]?\d{4}/g, ' ')
        .replace(/^(?:parada|pedido|seq|ordem|#)\s*\d{1,3}\b[\s\-:.]*/i, '')
        .replace(/^[\s\-:;,.|]+|[\s\-:;,.|]+$/g, '')
        .trim();

      if (isValidCustomerName(candidate)) {
        buyerName = candidate;
        break;
      }
    }

    if (phone) extractedPhonesCount++;

    const parsedAddr = rawAddress
      ? parseBrazilianAddressString(rawAddress)
      : { street: '', number: '', complement: '', neighborhood: '', city: '', cep: '' };

    // Match with the active route package!
    // Allow positional fallback if the user pasted a list of phones without explicit order numbers
    const allowPositional = !orderNumber && !buyerName && !parsedAddr.street && Boolean(phone);
    const matchedRoutePkg = findMatchingRoutePackage(
      existingPackages,
      {
        orderNumber,
        buyerName,
        street: parsedAddr.street,
        number: parsedAddr.number,
        sequence: sequenceNum > 0 ? sequenceNum : undefined,
        fallbackIndex: idx,
      },
      allowPositional,
      alreadyMatchedIds
    );

    if (matchedRoutePkg) {
      alreadyMatchedIds.add(matchedRoutePkg.id);
      matchedRouteOrdersCount++;
    }

    // Determine final Order Number and Customer Name:
    // - Always associate the Order Number with the Customer
    // - When extracting phone numbers, update the Customer Name according to the order in route!
    const routeHasValidName =
      matchedRoutePkg && isValidCustomerName(matchedRoutePkg.buyerName);
    const incomingHasValidName = isValidCustomerName(buyerName);

    let finalBuyerName = '';
    if (routeHasValidName && matchedRoutePkg) {
      // Prioritize updating the customer name according to the order in route when extracting phones,
      // unless the route had a generic name and the incoming entry has a real customer name
      finalBuyerName = matchedRoutePkg.buyerName;
      if (!incomingHasValidName || normHeader(buyerName) !== normHeader(matchedRoutePkg.buyerName)) {
        updatedNamesFromRouteCount++;
      }
      // If the user explicitly typed "Pedido ; Nome Novo ; Telefone" with a fuller name, allow enriching
      if (
        incomingHasValidName &&
        tokens.length >= 2 &&
        buyerName.length > matchedRoutePkg.buyerName.length &&
        normHeader(buyerName).includes(normHeader(matchedRoutePkg.buyerName.split(' ')[0]))
      ) {
        finalBuyerName = buyerName;
      }
    } else if (incomingHasValidName) {
      finalBuyerName = buyerName;
    } else if (matchedRoutePkg?.buyerName) {
      finalBuyerName = matchedRoutePkg.buyerName;
    } else {
      finalBuyerName = `Cliente #${idx + 1}`;
    }

    const finalOrderNumber =
      (orderNumber && !/^ped-\d+$/i.test(orderNumber) ? orderNumber : '') ||
      matchedRoutePkg?.orderNumber ||
      orderNumber ||
      `PED-${idx + 1}`;

    if (!phone && !incomingHasValidName && !orderNumber && !parsedAddr.street) {
      return;
    }

    extractedItems.push({
      id: matchedRoutePkg?.id || `pkg-ext-${Date.now()}-${idx}`,
      orderNumber: finalOrderNumber,
      buyerName: finalBuyerName,
      phone: phone || matchedRoutePkg?.phone || '',
      street:
        parsedAddr.street ||
        matchedRoutePkg?.street ||
        'Endereço da Planilha',
      number:
        (parsedAddr.number && parsedAddr.number !== 'S/N' ? parsedAddr.number : '') ||
        matchedRoutePkg?.number ||
        'S/N',
      complement: parsedAddr.complement || matchedRoutePkg?.complement || '',
      neighborhood: parsedAddr.neighborhood || matchedRoutePkg?.neighborhood || '',
      city: parsedAddr.city || matchedRoutePkg?.city || '',
      cep: parsedAddr.cep || matchedRoutePkg?.cep || '',
      lat: matchedRoutePkg?.lat ?? baseLat + ((idx % 9) - 4) * 0.0022,
      lng: matchedRoutePkg?.lng ?? baseLng + ((idx % 7) - 3) * 0.0022,
      platform: matchedRoutePkg?.platform || 'Shopee',
      status: matchedRoutePkg?.status || 'pending',
      vehicleZone: matchedRoutePkg?.vehicleZone || 'unassigned',
      importedSequence: matchedRoutePkg?.importedSequence ?? idx + 1,
    });
  });

  const merged = mergeAndUpdatePackagesWithContacts(
    existingPackages,
    extractedItems,
    false
  );

  return {
    packages: merged.packages,
    extractedItems,
    extractedPhonesCount,
    matchedRouteOrdersCount: Math.max(matchedRouteOrdersCount, merged.matchedExistingCount),
    updatedNamesFromRouteCount,
  };
}

/**
 * Parse a separate Shopee Buyer Contacts list (CSV/XLSX or pasted text)
 * and merge phone numbers into existing packages by orderNumber or buyerName.
 */
export function parseContactTextAndMerge(
  rawText: string,
  existingPackages: DeliveryPackage[]
): { updated: DeliveryPackage[]; matchedCount: number } {
  const res = extractPhonesAndSyncWithRoute(rawText, existingPackages);
  return {
    updated: res.packages,
    matchedCount: res.matchedRouteOrdersCount,
  };
}

export async function parseContactFileAndMerge(
  file: File,
  existingPackages: DeliveryPackage[]
): Promise<{ updated: DeliveryPackage[]; matchedCount: number }> {
  const res = await parseContactsSpreadsheetForWhatsApp(file, existingPackages, false);
  return {
    updated: res.packages,
    matchedCount: res.matchedExistingCount,
  };
}

export interface WhatsAppContactsSpreadsheetResult {
  packages: DeliveryPackage[];
  extractedItems: DeliveryPackage[];
  inspectedSheet: SheetTableData;
  usedMapping: RouteColumnMapping;
  importedOrdersCount: number;
  uniqueBuyersCount: number;
  multiOrderBuyersCount: number;
  matchedExistingCount: number;
  updatedNamesFromRouteCount: number;
}

/**
 * Builds or merges WhatsApp contacts from an already-inspected sheet (`SheetTableData`)
 * using optional user-selected column overrides for Código do Cliente / Nº do Pedido, Telefone, Nome, and Endereço.
 * Associates each Código do Cliente / Nº do Pedido with the active route (`existingPackages`) and
 * automatically updates the Customer Name (`buyerName`) and Address according to the order in the active route.
 */
export function buildWhatsAppContactsFromInspectedSheet(
  sheet: SheetTableData,
  existingPackages: DeliveryPackage[],
  replaceExisting = false,
  fileName = 'planilha.xlsx',
  columnOverrides?: Partial<Pick<RouteColumnMapping, 'orderNumber' | 'phone' | 'buyerName' | 'address' | 'sequence'>>,
  crossContacts?: {
    byOrder: Record<string, string>;
    byName: Record<string, string>;
    nameByOrder?: Record<string, string>;
    orderByName?: Record<string, string>;
  }
): WhatsAppContactsSpreadsheetResult {
  const mapping: RouteColumnMapping = {
    ...sheet.autoMapping,
    ...(columnOverrides?.orderNumber !== undefined ? { orderNumber: columnOverrides.orderNumber } : {}),
    ...(columnOverrides?.phone !== undefined ? { phone: columnOverrides.phone } : {}),
    ...(columnOverrides?.buyerName !== undefined ? { buyerName: columnOverrides.buyerName } : {}),
    ...(columnOverrides?.address !== undefined ? { address: columnOverrides.address } : {}),
    ...(columnOverrides?.sequence !== undefined ? { sequence: columnOverrides.sequence } : {}),
  };

  // Avoid duplicate assignment when user overrides a column to one that was previously auto-assigned to another field
  if (columnOverrides?.orderNumber !== undefined && columnOverrides.orderNumber >= 0) {
    if (mapping.buyerName === columnOverrides.orderNumber && columnOverrides.buyerName === undefined) {
      mapping.buyerName = -1;
    }
    if (mapping.sequence === columnOverrides.orderNumber && columnOverrides.sequence === undefined) {
      mapping.sequence = -1;
    }
  }
  if (columnOverrides?.phone !== undefined && columnOverrides.phone >= 0) {
    if (mapping.orderNumber === columnOverrides.phone && columnOverrides.orderNumber === undefined) {
      mapping.orderNumber = -1;
    }
    if (mapping.buyerName === columnOverrides.phone && columnOverrides.buyerName === undefined) {
      mapping.buyerName = -1;
    }
    if (mapping.address === columnOverrides.phone && columnOverrides.address === undefined) {
      mapping.address = -1;
    }
  }
  if (columnOverrides?.address !== undefined && columnOverrides.address >= 0) {
    if (mapping.orderNumber === columnOverrides.address && columnOverrides.orderNumber === undefined) {
      mapping.orderNumber = -1;
    }
    if (mapping.phone === columnOverrides.address && columnOverrides.phone === undefined) {
      mapping.phone = -1;
    }
    if (mapping.buyerName === columnOverrides.address && columnOverrides.buyerName === undefined) {
      mapping.buyerName = -1;
    }
  }

  // First try the standard sheet builder if an address column was detected
  const standardBuilt =
    mapping.address >= 0
      ? buildPackagesFromSheet(
          sheet,
          mapping,
          fileName,
          existingPackages[0]
            ? { lat: existingPackages[0].lat, lng: existingPackages[0].lng }
            : { lat: -23.5614, lng: -46.6559 },
          crossContacts,
          existingPackages
        ).packages
      : [];

  const baseLat = existingPackages[0]?.lat ?? -23.5614;
  const baseLng = existingPackages[0]?.lng ?? -46.6559;

  const extractedPackages: DeliveryPackage[] = [];
  const rowsToProcess = sheet.dataRows;
  const alreadyMatchedRouteIds = new Set<string>();
  let updatedNamesFromRouteCount = 0;

  for (let idx = 0; idx < rowsToProcess.length; idx++) {
    const row = rowsToProcess[idx];
    if (!row || row.every((c) => !String(c || '').trim())) continue;

    // Skip repeated header rows inside dataRows
    const firstNonEmpty = normHeader(row.find((c) => String(c || '').trim()) || '');
    if (
      firstNonEmpty === 'spx tn' ||
      firstNonEmpty === 'sequence' ||
      firstNonEmpty === 'pedido' ||
      firstNonEmpty === 'numero do pedido' ||
      firstNonEmpty === 'codigo do cliente' ||
      firstNonEmpty === 'cod cliente' ||
      firstNonEmpty === 'codigo'
    ) {
      continue;
    }

    // 1. Extract Phone
    const rawPhoneCell = mapping.phone >= 0 ? String(row[mapping.phone] || '') : '';
    const phone =
      extractBrazilianPhoneFromText(rawPhoneCell) ||
      (rawPhoneCell.replace(/\D/g, '').length >= 10 ? cleanPhone(rawPhoneCell) : '') ||
      scanRowForPhone(row, [mapping.orderNumber, mapping.cep, mapping.lat, mapping.lng]) ||
      '';

    // 2. Extract Sequence (if any)
    const rawSeqCell = mapping.sequence >= 0 ? String(row[mapping.sequence] || '').trim() : '';
    const rowSequence = /^\d{1,3}$/.test(rawSeqCell) ? Number(rawSeqCell) : -1;

    // 3. Extract Customer Code / Order Number(s)
    let rawOrderCell = mapping.orderNumber >= 0 ? String(row[mapping.orderNumber] || '').trim() : '';
    if (!rawOrderCell) {
      const foundOrderCell = row.find((cell) =>
        /\b(BR[A-Z0-9]{5,20}|SPX[A-Z0-9]{4,20}|MLB\d{6,20}|LP\d{6,20})\b/i.test(String(cell || ''))
      );
      if (foundOrderCell) rawOrderCell = String(foundOrderCell).trim();
    }

    // Also check if any cell contains a partial order suffix or customer code matching an existing package in route
    if (!rawOrderCell && existingPackages.length > 0) {
      for (let cIdx = 0; cIdx < row.length; cIdx++) {
        if (cIdx === mapping.phone || cIdx === mapping.address || cIdx === mapping.buyerName) continue;
        const cellVal = String(row[cIdx] || '').trim();
        const normCell = normAlnumOrder(cellVal);
        if (normCell.length >= 3 && normCell.length <= 20 && /\d/.test(normCell)) {
          const hit = existingPackages.find((p) => {
            const pOrd = normAlnumOrder(p.orderNumber);
            return pOrd === normCell || pOrd.endsWith(normCell);
          });
          if (hit) {
            rawOrderCell = hit.orderNumber;
            break;
          }
        }
      }
    }

    // Split if the user put multiple order numbers in a single cell (e.g. "BR12345 / BR67890" or "BR12345, BR67890")
    const orderTokens = rawOrderCell
      ? rawOrderCell
          .split(/[,;/|]+|\s+e\s+/i)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    // 4. Extract Buyer Name from mapped column or strict person-name heuristic
    const explicitMappedName =
      mapping.buyerName >= 0 ? String(row[mapping.buyerName] || '').trim() : '';
    let sheetBuyerName = isValidCustomerName(explicitMappedName) ? explicitMappedName : '';

    if (!sheetBuyerName && mapping.buyerName < 0) {
      const excludedCols = new Set([
        mapping.address,
        mapping.orderNumber,
        mapping.phone,
        mapping.neighborhood,
        mapping.city,
        mapping.state,
        mapping.cep,
        mapping.complement,
        mapping.number,
        mapping.sequence,
        mapping.platform,
        mapping.notes,
        mapping.lat,
        mapping.lng,
        mapping.coordinates,
      ]);
      const candidateName = row.find((cell, cIdx) => {
        if (excludedCols.has(cIdx)) return false;
        const val = String(cell || '').trim();
        if (!isValidCustomerName(val)) return false;
        if (/\b(rua|av|avenida|alameda|estrada|travessa|rodovia|bloco|apto|cep|bairro|centro)\b/i.test(val)) {
          return false;
        }
        return true;
      });
      if (candidateName) sheetBuyerName = String(candidateName).trim();
    }

    // 5. Extract Address (Street + Number) from the sheet if present
    const stdPkg = standardBuilt[idx];
    const stdHasRealStreet =
      Boolean(stdPkg?.street) &&
      stdPkg?.street !== 'Endereço da Planilha' &&
      stdPkg?.street !== 'Endereço capturado via APK';

    let sheetStreet = stdHasRealStreet ? stdPkg?.street || '' : '';
    let sheetNumber = stdHasRealStreet ? stdPkg?.number || '' : '';
    let sheetComplement = stdHasRealStreet ? stdPkg?.complement || '' : '';
    let sheetNeighborhood = stdHasRealStreet ? stdPkg?.neighborhood || '' : '';
    let sheetCity = stdHasRealStreet ? stdPkg?.city || '' : '';
    let sheetCep = stdHasRealStreet ? stdPkg?.cep || '' : '';

    if (!sheetStreet) {
      const rawAddr =
        mapping.address >= 0
          ? String(row[mapping.address] || '').trim()
          : String(
              row.find((cell) =>
                /\b(rua|av\.?|avenida|alameda|travessa|estrada|praca|praça|rodovia)\b/i.test(
                  String(cell || '')
                )
              ) || ''
            ).trim();

      if (rawAddr) {
        const parsedAddr = parseBrazilianAddressString(rawAddr);
        sheetStreet = parsedAddr.street;
        sheetNumber =
          (mapping.number >= 0 ? String(row[mapping.number] || '').trim() : '') ||
          parsedAddr.number ||
          'S/N';
        sheetComplement =
          (mapping.complement >= 0 ? String(row[mapping.complement] || '').trim() : '') ||
          parsedAddr.complement;
        sheetNeighborhood =
          (mapping.neighborhood >= 0 ? String(row[mapping.neighborhood] || '').trim() : '') ||
          parsedAddr.neighborhood;
        sheetCity =
          (mapping.city >= 0 ? String(row[mapping.city] || '').trim() : '') ||
          parsedAddr.city;
        sheetCep =
          (mapping.cep >= 0 ? String(row[mapping.cep] || '').trim() : '') ||
          parsedAddr.cep;
      }
    }

    if (!sheetBuyerName && !phone && orderTokens.length === 0 && !sheetStreet) continue;

    // 6. Match each order/customer code token (or the row itself) against the active route (`existingPackages`)
    const tokensToBuild = orderTokens.length > 0 ? orderTokens : [''];
    const hasRealSheetStreet =
      Boolean(sheetStreet) &&
      sheetStreet !== 'Endereço da Planilha' &&
      sheetStreet !== 'Endereço capturado via APK';

    for (let oIdx = 0; oIdx < tokensToBuild.length; oIdx++) {
      const rawOrdToken = tokensToBuild[oIdx];
      // Allow positional fallback if no real address or if code/address didn't match yet
      const allowPositional = !hasRealSheetStreet || Boolean(phone || rawOrdToken);

      const matchedPkg = findMatchingRoutePackage(
        existingPackages,
        {
          orderNumber: rawOrdToken,
          buyerName: sheetBuyerName,
          street: hasRealSheetStreet ? sheetStreet : undefined,
          number: sheetNumber,
          sequence: rowSequence > 0 ? rowSequence : undefined,
          fallbackIndex: idx,
        },
        allowPositional,
        alreadyMatchedRouteIds
      );

      if (matchedPkg) {
        alreadyMatchedRouteIds.add(matchedPkg.id);
      }

      // Associate Customer Code / Order Number with Customer & update Customer Name according to the order in route:
      // - Whenever a row matches an order in the active route and the route order has a valid customer name,
      //   ALWAYS update the customer name according to the order in route!
      const routeHasValidName =
        matchedPkg && isValidCustomerName(matchedPkg.buyerName);

      let resolvedBuyerName = '';
      if (routeHasValidName && matchedPkg) {
        resolvedBuyerName = matchedPkg.buyerName;
        if (!sheetBuyerName || normHeader(sheetBuyerName) !== normHeader(matchedPkg.buyerName)) {
          updatedNamesFromRouteCount++;
        }
      } else if (sheetBuyerName) {
        resolvedBuyerName = sheetBuyerName;
      } else if (matchedPkg?.buyerName) {
        resolvedBuyerName = matchedPkg.buyerName;
      } else {
        resolvedBuyerName = `Cliente #${idx + 1}`;
      }

      // Keep the route's real order number (or preserve the customer code alongside if route had a placeholder)
      const resolvedOrderNumber =
        matchedPkg?.orderNumber ||
        (rawOrdToken && !/^\d{1,3}$/.test(rawOrdToken) ? rawOrdToken : '') ||
        rawOrdToken ||
        `PED-${idx + 1}`;

      const resolvedPhone =
        phone ||
        (resolvedOrderNumber && crossContacts?.byOrder[resolvedOrderNumber.toLowerCase().trim()]) ||
        (resolvedBuyerName && crossContacts?.byName[resolvedBuyerName.toLowerCase().trim()]) ||
        matchedPkg?.phone ||
        '';

      extractedPackages.push({
        id: matchedPkg?.id || `pkg-wa-${Date.now()}-${idx}-${oIdx}`,
        orderNumber: resolvedOrderNumber,
        buyerName: resolvedBuyerName,
        phone: resolvedPhone,
        street: sheetStreet || matchedPkg?.street || 'Endereço da Planilha',
        number:
          (sheetNumber && sheetNumber !== 'S/N' ? sheetNumber : '') ||
          matchedPkg?.number ||
          'S/N',
        complement: sheetComplement || matchedPkg?.complement || '',
        neighborhood: sheetNeighborhood || matchedPkg?.neighborhood || '',
        city: sheetCity || matchedPkg?.city || '',
        cep: sheetCep || matchedPkg?.cep || '',
        lat: matchedPkg?.lat ?? stdPkg?.lat ?? baseLat + ((idx % 10) - 5) * 0.0018,
        lng: matchedPkg?.lng ?? stdPkg?.lng ?? baseLng + ((idx % 8) - 4) * 0.0018,
        platform: matchedPkg?.platform || stdPkg?.platform || 'Shopee',
        status: matchedPkg?.status || 'pending',
        vehicleZone: matchedPkg?.vehicleZone || 'unassigned',
        notes:
          rawOrdToken && matchedPkg && normAlnumOrder(rawOrdToken) !== normAlnumOrder(matchedPkg.orderNumber)
            ? `Cód. Cliente: ${rawOrdToken}${matchedPkg.notes ? ` · ${matchedPkg.notes}` : ''}`
            : matchedPkg?.notes,
        importedSequence:
          rowSequence > 0 ? rowSequence : matchedPkg?.importedSequence ?? idx + 1,
      });
    }
  }

  const sourceList = extractedPackages.length > 0 ? extractedPackages : standardBuilt;
  if (sourceList.length === 0) {
    throw new Error('Não foi possível identificar contatos, códigos de clientes ou telefones nesta planilha.');
  }

  const merged = mergeAndUpdatePackagesWithContacts(
    existingPackages,
    sourceList,
    replaceExisting
  );
  const finalPackages = merged.packages;
  const matchedExistingCount = Math.max(alreadyMatchedRouteIds.size, merged.matchedExistingCount);

  // Count unique buyers and how many buyers have 2+ orders
  const ordersPerBuyer: Record<string, Set<string>> = {};
  for (const pkg of finalPackages) {
    const key = isValidCustomerName(pkg.buyerName)
      ? `name:${normHeader(pkg.buyerName)}`
      : pkg.phone && pkg.phone.length >= 10
      ? `phone:${pkg.phone}`
      : `ord:${pkg.orderNumber.toLowerCase().trim()}`;
    if (!ordersPerBuyer[key]) ordersPerBuyer[key] = new Set();
    ordersPerBuyer[key].add(pkg.orderNumber);
  }
  const uniqueBuyersCount = Object.keys(ordersPerBuyer).length;
  const multiOrderBuyersCount = Object.values(ordersPerBuyer).filter((s) => s.size > 1).length;

  return {
    packages: finalPackages,
    extractedItems: sourceList,
    inspectedSheet: sheet,
    usedMapping: mapping,
    importedOrdersCount: sourceList.length,
    uniqueBuyersCount,
    multiOrderBuyersCount,
    matchedExistingCount,
    updatedNamesFromRouteCount,
  };
}

/**
 * Parses a contacts spreadsheet (.xlsx/.xls/.csv/.txt) attached inside the WhatsApp panel
 * and automatically builds or merges contacts with Buyer Name, Address, Order Number(s), and Phone.
 * Associates each Order Number / Customer Code with its Customer, and when extracting phone numbers,
 * automatically updates the Customer Name according to the matching order in the active route.
 */
export async function parseContactsSpreadsheetForWhatsApp(
  file: File,
  existingPackages: DeliveryPackage[],
  replaceExisting = false,
  columnOverrides?: Partial<Pick<RouteColumnMapping, 'orderNumber' | 'phone' | 'buyerName' | 'address' | 'sequence'>>
): Promise<WhatsAppContactsSpreadsheetResult> {
  const inspected = await inspectRouteSpreadsheet(file);
  const sheet = inspected.sheets[inspected.selectedSheetIndex];
  if (!sheet || sheet.dataRows.length === 0) {
    throw new Error('A planilha selecionada está vazia ou não possui linhas de contatos.');
  }

  const crossContacts =
    inspected.sheets.length > 1 ? extractContactsAcrossSheets(inspected.sheets) : undefined;

  return buildWhatsAppContactsFromInspectedSheet(
    sheet,
    existingPackages,
    replaceExisting,
    file.name,
    columnOverrides,
    crossContacts
  );
}

export function mergeAndUpdatePackagesWithContacts(
  existingPackages: DeliveryPackage[],
  sourceList: DeliveryPackage[],
  replaceExisting = false
): { packages: DeliveryPackage[]; matchedExistingCount: number } {
  if (replaceExisting || existingPackages.length === 0) {
    return { packages: sourceList, matchedExistingCount: 0 };
  }

  let matchedExistingCount = 0;
  const updatedExisting = existingPackages.map((pkg) => ({ ...pkg }));
  const consumedNewIndices = new Set<number>();
  const alreadyMatchedIds = new Set<string>();

  const applyIncomingFieldsToTarget = (
    target: DeliveryPackage,
    incoming: DeliveryPackage
  ): DeliveryPackage => {
    const targetHasValidName = isValidCustomerName(target.buyerName);
    const incomingHasValidName = isValidCustomerName(incoming.buyerName);

    const hasValidIncomingStreet =
      Boolean(incoming.street) &&
      incoming.street !== 'Endereço da Planilha' &&
      incoming.street !== 'Endereço capturado via APK';

    // When associating a phone list/spreadsheet with an order in the active route:
    // If the order in route already has a valid customer name, keep/update with the route order's customer name!
    // Only overwrite the route's customer name if the route had a placeholder ("Cliente #1") and incoming has a valid name.
    const resolvedBuyerName = targetHasValidName
      ? target.buyerName
      : incomingHasValidName
      ? incoming.buyerName
      : target.buyerName || incoming.buyerName;

    const incomingOrderClean = normAlnumOrder(incoming.orderNumber);
    const targetOrderClean = normAlnumOrder(target.orderNumber);
    const hasRealIncomingOrder =
      Boolean(incomingOrderClean) && !/^ped\d+$/i.test(incomingOrderClean);
    const targetIsPlaceholderOrder =
      !targetOrderClean || /^ped\d+$/i.test(targetOrderClean);

    return {
      ...target,
      orderNumber:
        targetIsPlaceholderOrder && hasRealIncomingOrder
          ? incoming.orderNumber
          : target.orderNumber,
      phone: incoming.phone || target.phone,
      buyerName: resolvedBuyerName,
      street: hasValidIncomingStreet ? incoming.street : target.street,
      number:
        incoming.number && incoming.number !== 'S/N'
          ? incoming.number
          : target.number,
      complement: incoming.complement || target.complement,
      neighborhood: incoming.neighborhood || target.neighborhood,
      city: incoming.city || target.city,
      cep: incoming.cep || target.cep,
      notes: incoming.notes || target.notes,
    };
  };

  sourceList.forEach((incoming, inIdx) => {
    // 0. Direct ID match (when incoming was already matched to a route package ID)
    const directIdIdx = updatedExisting.findIndex((e) => e.id === incoming.id);
    if (directIdIdx >= 0 && !alreadyMatchedIds.has(updatedExisting[directIdIdx].id)) {
      const targetId = updatedExisting[directIdIdx].id;
      updatedExisting[directIdIdx] = applyIncomingFieldsToTarget(
        updatedExisting[directIdIdx],
        incoming
      );
      alreadyMatchedIds.add(targetId);
      matchedExistingCount++;
      consumedNewIndices.add(inIdx);
      return;
    }

    const incOrder = normAlnumOrder(incoming.orderNumber);
    const isPlaceholderOrder = !incOrder || /^ped\d+$/i.test(incOrder);

    // 1. Find matching order in active route (by exact orderNumber, partial suffix, sequence, street+number, or buyerName)
    const matchedTarget = findMatchingRoutePackage(
      updatedExisting,
      {
        orderNumber: !isPlaceholderOrder ? incoming.orderNumber : undefined,
        buyerName: incoming.buyerName,
        street: incoming.street,
        number: incoming.number,
        sequence: incoming.importedSequence,
        fallbackIndex: inIdx,
      },
      false,
      alreadyMatchedIds
    );

    if (matchedTarget) {
      const targetIdx = updatedExisting.findIndex((e) => e.id === matchedTarget.id);
      if (targetIdx >= 0) {
        const prevOrderNorm = normAlnumOrder(updatedExisting[targetIdx].orderNumber);
        updatedExisting[targetIdx] = applyIncomingFieldsToTarget(
          updatedExisting[targetIdx],
          incoming
        );
        alreadyMatchedIds.add(matchedTarget.id);
        matchedExistingCount++;
        consumedNewIndices.add(inIdx);

        // If this matched by same customer name or same address, AND incoming has a DIFFERENT real order number,
        // add the second order associated with this same customer!
        if (
          !isPlaceholderOrder &&
          prevOrderNorm &&
          prevOrderNorm !== incOrder &&
          !prevOrderNorm.endsWith(incOrder) &&
          !incOrder.endsWith(prevOrderNorm)
        ) {
          const alreadyExistsOrder = updatedExisting.some(
            (e) => normAlnumOrder(e.orderNumber) === incOrder
          );
          if (!alreadyExistsOrder) {
            const updatedRef = updatedExisting[targetIdx];
            updatedExisting.push({
              ...incoming,
              orderNumber: incoming.orderNumber,
              buyerName: updatedRef.buyerName,
              phone: updatedRef.phone,
              street: updatedRef.street,
              number: updatedRef.number,
              complement: updatedRef.complement,
              neighborhood: updatedRef.neighborhood,
              city: updatedRef.city,
              cep: updatedRef.cep,
              lat: updatedRef.lat,
              lng: updatedRef.lng,
            });
          }
        }
        return;
      }
    }
  });

  sourceList.forEach((incoming, inIdx) => {
    if (!consumedNewIndices.has(inIdx)) {
      updatedExisting.push(incoming);
    }
  });

  return { packages: updatedExisting, matchedExistingCount };
}

/**
 * Download an Excel spreadsheet containing every Buyer Name paired with their full Address,
 * Order Number, Phone, and Updated WhatsApp Message.
 */
export function downloadBuyersAndAddressesXlsx(
  packages: DeliveryPackage[],
  messagesByPkgId?: Record<string, string>
) {
  const rows = packages.map((pkg, idx) => ({
    Sequence: idx + 1,
    'SPX TN': pkg.orderNumber,
    'Buyer Name': pkg.buyerName,
    'Buyer Phone': formatPhoneDisplay(pkg.phone),
    'Destination Address': `${pkg.street}, ${pkg.number}${pkg.complement ? ` - ${pkg.complement}` : ''}`,
    Rua: pkg.street,
    Numero: pkg.number,
    Complemento: pkg.complement || '',
    Bairro: pkg.neighborhood || '',
    Cidade: pkg.city || '',
    CEP: pkg.cep || '',
    'Status WhatsApp':
      pkg.whatsappStatus === 'no_whatsapp'
        ? `Não Enviada (${pkg.whatsappErrorReason || 'WhatsApp Inexistente'})`
        : pkg.whatsappSentAt
        ? `Enviada às ${pkg.whatsappSentAt}`
        : 'Pendente',
    'Mensagem WhatsApp (Nome, Endereço e Telefone)':
      messagesByPkgId?.[pkg.id] ||
      `Olá ${pkg.buyerName}! Seu pedido nº ${pkg.orderNumber} já saiu para entrega na ${pkg.street}, nº ${pkg.number} (Contato: ${formatPhoneDisplay(pkg.phone)}).`,
  }));

  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Rota Shopee SPX');
  XLSX.writeFile(workbook, 'planilha_contatos_atualizada_apoio_entregador.xlsx');
}

export function downloadShopeeTemplateXlsx() {
  const sampleRows = [
    {
      Sequence: 1,
      'SPX TN': 'BR268940120384A',
      'Buyer Name': 'Mariana Costa',
      'Buyer Phone': '11987654321',
      'Destination Address': 'Rua dos Pinheiros, 498',
      Complemento: 'Apto 72 Bloco A',
      Bairro: 'Pinheiros',
      Cidade: 'São Paulo - SP',
      CEP: '05422-000',
      Latitude: -23.56654,
      Longitude: -46.68215,
      Observacao: 'Portaria 24h',
    },
    {
      Sequence: 2,
      'SPX TN': 'BR268940120385B',
      'Buyer Name': 'Rafael Oliveira',
      'Buyer Phone': '11991234567',
      'Destination Address': 'Rua dos Pinheiros, 498',
      Complemento: 'Apto 114 Bloco B',
      Bairro: 'Pinheiros',
      Cidade: 'São Paulo - SP',
      CEP: '05422-000',
      Latitude: -23.56654,
      Longitude: -46.68215,
      Observacao: 'Mesmo condomínio - comprador diferente',
    },
    {
      Sequence: 3,
      'SPX TN': 'BR268940120386C',
      'Buyer Name': 'Camila Ferreira',
      'Buyer Phone': '11976543210',
      'Destination Address': 'Rua dos Pinheiros, 520',
      Complemento: 'Loja Térreo',
      Bairro: 'Pinheiros',
      Cidade: 'São Paulo - SP',
      CEP: '05422-000',
      Latitude: -23.56668,
      Longitude: -46.68245,
      Observacao: 'Próximo ao 498',
    },
  ];

  const worksheet = XLSX.utils.json_to_sheet(sampleRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Rota Shopee SPX');
  XLSX.writeFile(workbook, 'modelo_rota_shopee_rotavoz.xlsx');
}
