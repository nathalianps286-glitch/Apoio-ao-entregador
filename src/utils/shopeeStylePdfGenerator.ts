import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import {
  DEFAULT_VEHICLE_ZONES,
  DeliveryPackage,
  GroupedStop,
} from '../types/logistics';
import { cleanPhone, formatPhoneDisplay } from './spreadsheetParser';
import { SpxExtractedOrder } from './spxPartnerBridge';
import { downloadTextFile } from './spxContactListAndScripts';

export type RouteManifestFieldKey =
  | 'stopNumber'
  | 'orderNumber'
  | 'buyerName'
  | 'phone'
  | 'address'
  | 'complement'
  | 'neighborhoodCity'
  | 'cep'
  | 'vehicleZone'
  | 'notes'
  | 'checkBox';

export interface ManifestFieldOption {
  key: RouteManifestFieldKey;
  label: string;
  pdfHeader: string;
  defaultSelected: boolean;
}

export const MANIFEST_FIELD_OPTIONS: ManifestFieldOption[] = [
  { key: 'stopNumber', label: 'Nº Parada', pdfHeader: 'Parada', defaultSelected: true },
  { key: 'orderNumber', label: 'Código SPX / Pedido', pdfHeader: 'Código SPX', defaultSelected: true },
  { key: 'buyerName', label: 'Nome do Cliente', pdfHeader: 'Cliente', defaultSelected: true },
  { key: 'phone', label: 'Telefone / WhatsApp', pdfHeader: 'Telefone', defaultSelected: true },
  { key: 'address', label: 'Endereço (Rua + Nº)', pdfHeader: 'Endereço', defaultSelected: true },
  { key: 'complement', label: 'Complemento', pdfHeader: 'Compl.', defaultSelected: true },
  { key: 'neighborhoodCity', label: 'Bairro / Cidade', pdfHeader: 'Bairro / Cidade', defaultSelected: true },
  { key: 'cep', label: 'CEP', pdfHeader: 'CEP', defaultSelected: false },
  { key: 'vehicleZone', label: 'Local no Carro', pdfHeader: 'No Carro', defaultSelected: true },
  { key: 'notes', label: 'Observações', pdfHeader: 'Obs.', defaultSelected: false },
  { key: 'checkBox', label: 'Check Entregue [ ]', pdfHeader: 'OK', defaultSelected: true },
];

export const DEFAULT_MANIFEST_FIELDS: RouteManifestFieldKey[] = MANIFEST_FIELD_OPTIONS.filter(
  (f) => f.defaultSelected
).map((f) => f.key);

export interface ManifestRowData {
  id: string;
  stopNumberLabel: string;
  sequenceNumber: number;
  orderNumber: string;
  buyerName: string;
  phone: string;
  formattedPhone: string;
  address: string;
  complement: string;
  neighborhood: string;
  city: string;
  neighborhoodCity: string;
  cep: string;
  lat: number | null;
  lng: number | null;
  vehicleZone: string;
  notes: string;
  status: string;
}

const ZONE_MAP: Record<string, string> = Object.fromEntries(
  DEFAULT_VEHICLE_ZONES.map((z) => [z.id, z.shortLabel])
);

