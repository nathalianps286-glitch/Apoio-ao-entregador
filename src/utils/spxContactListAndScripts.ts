import * as XLSX from 'xlsx';
import { DeliveryPackage } from '../types/logistics';
import { cleanPhone, formatPhoneDisplay } from './spreadsheetParser';
import { SPX_ANDROID_PACKAGE, SpxExtractedOrder } from './spxPartnerBridge';

export interface SpxContactEntry {
  id: string;
  orderNumber: string;
  buyerName: string;
  phone: string; // digits only (with DDD)
  formattedPhone: string;
  whatsappUrl: string;
  address: string;
  source: 'rota' | 'spx';
}

function normKey(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function toWhatsappDigits(rawPhone: string): string {
  const digits = cleanPhone(rawPhone);
  if (!digits) return '';
  if (digits.startsWith('55') && digits.length >= 12) return digits;
  if (digits.length === 10 || digits.length === 11) return `55${digits}`;
  return digits;
}

/**
 * Combines route packages and newly extracted SPX orders into a deduplicated contact list
 * ready for viewing, copying, or exporting (XLSX, CSV, vCard .vcf).
 */
export function buildUnifiedContactList(
  routePackages: DeliveryPackage[],
  extractedOrders: SpxExtractedOrder[]
): SpxContactEntry[] {
  const entries: SpxContactEntry[] = [];
  const byOrderKey = new Map<string, number>();

  for (const pkg of routePackages) {
    const digits = cleanPhone(pkg.phone);
    const waDigits = toWhatsappDigits(digits);
    const address = [
      pkg.street && pkg.number ? `${pkg.street}, ${pkg.number}` : pkg.street,
      pkg.complement,
      pkg.neighborhood,
      pkg.city,
    ]
      .filter(Boolean)
      .join(' - ');

    const entry: SpxContactEntry = {
      id: pkg.id,
      orderNumber: pkg.orderNumber || '',
      buyerName: pkg.buyerName || 'Cliente sem nome',
      phone: digits,
      formattedPhone: digits ? formatPhoneDisplay(digits) : '',
      whatsappUrl: waDigits ? `https://wa.me/${waDigits}` : '',
      address,
      source: 'rota',
    };

    const ok = normKey(pkg.orderNumber);
    if (ok.length >= 6) {
      byOrderKey.set(ok, entries.length);
    }
    entries.push(entry);
  }

  for (let i = 0; i < extractedOrders.length; i++) {
    const o = extractedOrders[i];
    const digits = cleanPhone(o.phone);
    const waDigits = toWhatsappDigits(digits);
    const address = [
      o.street && o.number ? `${o.street}, ${o.number}` : o.street,
      o.complement,
      o.neighborhood,
      o.city,
    ]
      .filter(Boolean)
      .join(' - ');

    const ok = normKey(o.orderNumber);
    const existingIdx = ok.length >= 6 ? byOrderKey.get(ok) : undefined;

    if (existingIdx !== undefined) {
      const target = entries[existingIdx];
      if (digits && !target.phone) {
        target.phone = digits;
        target.formattedPhone = formatPhoneDisplay(digits);
        target.whatsappUrl = waDigits ? `https://wa.me/${waDigits}` : '';
      }
      if (
        o.buyerName.trim() &&
        (target.buyerName === 'Cliente sem nome' ||
          o.buyerName.trim().length > target.buyerName.length)
      ) {
        target.buyerName = o.buyerName.trim();
      }
      if (address && !target.address) {
        target.address = address;
      }
      target.source = 'spx';
    } else {
      const entry: SpxContactEntry = {
        id: `spx-contact-${i}-${ok || 'noid'}`,
        orderNumber: o.orderNumber || '',
        buyerName: o.buyerName.trim() || 'Cliente SPX',
        phone: digits,
        formattedPhone: digits ? formatPhoneDisplay(digits) : '',
        whatsappUrl: waDigits ? `https://wa.me/${waDigits}` : '',
        address,
        source: 'spx',
      };
      if (ok.length >= 6) {
        byOrderKey.set(ok, entries.length);
      }
      entries.push(entry);
    }
  }

  return entries;
}

export function formatContactListPlainText(contacts: SpxContactEntry[]): string {
  return contacts
    .map((c, idx) => {
      const num = `${idx + 1}.`;
      const phonePart = c.formattedPhone || 'Sem telefone';
      const codePart = c.orderNumber ? ` [${c.orderNumber}]` : '';
      const addrPart = c.address ? ` — ${c.address}` : '';
      return `${num} ${c.buyerName} — ${phonePart}${codePart}${addrPart}`;
    })
    .join('\n');
}

export function downloadTextFile(filename: string, content: string, mimeType = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadContactListCsv(contacts: SpxContactEntry[], filename = 'lista-contatos-spx.csv'): void {
  const esc = (v: string) => `"${String(v || '').replace(/"/g, '""')}"`;
  const header = ['Nome do Cliente', 'Telefone', 'Link WhatsApp', 'Codigo SPX', 'Endereco'];
  const rows = contacts.map((c) =>
    [c.buyerName, c.formattedPhone || '', c.whatsappUrl || '', c.orderNumber || '', c.address || '']
      .map(esc)
      .join(';')
  );
  // UTF-8 BOM ensures Excel opens Portuguese accents properly
  const csv = '\uFEFF' + [header.map(esc).join(';'), ...rows].join('\r\n');
  downloadTextFile(filename, csv, 'text/csv;charset=utf-8');
}

export function downloadContactListXlsx(contacts: SpxContactEntry[], filename = 'lista-contatos-spx.xlsx'): void {
  const sheetRows = contacts.map((c, idx) => ({
    '#': idx + 1,
    'Nome do Cliente': c.buyerName,
    Telefone: c.formattedPhone || 'Sem telefone',
    WhatsApp: c.whatsappUrl || '',
    'Código SPX': c.orderNumber || '',
    Endereço: c.address || '',
  }));

  const ws = XLSX.utils.json_to_sheet(sheetRows);
  ws['!cols'] = [
    { wch: 5 },
    { wch: 28 },
    { wch: 18 },
    { wch: 30 },
    { wch: 20 },
    { wch: 42 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Contatos SPX');
  XLSX.writeFile(wb, filename);
}

function escapeVCardText(value: string): string {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * Generates a standard vCard 3.0 (.vcf) file that Android/iOS Contacts imports in 1 tap,
 * making every customer immediately appear by name inside WhatsApp.
 */
export function downloadContactListVcf(contacts: SpxContactEntry[], filename = 'contatos-spx-whatsapp.vcf'): void {
  const withPhone = contacts.filter((c) => Boolean(c.phone));
  const list = withPhone.length > 0 ? withPhone : contacts;

  const cards = list.map((c) => {
    const waDigits = toWhatsappDigits(c.phone);
    const intlPhone = waDigits ? `+${waDigits}` : '';
    const displayName = `SPX - ${c.buyerName}`;
    const note = [c.orderNumber ? `Pedido: ${c.orderNumber}` : '', c.address ? `End: ${c.address}` : '']
      .filter(Boolean)
      .join(' | ');

    const lines = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `FN:${escapeVCardText(displayName)}`,
      `N:${escapeVCardText(c.buyerName)};SPX;;;`,
    ];
    if (intlPhone) {
      lines.push(`TEL;TYPE=CELL,VOICE:${intlPhone}`);
    }
    if (note) {
      lines.push(`NOTE:${escapeVCardText(note)}`);
    }
    lines.push('END:VCARD');
    return lines.join('\r\n');
  });

  downloadTextFile(filename, cards.join('\r\n'), 'text/vcard;charset=utf-8');
}

/**
 * Real Python 3 + Android ADB (UI Automator) script to interact directly with
 * SPX Motorista Parceiro (com.shopee.spx.driver.brazil) without root and generate
 * CSV, vCard (.vcf) and RotaVoz-compatible TXT contact lists.
 */
export const SPX_PYTHON_ADB_SCRIPT = `#!/usr/bin/env python3
"""
Extrator de Contatos do App SPX Motorista Parceiro (${SPX_ANDROID_PACKAGE})
Requisitos:
  1. Python 3.8+ no computador (ou Termux com ADB sem fio)
  2. ADB instalado (Android Platform Tools)
  3. Celular Android com "Depuracao USB" ativada

Como usar:
  python spx_extrator_adb.py

O script abre o app SPX Motorista Parceiro, le os textos visiveis na tela via
UI Automator (sem precisar de root), extrai Codigo BR, Nome do Cliente e Telefone,
e gera automaticamente 3 arquivos:
  - lista_contatos_spx.csv       (abrir no Excel / Google Sheets)
  - contatos_spx_whatsapp.vcf    (importar direto na agenda do celular/WhatsApp)
  - colar_no_rotavoz.txt         (colar direto na aba SPX do RotaVoz)
"""

import csv
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

SPX_PACKAGE = "${SPX_ANDROID_PACKAGE}"

TRACKING_RE = re.compile(r"\\b(?:BR|SPX)\\d{6,}[A-Z0-9]*\\b", re.I)
PHONE_RE = re.compile(r"(?:\\+?55\\s*)?\\(?([1-9]{2})\\)?\\s*(9?\\d{4})[-.\\s]?(\\d{4})\\b")
CEP_RE = re.compile(r"\\b\\d{5}-?\\d{3}\\b")
ADDR_RE = re.compile(
    r"\\b(rua|r\\.|av\\.|avenida|alameda|travessa|estrada|rodovia|praca|praça|largo|servidao)\\b",
    re.I,
)

UI_NOISE = {
    "entregar", "ligar", "mensagem", "chat", "mapa", "navegar", "rota", "detalhes",
    "detalhes do pedido", "destinatario", "destinatário", "comprador", "cliente",
    "telefone", "endereco", "endereço", "copiar", "confirmar", "voltar", "pendente",
    "em rota", "em entrega", "concluido", "concluído", "insucesso", "ausente",
    "shopee", "spx", "spx express", "spx motorista", "motorista parceiro",
    "whatsapp", "waze", "google maps", "codigo", "código", "rastreio",
}


def run_adb(*args: str) -> str:
    cmd = ["adb", *args]
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0 and res.stderr.strip():
        raise RuntimeError(res.stderr.strip())
    return res.stdout


def launch_spx_app() -> None:
    print(f"[+] Abrindo app {SPX_PACKAGE} no celular...")
    run_adb("shell", "monkey", "-p", SPX_PACKAGE, "-c", "android.intent.category.LAUNCHER", "1")


def dump_screen_texts() -> list[str]:
    """Captura todos os textos visiveis na tela atual do Android via uiautomator."""
    xml_raw = run_adb("exec-out", "uiautomator", "dump", "/dev/tty")
    start = xml_raw.find("<hierarchy")
    if start < 0:
        return []
    xml_clean = xml_raw[start : xml_raw.rfind("</hierarchy>") + len("</hierarchy>")]
    root = ET.fromstring(xml_clean)
    texts: list[str] = []
    for node in root.iter("node"):
        pkg = (node.attrib.get("package") or "").strip()
        if pkg and pkg != SPX_PACKAGE:
            continue
        for attr in ("text", "content-desc"):
            val = (node.attrib.get(attr) or "").strip()
            if val and val not in texts:
                texts.append(val)
    return texts


def clean_phone(text: str) -> str:
    m = PHONE_RE.search(text)
    if not m:
        return ""
    ddd, p1, p2 = m.groups()
    return f"{ddd}{p1}{p2}"


def format_phone(digits: str) -> str:
    if len(digits) == 11:
        return f"({digits[:2]}) {digits[2:7]}-{digits[7:]}"
    if len(digits) == 10:
        return f"({digits[:2]}) {digits[2:6]}-{digits[6:]}"
    return digits


def looks_like_buyer_name(text: str) -> bool:
    t = text.strip()
    if len(t) < 3 or len(t) > 55:
        return False
    if t.lower() in UI_NOISE:
        return False
    if TRACKING_RE.search(t) or PHONE_RE.search(t) or CEP_RE.search(t) or ADDR_RE.search(t):
        return False
    if any(ch.isdigit() for ch in t):
        return False
    # Pelo menos 2 palavras ou nome alfabetico limpo
    return bool(re.match(r"^[A-Za-zÀ-ÿ\\s.'-]{3,}$", t))


def parse_spx_screen(texts: list[str]) -> list[dict]:
    """Agrupa textos da tela em registros (Codigo BR, Nome, Telefone, Endereco)."""
    orders: list[dict] = []
    current = {"order": "", "name": "", "phone": "", "address": ""}

    def flush():
        if current["order"] or current["phone"] or current["name"]:
            orders.append(current.copy())

    for idx, raw in enumerate(texts):
        line = raw.strip()
        m_track = TRACKING_RE.search(line)
        if m_track:
            code = m_track.group(0).upper()
            if current["order"] and current["order"] != code:
                flush()
                current = {"order": code, "name": "", "phone": "", "address": ""}
            else:
                current["order"] = code
            continue

        stripped = TRACKING_RE.sub(" ", line)
        ph = clean_phone(stripped)
        if ph and not current["phone"]:
            current["phone"] = ph
            continue

        if ADDR_RE.search(line) and not current["address"]:
            current["address"] = line
            continue

        # Se o rotulo anterior for "Destinatario" / "Cliente", o proximo item e o nome
        prev = texts[idx - 1].strip().lower() if idx > 0 else ""
        if prev in ("destinatario", "destinatário", "cliente", "comprador", "recebedor"):
            if looks_like_buyer_name(line):
                current["name"] = line
                continue

        if not current["name"] and looks_like_buyer_name(line):
            current["name"] = line

    flush()
    return orders


def export_lists(collected: dict[str, dict]) -> None:
    items = list(collected.values())
    if not items:
        print("[!] Nenhum contato capturado ainda.")
        return

    # 1. CSV (Excel / Google Sheets)
    csv_path = Path("lista_contatos_spx.csv")
    with csv_path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f, delimiter=";")
        w.writerow(["Nome do Cliente", "Telefone", "WhatsApp", "Codigo SPX", "Endereco"])
        for c in items:
            ph = c["phone"]
            wa = f"https://wa.me/55{ph}" if ph else ""
            w.writerow([c["name"] or "Cliente SPX", format_phone(ph), wa, c["order"], c["address"]])

    # 2. vCard (.vcf para importar direto na agenda do celular e WhatsApp)
    vcf_path = Path("contatos_spx_whatsapp.vcf")
    cards = []
    for c in items:
        if not c["phone"]:
            continue
        nome = c["name"] or f"Cliente {c['order']}"
        cards.append(
            "\\n".join([
                "BEGIN:VCARD",
                "VERSION:3.0",
                f"FN:SPX - {nome}",
                f"N:{nome};SPX;;;",
                f"TEL;TYPE=CELL,VOICE:+55{c['phone']}",
                f"NOTE:Pedido {c['order']} | {c['address']}",
                "END:VCARD",
            ])
        )
    vcf_path.write_text("\\n".join(cards), encoding="utf-8")

    # 3. Texto delimitado pronto para colar no RotaVoz
    txt_path = Path("colar_no_rotavoz.txt")
    lines = [
        f"{c['order']} ; {c['name'] or 'Cliente SPX'} ; {format_phone(c['phone'])} ; {c['address']}"
        for c in items
    ]
    txt_path.write_text("\\n".join(lines), encoding="utf-8")

    print(f"\\n[OK] Lista gerada com {len(items)} contatos:")
    print(f"  -> {csv_path.resolve()}")
    print(f"  -> {vcf_path.resolve()} (importe no celular para aparecer no WhatsApp)")
    print(f"  -> {txt_path.resolve()} (cole na aba SPX do RotaVoz)")


def main() -> None:
    try:
        devices = run_adb("devices")
        if "\\tdevice" not in devices:
            print("[ERRO] Nenhum celular Android conectado via ADB. Ative a Depuracao USB.")
            sys.exit(1)
    except FileNotFoundError:
        print("[ERRO] Comando 'adb' nao encontrado. Instale o Android Platform Tools.")
        sys.exit(1)

    launch_spx_app()
    collected: dict[str, dict] = {}

    print("\\n=== MODO INTERATIVO SPX MOTORISTA PARCEIRO ===")
    print("Abra a tela do pedido ou a lista no app SPX e pressione:")
    print("  [ENTER] -> Capturar nome, telefone e codigo da tela atual")
    print("  [r]     -> Rolar a tela para baixo e capturar automaticamente")
    print("  [g]     -> Gerar lista de contatos (CSV + VCF + TXT) e sair\\n")

    while True:
        cmd = input("Acao [ENTER=capturar | r=rolar+capturar | g=gerar lista]: ").strip().lower()
        if cmd == "g":
            break
        if cmd == "r":
            run_adb("shell", "input", "swipe", "500", "1600", "500", "500", "350")
        texts = dump_screen_texts()
        found = parse_spx_screen(texts)
        added = 0
        for item in found:
            key = item["order"] or item["phone"] or item["name"]
            if not key:
                continue
            prev = collected.get(key)
            if prev:
                prev["name"] = prev["name"] or item["name"]
                prev["phone"] = prev["phone"] or item["phone"]
                prev["address"] = prev["address"] or item["address"]
            else:
                collected[key] = item
                added += 1
        print(f"  -> Encontrados na tela: {len(found)} | Novos: {added} | Total acumulado: {len(collected)}")
        for item in found:
            print(f"     * {item['order'] or '-'} | {item['name'] or '-'} | {format_phone(item['phone']) or 'sem tel'}")

    export_lists(collected)


if __name__ == "__main__":
    main()
`;

/**
 * Real Android Kotlin Floating Bubble Overlay + AccessibilityService targeting ANY open app
 * (SPX Motorista Parceiro, Mercado Livre Flex, Loggi, WhatsApp, etc.) that captures
 * buyer name, phone, tracking code, and address in 1 tap and generates an Excel file directly on the phone.
 */
export const SPX_KOTLIN_ACCESSIBILITY_CODE = `// ============================================================================
// FERRAMENTA FLUTUANTE ANDROID — CAPTURA EM QUALQUER APP E GERA EXCEL (.xls/.csv)
// ============================================================================
// Permissões no AndroidManifest.xml:
//   <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />
//   <service android:name=".UniversalFloatingExcelService"
//       android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE"
//       android:exported="false">
//     <intent-filter>
//       <action android:name="android.accessibilityservice.AccessibilityService" />
//     </intent-filter>
//     <meta-data android:name="android.accessibilityservice"
//         android:resource="@xml/floating_excel_accessibility_config" />
//   </service>
//
// res/xml/floating_excel_accessibility_config.xml:
//   <accessibility-service
//       xmlns:android="http://schemas.android.com/apk/res/android"
//       android:accessibilityEventTypes="typeWindowStateChanged|typeWindowContentChanged"
//       android:accessibilityFeedbackType="feedbackGeneric"
//       android:canRetrieveWindowContent="true"
//       android:notificationTimeout="150" />
//   (Sem android:packageNames => funciona sobre QUALQUER app aberto no telefone!)

package com.rotavoz.floatingexcel

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Environment
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

data class CapturedContact(
    val sourceApp: String,
    val orderNumber: String,
    val buyerName: String,
    val phoneDigits: String,
    val address: String
)

class UniversalFloatingExcelService : AccessibilityService() {

    private lateinit var windowManager: WindowManager
    private var floatingView: View? = null
    private var badgeText: TextView? = null

    private val trackingRegex = Regex("\\\\b(?:BR|SPX|ML|LG)\\\\d{6,}[A-Z0-9]*\\\\b", RegexOption.IGNORE_CASE)
    private val phoneRegex = Regex("(?:\\\\+?55\\\\s*)?\\\\(?([1-9]{2})\\\\)?\\\\s*(9?\\\\d{4})[-.\\\\s]?(\\\\d{4})\\\\b")
    private val addressRegex = Regex("\\\\b(rua|r\\\\.|av\\\\.|avenida|alameda|travessa|estrada|rodovia|praca|praça)\\\\b", RegexOption.IGNORE_CASE)

    private val ignoredLabels = setOf(
        "entregar", "ligar", "chat", "mapa", "navegar", "detalhes", "rota",
        "destinatario", "destinatário", "cliente", "comprador", "telefone",
        "copiar", "voltar", "confirmar", "whatsapp", "waze", "google maps"
    )

    private val captured = ConcurrentHashMap<String, CapturedContact>()

    override fun onServiceConnected() {
        super.onServiceConnected()
        showFloatingOverlayBubble()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Opcional: captura sob demanda ao tocar na bolha flutuante para evitar ruído
    }

    override fun onInterrupt() = Unit

    override fun onDestroy() {
        floatingView?.let { windowManager.removeView(it) }
        super.onDestroy()
    }

    /** Desenha o menu flutuante arrastável por cima de QUALQUER aplicativo aberto */
    private fun showFloatingOverlayBubble() {
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(22, 16, 22, 16)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#EE4D2D"))
                cornerRadius = 36f
            }
            elevation = 14f
        }

        val btnCapture = TextView(this).apply {
            text = "+ Capturar Tela (0)"
            setTextColor(Color.WHITE)
            textSize = 13f
            setPadding(8, 6, 8, 6)
            setOnClickListener { captureCurrentScreenFromAnyApp() }
        }
        badgeText = btnCapture

        val btnSelectFields = TextView(this).apply {
            text = "Selecionar Dados da Tela"
            setTextColor(Color.parseColor("#FEF08A"))
            textSize = 12f
            setPadding(8, 6, 8, 6)
            setOnClickListener { openScreenDataPickerOverlay() }
        }

        val btnExportExcel = TextView(this).apply {
            text = "Excel Padrão Shopee (.xls)"
            setTextColor(Color.parseColor("#DCFCE7"))
            textSize = 12f
            setPadding(8, 8, 8, 4)
            setOnClickListener { generateExcelAndShare() }
        }

        container.addView(btnCapture)
        container.addView(btnSelectFields)
        container.addView(btnExportExcel)

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = 24
            y = 280
        }

        // Arrastar a bolha para qualquer canto da tela
        var initX = 0; var initY = 0; var touchX = 0f; var touchY = 0f
        container.setOnTouchListener { _, ev ->
            when (ev.action) {
                MotionEvent.ACTION_DOWN -> {
                    initX = params.x; initY = params.y
                    touchX = ev.rawX; touchY = ev.rawY
                    false
                }
                MotionEvent.ACTION_MOVE -> {
                    params.x = initX - (ev.rawX - touchX).toInt()
                    params.y = initY + (ev.rawY - touchY).toInt()
                    windowManager.updateViewLayout(container, params)
                    true
                }
                else -> false
            }
        }

        floatingView = container
        windowManager.addView(container, params)
    }

    /** Abre um painel flutuante com TODOS os textos visíveis na tela atual para o motorista marcar só o que deseja salvar */
    private fun openScreenDataPickerOverlay() {
        val root = rootInActiveWindow ?: run {
            Toast.makeText(this, "Abra a tela desejada primeiro.", Toast.LENGTH_SHORT).show()
            return
        }
        val pkgName = root.packageName?.toString() ?: "app"
        val visibleTexts = mutableListOf<String>()
        collectNodeTexts(root, visibleTexts)
        val cleanItems = visibleTexts.distinct().filter { it.length >= 2 }.take(25)

        if (cleanItems.isEmpty()) {
            Toast.makeText(this, "Nenhum texto legível encontrado nesta tela.", Toast.LENGTH_SHORT).show()
            return
        }

        val selectedFlags = BooleanArray(cleanItems.size) { idx ->
            val t = cleanItems[idx]
            trackingRegex.containsMatchIn(t) ||
                phoneRegex.containsMatchIn(t) ||
                addressRegex.containsMatchIn(t) ||
                looksLikeName(t)
        }

        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(28, 24, 28, 24)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#0F172A"))
                cornerRadius = 28f
            }
            elevation = 20f
        }

        val title = TextView(this).apply {
            text = "Escolha quais dados desta tela salvar:"
            setTextColor(Color.parseColor("#FB923C"))
            textSize = 14f
            setPadding(0, 0, 0, 12)
        }
        panel.addView(title)

        val scroll = android.widget.ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                640
            )
        }
        val listLayout = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        cleanItems.forEachIndexed { idx, txt ->
            val cb = android.widget.CheckBox(this).apply {
                text = txt.take(80)
                isChecked = selectedFlags[idx]
                setTextColor(Color.WHITE)
                textSize = 12f
                setOnCheckedChangeListener { _, checked -> selectedFlags[idx] = checked }
            }
            listLayout.addView(cb)
        }
        scroll.addView(listLayout)
        panel.addView(scroll)

        val actionsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 14, 0, 0)
        }
        val btnSave = TextView(this).apply {
            text = "Salvar Selecionados"
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#059669"))
            setPadding(24, 16, 24, 16)
            setOnClickListener {
                val chosen = cleanItems.filterIndexed { i, _ -> selectedFlags[i] }
                saveParsedLines(pkgName, chosen)
                windowManager.removeView(panel)
            }
        }
        val btnCancel = TextView(this).apply {
            text = "Fechar"
            setTextColor(Color.parseColor("#CBD5E1"))
            setPadding(24, 16, 24, 16)
            setOnClickListener { windowManager.removeView(panel) }
        }
        actionsRow.addView(btnSave)
        actionsRow.addView(btnCancel)
        panel.addView(actionsRow)

        val pickerParams = WindowManager.LayoutParams(
            (resources.displayMetrics.widthPixels * 0.88).toInt(),
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_DIM_BEHIND,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.CENTER
            dimAmount = 0.45f
        }
        windowManager.addView(panel, pickerParams)
    }

    /** Lê diretamente os textos visíveis do app aberto no momento (SPX, ML, WhatsApp, etc.) */
    private fun captureCurrentScreenFromAnyApp() {
        val root = rootInActiveWindow ?: run {
            Toast.makeText(this, "Abra a tela do pedido primeiro.", Toast.LENGTH_SHORT).show()
            return
        }
        val pkgName = root.packageName?.toString() ?: "app"
        val visibleTexts = mutableListOf<String>()
        collectNodeTexts(root, visibleTexts)
        saveParsedLines(pkgName, visibleTexts)
    }

    private fun saveParsedLines(pkgName: String, visibleTexts: List<String>) {
        var order = ""
        var phone = ""
        var name = ""
        var address = ""
        val extras = mutableListOf<String>()

        for (t in visibleTexts) {
            if (order.isEmpty()) {
                trackingRegex.find(t)?.let { order = it.value.uppercase(); continue }
            }
            if (phone.isEmpty()) {
                val stripped = trackingRegex.replace(t, " ")
                phoneRegex.find(stripped)?.let { m ->
                    phone = m.groupValues[1] + m.groupValues[2] + m.groupValues[3]
                    continue
                }
            }
            if (address.isEmpty() && addressRegex.containsMatchIn(t)) {
                address = t
                continue
            }
            if (name.isEmpty() && looksLikeName(t)) {
                name = t
                continue
            }
            extras.add(t)
        }

        val key = order.ifEmpty { phone.ifEmpty { name.ifEmpty { extras.firstOrNull().orEmpty() } } }
        if (key.isEmpty()) {
            Toast.makeText(this, "Nenhum dado selecionado ou encontrado nesta tela.", Toast.LENGTH_SHORT).show()
            return
        }

        val prev = captured[key]
        captured[key] = CapturedContact(
            sourceApp = pkgName,
            orderNumber = order.ifEmpty { prev?.orderNumber.orEmpty() },
            buyerName = name.ifEmpty { prev?.buyerName.orEmpty().ifEmpty { extras.firstOrNull().orEmpty() } },
            phoneDigits = phone.ifEmpty { prev?.phoneDigits.orEmpty() },
            address = address.ifEmpty { prev?.address.orEmpty() }
        )

        badgeText?.text = "+ Capturar Tela (\${captured.size})"
        Toast.makeText(this, "Salvo: \${name.ifEmpty { order }} (\${phone.ifEmpty { "sem tel" }})", Toast.LENGTH_SHORT).show()
    }

    private fun collectNodeTexts(node: AccessibilityNodeInfo?, out: MutableList<String>) {
        if (node == null) return
        node.text?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { out.add(it) }
        node.contentDescription?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { out.add(it) }
        for (i in 0 until node.childCount) {
            collectNodeTexts(node.getChild(i), out)
        }
    }

    private fun looksLikeName(text: String): Boolean {
        if (text.length !in 3..55) return false
        if (text.lowercase() in ignoredLabels) return false
        if (text.any { it.isDigit() }) return false
        return Regex("^[A-Za-zÀ-ÿ\\\\s.'-]+$").matches(text)
    }

    /** Gera arquivo Excel (.xls SpreadsheetML) no padrão oficial Shopee SPX em Downloads e abre compartilhamento */
    private fun generateExcelAndShare() {
        if (captured.isEmpty()) {
            Toast.makeText(this, "Capture pelo menos 1 tela antes de gerar o Excel.", Toast.LENGTH_SHORT).show()
            return
        }
        val stamp = SimpleDateFormat("yyyy-MM-dd_HHmm", Locale.getDefault()).format(Date())
        val downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
        val xlsFile = File(downloadsDir, "rota_padrao_shopee_\$stamp.xls")

        fun escXml(s: String) = s
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")

        val rowsXml = buildString {
            append("<Row>")
            listOf(
                "Sequence",
                "SPX TN",
                "Buyer Name",
                "Buyer Phone",
                "Destination Address",
                "Complemento",
                "Bairro",
                "Cidade",
                "CEP",
                "Observacao",
                "App Origem"
            ).forEach {
                append("<Cell><Data ss:Type=\\"String\\">\${escXml(it)}</Data></Cell>")
            }
            append("</Row>")

            captured.values.forEachIndexed { idx, c ->
                val cepMatch = Regex("\\\\b\\\\d{5}-?\\\\d{3}\\\\b").find(c.address)?.value.orEmpty()
                append("<Row>")
                listOf(
                    "\${idx + 1}",
                    c.orderNumber,
                    c.buyerName,
                    c.phoneDigits,
                    c.address,
                    "",
                    "",
                    "",
                    cepMatch,
                    "",
                    c.sourceApp
                ).forEach { v ->
                    append("<Cell><Data ss:Type=\\"String\\">\${escXml(v)}</Data></Cell>")
                }
                append("</Row>")
            }
        }

        val excelXml = """
            <?xml version="1.0" encoding="UTF-8"?>
            <?mso-application progid="Excel.Sheet"?>
            <Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
                      xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
              <Worksheet ss:Name="Rota Shopee SPX">
                <Table>\$rowsXml</Table>
              </Worksheet>
            </Workbook>
        """.trimIndent()

        xlsFile.writeText(excelXml, Charsets.UTF_8)
        Toast.makeText(this, "Excel padrão Shopee salvo em Downloads: \${xlsFile.name}", Toast.LENGTH_LONG).show()

        val uri = FileProvider.getUriForFile(this, "\${packageName}.provider", xlsFile)
        val share = Intent(Intent.ACTION_SEND).apply {
            type = "application/vnd.ms-excel"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(Intent.createChooser(share, "Abrir ou enviar Excel padrão Shopee"))
    }
}
`;

