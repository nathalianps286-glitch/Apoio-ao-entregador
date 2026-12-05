export type PackageStatus = 'pending' | 'delivered' | 'absent' | 'problem';

export type DeliveryPlatform = 'Shopee' | 'Mercado Livre' | 'Loggi' | 'Amazon' | 'Outro';

export type VehicleZoneId =
  | 'front_seat'
  | 'back_left'
  | 'back_right'
  | 'trunk_front'
  | 'trunk_back'
  | 'floor'
  | 'unassigned';

export interface VehicleZoneConfig {
  id: VehicleZoneId;
  label: string;
  shortLabel: string;
  colorHex: string;
  textOnColor: string;
  voiceKeywords: string[];
  description: string;
}

export interface DeliveryPackage {
  id: string;
  orderNumber: string; // e.g. BR248910384920X (Shopee SPX)
  buyerName: string;
  phone: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  cep: string;
  lat: number;
  lng: number;
  platform: DeliveryPlatform;
  status: PackageStatus;
  vehicleZone: VehicleZoneId;
  notes?: string;
  whatsappSentAt?: string;
  whatsappStatus?: 'pending' | 'sent' | 'no_whatsapp';
  whatsappErrorReason?: string;
  whatsappFailedAt?: string;
  deliveredAt?: string;
  failureReason?: string;
  importedSequence?: number;
}

export interface GroupedStop {
  id: string;
  stopNumber: number;
  primaryAddress: string;
  street: string;
  normalizedStreet: string;
  numberRange: string;
  neighborhood: string;
  city: string;
  lat: number;
  lng: number;
  packages: DeliveryPackage[];
  isMultiBuyer: boolean;
  isProximityGrouped: boolean;
  proximityMeters: number;
  status: 'pending' | 'partial' | 'completed' | 'issue';
  etaTime: string;
  legDistanceMeters: number;
  legDurationSeconds: number;
  primaryZone: VehicleZoneId;
}

export interface RouteOptimizationSummary {
  totalPackages: number;
  totalStops: number;
  stopsSavedByGrouping: number;
  totalDistanceMeters: number;
  totalDurationSeconds: number;
  timeSavedMinutes: number;
  distanceSavedKm: number;
  encodedPolyline?: string;
  usedGoogleTraffic: boolean;
}

export interface CompletedRouteHistoryEntry {
  id: string;
  finishedAtIso: string;
  finishedAtLabel: string;
  driverName: string;
  vehicleModel: string;
  cityLabel: string;
  totalPackages: number;
  deliveredPackages: number;
  absentPackages: number;
  totalStops: number;
  completedStops: number;
  stopsSavedByGrouping: number;
  totalDistanceKm: number;
  journeySeconds: number;
  fuelLitersUsed: number;
  fuelUnitLabel: string;
  fuelCostBrl: number;
  savedFuelCostBrl: number;
  packagesSnapshot: DeliveryPackage[];
}

export const DEFAULT_VEHICLE_ZONES: VehicleZoneConfig[] = [
  {
    id: 'front_seat',
    label: 'Banco Passageiro',
    shortLabel: 'Frente',
    colorHex: '#EAB308',
    textOnColor: '#1E293B',
    voiceKeywords: ['frente', 'passageiro', 'carona', 'banco da frente', 'dianteiro'],
    description: 'Primeiras paradas / acesso imediato',
  },
  {
    id: 'back_left',
    label: 'Banco Traseiro Esq.',
    shortLabel: 'Tras. Esq',
    colorHex: '#0284C7',
    textOnColor: '#FFFFFF',
    voiceKeywords: ['traseiro esquerdo', 'tras esquerdo', 'esquerda', 'banco esquerdo', 'atras motorista'],
    description: 'Pacotes pequenos e médios (lote 2)',
  },
  {
    id: 'back_right',
    label: 'Banco Traseiro Dir.',
    shortLabel: 'Tras. Dir',
    colorHex: '#059669',
    textOnColor: '#FFFFFF',
    voiceKeywords: ['traseiro direito', 'tras direito', 'direita', 'banco direito', 'banco traseiro'],
    description: 'Pacotes pequenos e médios (lote 3)',
  },
  {
    id: 'trunk_front',
    label: 'Porta-Malas Frente',
    shortLabel: 'Mala Frente',
    colorHex: '#EA580C',
    textOnColor: '#FFFFFF',
    voiceKeywords: ['porta mala', 'porta-mala', 'porta malas', 'mala frente', 'boca da mala', 'mala'],
    description: 'Caixas médias próximas à tampa',
  },
  {
    id: 'trunk_back',
    label: 'Porta-Malas Fundo',
    shortLabel: 'Mala Fundo',
    colorHex: '#7C3AED',
    textOnColor: '#FFFFFF',
    voiceKeywords: ['fundo', 'mala fundo', 'porta malas fundo', 'porta-malas fundo', 'fundo da mala'],
    description: 'Últimas entregas da rota / caixas grandes',
  },
  {
    id: 'floor',
    label: 'Assoalho / Chão',
    shortLabel: 'Assoalho',
    colorHex: '#E11D48',
    textOnColor: '#FFFFFF',
    voiceKeywords: ['assoalho', 'chao', 'piso', 'pe', 'embaixo'],
    description: 'Itens pesados ou frágeis apoiados',
  },
  {
    id: 'unassigned',
    label: 'Sem Local Definido',
    shortLabel: 'A Organizar',
    colorHex: '#64748B',
    textOnColor: '#FFFFFF',
    voiceKeywords: ['sem local', 'limpar', 'remover zona'],
    description: 'Ainda não alocado no veículo',
  },
];

export const DEFAULT_WHATSAPP_TEMPLATE =
  'Olá {comprador}! Sou {motorista}, entregador da {plataforma}. Seu pedido nº {pedido} ({pacotes}) já saiu para entrega na {rua}, nº {numero} (Contato: {telefone}), com previsão de chegada às {previsao}. Por favor, deixe alguém disponível para receber!';