function normKey(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Builds ordered manifest rows using optimized route stops (if available) + any freshly
 * extracted SPX orders (merging updated buyer names/phones cleanly).
 */
export function buildManifestRows(
  routePackages: DeliveryPackage[],
  stops: GroupedStop[] | undefined,
  extractedOrders: SpxExtractedOrder[]
): ManifestRowData[] {
  const rows: ManifestRowData[] = [];
  const byOrderKey = new Map<string, number>();

  const pushPkg = (pkg: DeliveryPackage, stopLabel: string) => {
    const digits = cleanPhone(pkg.phone);
    const addr =
      pkg.street && pkg.number && pkg.number !== 'S/N'
        ? `${pkg.street}, ${pkg.number}`
        : pkg.street || '';
    const neighCity = [pkg.neighborhood, pkg.city].filter(Boolean).join(' - ');

    const row: ManifestRowData = {
      id: pkg.id,
      stopNumberLabel: stopLabel,
      sequenceNumber: rows.length + 1,
      orderNumber: pkg.orderNumber || '',
      buyerName: pkg.buyerName || 'Cliente',
      phone: digits,
      formattedPhone: digits ? formatPhoneDisplay(digits) : '',
      address: addr,
      complement: pkg.complement || '',
      neighborhood: pkg.neighborhood || '',
      city: pkg.city || '',
      neighborhoodCity: neighCity,
      cep: pkg.cep || '',
      lat: typeof pkg.lat === 'number' && Number.isFinite(pkg.lat) ? pkg.lat : null,
      lng: typeof pkg.lng === 'number' && Number.isFinite(pkg.lng) ? pkg.lng : null,
      vehicleZone: ZONE_MAP[pkg.vehicleZone] || 'A Organizar',
      notes: pkg.notes || '',
      status: pkg.status,
    };

    const ok = normKey(pkg.orderNumber);
    if (ok.length >= 6) byOrderKey.set(ok, rows.length);
    rows.push(row);
  };

  if (stops && stops.length > 0) {
    for (const stop of stops) {
      for (const pkg of stop.packages) {
        pushPkg(pkg, `#${stop.stopNumber}`);
      }
    }
  } else {
    routePackages.forEach((pkg, idx) => pushPkg(pkg, `#${idx + 1}`));
  }

  // Merge or append newly extracted SPX orders
  let extraIdx = rows.length + 1;
  for (let i = 0; i < extractedOrders.length; i++) {
    const o = extractedOrders[i];
    const digits = cleanPhone(o.phone);
    const addr =
      o.street && o.number && o.number !== 'S/N'
        ? `${o.street}, ${o.number}`
        : o.street || '';
    const neighCity = [o.neighborhood, o.city].filter(Boolean).join(' - ');

    const ok = normKey(o.orderNumber);
    const existingIdx = ok.length >= 6 ? byOrderKey.get(ok) : undefined;
    if (existingIdx !== undefined) {
      const target = rows[existingIdx];
      if (digits && !target.phone) {
        target.phone = digits;
        target.formattedPhone = formatPhoneDisplay(digits);
      }
      if (o.buyerName.trim() && o.buyerName.trim().length > target.buyerName.length) {
        target.buyerName = o.buyerName.trim();
      }
      if (addr && !target.address) target.address = addr;
      if (o.complement && !target.complement) target.complement = o.complement;
      if (o.neighborhood && !target.neighborhood) target.neighborhood = o.neighborhood;
      if (o.city && !target.city) target.city = o.city;
      if (neighCity && !target.neighborhoodCity) target.neighborhoodCity = neighCity;
      if (o.cep && !target.cep) target.cep = o.cep;
    } else {
      rows.push({
        id: `spx-extra-${i}`,
        stopNumberLabel: `#${extraIdx++}`,
        sequenceNumber: rows.length + 1,
        orderNumber: o.orderNumber || '',
        buyerName: o.buyerName.trim() || 'Cliente SPX',
        phone: digits,
        formattedPhone: digits ? formatPhoneDisplay(digits) : '',
        address: addr,
        complement: o.complement || '',
        neighborhood: o.neighborhood || '',
        city: o.city || '',
        neighborhoodCity: neighCity,
        cep: o.cep || '',
        lat: null,
        lng: null,
        vehicleZone: 'SPX',
        notes: o.notes || '',
        status: 'pending',
      });
    }
  }

  return rows;
}

function getFieldValue(row: ManifestRowData, key: RouteManifestFieldKey): string {
  switch (key) {
    case 'stopNumber':
      return row.stopNumberLabel;
    case 'orderNumber':
      return row.orderNumber || '-';
    case 'buyerName':
      return row.buyerName || '-';
    case 'phone':
      return row.formattedPhone || 'Sem tel.';
    case 'address':
      return row.address || '-';
    case 'complement':
      return row.complement || '-';
    case 'neighborhoodCity':
      return row.neighborhoodCity || '-';
    case 'cep':
      return row.cep || '-';
    case 'vehicleZone':
      return row.vehicleZone || '-';
    case 'notes':
      return row.notes || '-';
    case 'checkBox':
      return row.status === 'delivered' ? '[X]' : '[  ]';
  }
}

export interface GenerateRoutePdfOptions {
  rows: ManifestRowData[];
  selectedFields: RouteManifestFieldKey[];
  orientation?: 'landscape' | 'portrait';
  title?: string;
  driverName?: string;
  totalStops?: number;
}

/**
 * Generates and downloads a crisp Shopee-SPX-style Route Manifest PDF
 * including buyer name, phone number, and any custom fields selected by the driver.
 */
export function downloadShopeeStyleRoutePdf(options: GenerateRoutePdfOptions): void {
  const {
    rows,
    selectedFields,
    orientation = 'landscape',
    title = 'ROMANEIO DE ROTA SPX — ENTREGAS E CONTATOS',
    driverName = '',
    totalStops,
  } = options;

  const activeFields =
    selectedFields.length > 0 ? selectedFields : DEFAULT_MANIFEST_FIELDS;
  const fieldMeta = activeFields.map(
    (k) => MANIFEST_FIELD_OPTIONS.find((f) => f.key === k)!
  );

  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const now = new Date();
  const dateStr = now.toLocaleDateString('pt-BR');
  const timeStr = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const withPhoneCount = rows.filter((r) => Boolean(r.phone)).length;
  const stopsCount = totalStops ?? new Set(rows.map((r) => r.stopNumberLabel)).size;

  // Shopee-style orange top header banner
  doc.setFillColor(238, 77, 45); // #EE4D2D
  doc.rect(0, 0, pageWidth, 22, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(title, 12, 10);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const subtitleParts = [
    `Gerado em ${dateStr} às ${timeStr}`,
    driverName ? `Motorista: ${driverName}` : '',
    `Paradas: ${stopsCount}`,
    `Pacotes: ${rows.length}`,
    `Com telefone: ${withPhoneCount}/${rows.length}`,
  ].filter(Boolean);
  doc.text(subtitleParts.join('   |   '), 12, 17);

  const head = [fieldMeta.map((f) => f.pdfHeader)];
  const body = rows.map((row) => activeFields.map((key) => getFieldValue(row, key)));

  const columnStyles: Record<number, { cellWidth?: number; halign?: 'left' | 'center' | 'right'; fontStyle?: 'bold' | 'normal' }> = {};
  activeFields.forEach((key, idx) => {
    if (key === 'stopNumber') {
      columnStyles[idx] = { cellWidth: 14, halign: 'center', fontStyle: 'bold' };
    } else if (key === 'checkBox') {
      columnStyles[idx] = { cellWidth: 12, halign: 'center', fontStyle: 'bold' };
    } else if (key === 'phone') {
      columnStyles[idx] = { cellWidth: 28, fontStyle: 'bold' };
    } else if (key === 'cep') {
      columnStyles[idx] = { cellWidth: 20 };
    } else if (key === 'vehicleZone') {
      columnStyles[idx] = { cellWidth: 20 };
    }
  });

  autoTable(doc, {
    startY: 26,
    head,
    body,
    theme: 'grid',
    margin: { left: 10, right: 10, bottom: 14 },
    styles: {
      font: 'helvetica',
      fontSize: activeFields.length >= 8 ? 7.5 : 8.5,
      cellPadding: 2.2,
      textColor: [20, 28, 42],
      lineColor: [215, 222, 232],
      lineWidth: 0.2,
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: activeFields.length >= 8 ? 7.5 : 8.5,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles,
    didDrawPage: (data) => {
      const pageCount = doc.getNumberOfPages();
      const pageHeight = doc.internal.pageSize.getHeight();
      doc.setFontSize(7.5);
      doc.setTextColor(120, 130, 145);
      doc.text(
        `Romaneio personalizado com contatos  •  Página ${data.pageNumber} de ${pageCount}`,
        10,
        pageHeight - 6
      );
    },
  });

  const isoDate = now.toISOString().slice(0, 10);
  doc.save(`romaneio-rota-spx-${isoDate}.pdf`);
}

export function downloadCustomManifestXlsx(
  rows: ManifestRowData[],
  selectedFields: RouteManifestFieldKey[]
): void {
  const activeFields =
    selectedFields.length > 0 ? selectedFields : DEFAULT_MANIFEST_FIELDS;
  const fieldMeta = activeFields.map(
    (k) => MANIFEST_FIELD_OPTIONS.find((f) => f.key === k)!
  );

  const sheetRows = rows.map((row) => {
    const obj: Record<string, string> = {};
    fieldMeta.forEach((f) => {
      obj[f.label] = getFieldValue(row, f.key);
    });
    return obj;
  });

  const ws = XLSX.utils.json_to_sheet(sheetRows);
  ws['!cols'] = fieldMeta.map((f) => ({
    wch:
      f.key === 'address' || f.key === 'neighborhoodCity'
        ? 34
        : f.key === 'buyerName'
        ? 24
        : f.key === 'orderNumber' || f.key === 'phone'
        ? 20
        : 14,
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Romaneio SPX');
  const isoDate = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `romaneio-rota-spx-${isoDate}.xlsx`);
}

export function downloadCustomManifestCsv(
  rows: ManifestRowData[],
  selectedFields: RouteManifestFieldKey[]
): void {
  const activeFields =
    selectedFields.length > 0 ? selectedFields : DEFAULT_MANIFEST_FIELDS;
  const fieldMeta = activeFields.map(
    (k) => MANIFEST_FIELD_OPTIONS.find((f) => f.key === k)!
  );

  const esc = (v: string) => `"${String(v || '').replace(/"/g, '""')}"`;
  const header = fieldMeta.map((f) => esc(f.label)).join(';');
  const lines = rows.map((row) =>
    activeFields.map((key) => esc(getFieldValue(row, key))).join(';')
  );
  const isoDate = new Date().toISOString().slice(0, 10);
  downloadTextFile(
    `romaneio-rota-spx-${isoDate}.csv`,
    '\uFEFF' + [header, ...lines].join('\r\n'),
    'text/csv;charset=utf-8'
  );
}

export function formatCustomManifestText(
  rows: ManifestRowData[],
  selectedFields: RouteManifestFieldKey[]
): string {
  const activeFields =
    selectedFields.length > 0 ? selectedFields : DEFAULT_MANIFEST_FIELDS;
  return rows
    .map((row) =>
      activeFields
        .filter((k) => k !== 'checkBox')
        .map((k) => getFieldValue(row, k))
        .filter((v) => v && v !== '-')
        .join(' | ')
    )
    .join('\n');
}

/**
 * Generates an Excel (.xlsx) file following the EXACT official Shopee SPX route spreadsheet
 * standard (`Sequence`, `SPX TN`, `Buyer Name`, `Buyer Phone`, `Destination Address`,
 * `Complemento`, `Bairro`, `Cidade`, `CEP`, `Latitude`, `Longitude`, `Observacao`).
 * When `selectedFields` is provided, only the chosen fields are filled (while keeping
 * the official Shopee structure compatible with SPX/Circuit/RotaVoz).
 */
export function downloadShopeeStandardXlsx(
  rows: ManifestRowData[],
  selectedFields?: RouteManifestFieldKey[]
): void {
  const has = (k: RouteManifestFieldKey) =>
    !selectedFields || selectedFields.length === 0 || selectedFields.includes(k);

  const sheetRows = rows.map((row, idx) => ({
    Sequence: has('stopNumber') ? idx + 1 : '',
    'SPX TN': has('orderNumber') ? row.orderNumber || '' : '',
    'Buyer Name': has('buyerName') ? row.buyerName || '' : '',
    'Buyer Phone': has('phone') ? row.phone || row.formattedPhone || '' : '',
    'Destination Address': has('address') ? row.address || '' : '',
    Complemento: has('complement') ? row.complement || '' : '',
    Bairro: has('neighborhoodCity') ? row.neighborhood || '' : '',
    Cidade: has('neighborhoodCity') ? row.city || '' : '',
    CEP: has('cep') ? row.cep || '' : '',
    Latitude: has('address') ? row.lat ?? '' : '',
    Longitude: has('address') ? row.lng ?? '' : '',
    Observacao: has('notes') ? row.notes || '' : '',
  }));

  const ws = XLSX.utils.json_to_sheet(sheetRows);
  ws['!cols'] = [
    { wch: 10 }, // Sequence
    { wch: 20 }, // SPX TN
    { wch: 24 }, // Buyer Name
    { wch: 18 }, // Buyer Phone
    { wch: 34 }, // Destination Address
    { wch: 20 }, // Complemento
    { wch: 18 }, // Bairro
    { wch: 18 }, // Cidade
    { wch: 12 }, // CEP
    { wch: 12 }, // Latitude
    { wch: 12 }, // Longitude
    { wch: 26 }, // Observacao
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Rota Shopee SPX');
  const isoDate = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `rota-padrao-shopee-${isoDate}.xlsx`);
}

/**
 * Generates a UTF-8 CSV (semicolon-delimited for Brazilian Excel) in the exact Shopee SPX
 * column layout (`Sequence`, `SPX TN`, `Buyer Name`, `Buyer Phone`, `Destination Address`, ...).
 */
export function downloadShopeeStandardCsv(
  rows: ManifestRowData[],
  selectedFields?: RouteManifestFieldKey[]
): void {
  const has = (k: RouteManifestFieldKey) =>
    !selectedFields || selectedFields.length === 0 || selectedFields.includes(k);

  const headers = [
    'Sequence',
    'SPX TN',
    'Buyer Name',
    'Buyer Phone',
    'Destination Address',
    'Complemento',
    'Bairro',
    'Cidade',
    'CEP',
    'Latitude',
    'Longitude',
    'Observacao',
  ];
  const esc = (v: string | number | null) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = rows.map((row, idx) =>
    [
      has('stopNumber') ? idx + 1 : '',
      has('orderNumber') ? row.orderNumber || '' : '',
      has('buyerName') ? row.buyerName || '' : '',
      has('phone') ? row.phone || row.formattedPhone || '' : '',
      has('address') ? row.address || '' : '',
      has('complement') ? row.complement || '' : '',
      has('neighborhoodCity') ? row.neighborhood || '' : '',
      has('neighborhoodCity') ? row.city || '' : '',
      has('cep') ? row.cep || '' : '',
      has('address') ? row.lat ?? '' : '',
      has('address') ? row.lng ?? '' : '',
      has('notes') ? row.notes || '' : '',
    ]
      .map(esc)
      .join(';')
  );
  const isoDate = new Date().toISOString().slice(0, 10);
  downloadTextFile(
    `rota-padrao-shopee-${isoDate}.csv`,
    '\uFEFF' + [headers.map(esc).join(';'), ...lines].join('\r\n'),
    'text/csv;charset=utf-8'
  );
}

