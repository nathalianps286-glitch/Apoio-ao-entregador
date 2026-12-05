import { DeliveryPackage } from '../types/logistics';

/**
 * Generates and downloads a 100% self-contained, offline-ready portable HTML5 mobile application
 * ("Apoio-ao-Entregador-App.html") using an in-frame Blob URL so it NEVER opens a broken
 * external tab or hits a 404 ("Não encontrado") inside proxy/iframe environments.
 */
export function downloadPortableOfflineApp(packages?: DeliveryPackage[]): string {
  let savedPackages: DeliveryPackage[] = Array.isArray(packages) ? packages : [];
  if (savedPackages.length === 0 && typeof window !== 'undefined') {
    try {
      const raw =
        window.localStorage.getItem('rotavoz_packages_v1') ||
        window.localStorage.getItem('rotavoz_packages_v2');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) savedPackages = parsed;
      }
    } catch {
      // ignore
    }
  }

  const initialDataJson = JSON.stringify(savedPackages).replace(/</g, '\\u003c');

  const htmlContent = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
  <meta name="theme-color" content="#0f172a" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="Apoio Entregador" />
  <title>Apoio ao Entregador — App Portátil Offline</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #020617;
      --card: #0f172a;
      --border: #1e293b;
      --text: #f8fafc;
      --muted: #94a3b8;
      --blue: #2563eb;
      --emerald: #059669;
      --amber: #d97706;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { background: var(--bg); color: var(--text); min-height: 100vh; padding-bottom: 48px; }
    header {
      position: sticky; top: 0; z-index: 20;
      background: rgba(15, 23, 42, 0.95); backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--border); padding: 14px 16px;
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .brand-badge {
      width: 38px; height: 38px; border-radius: 10px; background: var(--blue);
      display: flex; align-items: center; justify-content: center; font-weight: 900; font-size: 15px; color: #fff;
    }
    .brand-title { font-size: 15px; font-weight: 800; line-height: 1.2; }
    .brand-sub { font-size: 11px; color: var(--muted); }
    .container { max-width: 760px; margin: 0 auto; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .stat-card {
      background: var(--card); border: 1px solid var(--border); border-radius: 12px;
      padding: 12px; text-align: center;
    }
    .stat-val { font-size: 20px; font-weight: 900; }
    .stat-lbl { font-size: 11px; color: var(--muted); margin-top: 2px; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; }
    button, .btn {
      min-height: 42px; padding: 0 14px; border-radius: 10px; border: 1px solid transparent;
      font-size: 12px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center;
      justify-content: center; gap: 6px; text-decoration: none; color: #fff; transition: opacity 0.15s;
    }
    button:active, .btn:active { opacity: 0.85; }
    .btn-blue { background: var(--blue); }
    .btn-emerald { background: var(--emerald); }
    .btn-amber { background: var(--amber); }
    .btn-outline { background: var(--card); border-color: var(--border); color: var(--text); }
    .card {
      background: var(--card); border: 1px solid var(--border); border-radius: 14px;
      padding: 14px; display: flex; flex-direction: column; gap: 10px;
    }
    .card.completed { opacity: 0.6; border-color: #065f46; }
    .stop-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
    .stop-badge {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 3px 8px; border-radius: 6px; font-size: 11px; font-weight: 800;
      background: #1e3a8a; color: #93c5fd;
    }
    .stop-badge.done { background: #064e3b; color: #6ee7b7; }
    .stop-addr { font-size: 15px; font-weight: 800; line-height: 1.35; }
    .stop-meta { font-size: 12px; color: var(--muted); line-height: 1.4; }
    .actions { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 4px; }
    .add-box {
      background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 14px;
      display: flex; flex-direction: column; gap: 10px;
    }
    .input-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    input {
      width: 100%; min-height: 40px; padding: 0 12px; border-radius: 8px;
      border: 1px solid var(--border); background: #020617; color: #fff; font-size: 13px;
    }
    .empty { text-align: center; padding: 32px 16px; color: var(--muted); font-size: 13px; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <div class="brand-badge">AE</div>
      <div>
        <div class="brand-title">Apoio ao Entregador</div>
        <div class="brand-sub">App Portátil Offline · Rota, GPS & WhatsApp</div>
      </div>
    </div>
    <button class="btn-outline" onclick="toggleAddForm()">+ Parada</button>
  </header>

  <div class="container">
    <div class="stats">
      <div class="stat-card">
        <div class="stat-val" id="stat-total">0</div>
        <div class="stat-lbl">Total na Rota</div>
      </div>
      <div class="stat-card">
        <div class="stat-val" id="stat-pending" style="color:#60a5fa">0</div>
        <div class="stat-lbl">Pendentes</div>
      </div>
      <div class="stat-card">
        <div class="stat-val" id="stat-done" style="color:#34d399">0</div>
        <div class="stat-lbl">Concluídas</div>
      </div>
    </div>

    <div class="toolbar">
      <button class="btn-blue" style="flex:1" onclick="openFullGoogleMapsRoute()">Abrir Rota Completa no Google Maps</button>
      <button class="btn-emerald" onclick="exportCsv()">Exportar Planilha (.CSV)</button>
      <button class="btn-outline" onclick="finishAllStops()">Finalizar Rota</button>
    </div>

    <div class="add-box" id="add-form" style="display:none">
      <div style="font-size:13px;font-weight:800">Adicionar Nova Entrega</div>
      <div class="input-row">
        <input id="in-order" placeholder="Nº Pedido (ex: BR26...)" />
        <input id="in-buyer" placeholder="Nome do Cliente" />
      </div>
      <div class="input-row">
        <input id="in-phone" placeholder="WhatsApp com DDD" />
        <input id="in-number" placeholder="Número (ex: 412)" />
      </div>
      <input id="in-street" placeholder="Rua / Avenida e Bairro" />
      <input id="in-city" placeholder="Cidade (ex: São Paulo - SP)" />
      <button class="btn-emerald" onclick="addStop()">Salvar Parada na Rota</button>
    </div>

    <div id="stops-list" style="display:flex;flex-direction:column;gap:10px"></div>
  </div>

  <script>
    const STORAGE_KEY = 'apoio_entregador_portable_stops_v1';
    const embeddedStops = ${initialDataJson};
    let stops = [];
    try {
      const local = localStorage.getItem(STORAGE_KEY);
      stops = local ? JSON.parse(local) : embeddedStops;
      if (!Array.isArray(stops) || stops.length === 0) stops = embeddedStops;
    } catch (e) {
      stops = embeddedStops || [];
    }

    function saveStops() {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(stops)); } catch (e) {}
      render();
    }

    function toggleAddForm() {
      const el = document.getElementById('add-form');
      el.style.display = el.style.display === 'none' ? 'flex' : 'none';
    }

    function addStop() {
      const street = document.getElementById('in-street').value.trim();
      if (!street) return;
      stops.push({
        id: 'stop-' + Date.now(),
        orderNumber: document.getElementById('in-order').value.trim() || ('PED-' + (stops.length + 1)),
        buyerName: document.getElementById('in-buyer').value.trim() || ('Cliente #' + (stops.length + 1)),
        phone: document.getElementById('in-phone').value.trim(),
        street: street,
        number: document.getElementById('in-number').value.trim() || 'S/N',
        city: document.getElementById('in-city').value.trim(),
        status: 'pending'
      });
      document.getElementById('in-street').value = '';
      document.getElementById('in-number').value = '';
      document.getElementById('in-buyer').value = '';
      document.getElementById('in-phone').value = '';
      document.getElementById('in-order').value = '';
      toggleAddForm();
      saveStops();
    }

    function toggleStatus(idx) {
      if (!stops[idx]) return;
      stops[idx].status = stops[idx].status === 'completed' ? 'pending' : 'completed';
      saveStops();
    }

    function finishAllStops() {
      stops = stops.map(s => ({ ...s, status: 'completed' }));
      saveStops();
    }

    function openFullGoogleMapsRoute() {
      const pending = stops.filter(s => s.status !== 'completed');
      const list = pending.length > 0 ? pending : stops;
      if (list.length === 0) return;
      const addrs = list.slice(0, 10).map(s => encodeURIComponent([s.street, s.number, s.neighborhood, s.city].filter(Boolean).join(', ')));
      const dest = addrs[addrs.length - 1];
      const waypoints = addrs.slice(0, -1).join('|');
      const url = 'https://www.google.com/maps/dir/?api=1&destination=' + dest + (waypoints ? '&waypoints=' + waypoints : '') + '&travelmode=driving';
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }

    function exportCsv() {
      const header = ['Sequencia','Pedido','Cliente','Telefone','Rua','Numero','Bairro','Cidade','Status'];
      const rows = stops.map((s, i) => [
        i + 1,
        s.orderNumber || '',
        s.buyerName || '',
        s.phone || '',
        s.street || '',
        s.number || '',
        s.neighborhood || '',
        s.city || '',
        s.status === 'completed' ? 'ENTREGUE' : 'PENDENTE'
      ].map(v => '"' + String(v).replace(/"/g, '""') + '"').join(';'));
      const csv = '\\uFEFF' + [header.join(';'), ...rows].join('\\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'rota-apoio-entregador.csv';
      a.click();
    }

    function render() {
      const total = stops.length;
      const done = stops.filter(s => s.status === 'completed').length;
      const pending = total - done;
      document.getElementById('stat-total').textContent = total;
      document.getElementById('stat-pending').textContent = pending;
      document.getElementById('stat-done').textContent = done;

      const listEl = document.getElementById('stops-list');
      if (stops.length === 0) {
        listEl.innerHTML = '<div class="card empty">Nenhuma entrega cadastrada ainda. Toque em "+ Parada" no topo para adicionar.</div>';
        return;
      }

      listEl.innerHTML = stops.map((s, idx) => {
        const isDone = s.status === 'completed';
        const fullAddr = [s.street, s.number ? 'nº ' + s.number : '', s.neighborhood, s.city].filter(Boolean).join(', ');
        const mapsUrl = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(fullAddr) + '&travelmode=driving';
        const cleanPhone = String(s.phone || '').replace(/\\D/g, '');
        const waPhone = cleanPhone ? (cleanPhone.startsWith('55') ? cleanPhone : '55' + cleanPhone) : '';
        const waMsg = encodeURIComponent('Olá ' + (s.buyerName || 'Cliente') + '! Seu pedido ' + (s.orderNumber || '') + ' para ' + fullAddr + ' está a caminho.');
        const waUrl = waPhone ? ('https://api.whatsapp.com/send?phone=' + waPhone + '&text=' + waMsg) : ('https://api.whatsapp.com/send?text=' + waMsg);

        return '<div class="card ' + (isDone ? 'completed' : '') + '">' +
          '<div class="stop-header">' +
            '<span class="stop-badge ' + (isDone ? 'done' : '') + '">#' + (idx + 1) + ' · ' + (isDone ? 'ENTREGUE' : 'PENDENTE') + ' · ' + (s.orderNumber || '') + '</span>' +
          '</div>' +
          '<div class="stop-addr">' + fullAddr + '</div>' +
          '<div class="stop-meta">Cliente: <strong>' + (s.buyerName || 'Cliente') + '</strong>' + (s.phone ? ' · Tel: ' + s.phone : '') + (s.notes ? ' · Obs: ' + s.notes : '') + '</div>' +
          '<div class="actions">' +
            '<a class="btn btn-blue" href="' + mapsUrl + '" target="_blank" rel="noopener">GPS Maps</a>' +
            '<a class="btn btn-emerald" href="' + waUrl + '" target="_blank" rel="noopener">WhatsApp (App)</a>' +
            '<button class="' + (isDone ? 'btn-outline' : 'btn-amber') + '" onclick="toggleStatus(' + idx + ')">' + (isDone ? 'Reabrir' : 'Concluir') + '</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    render();
  </script>
</body>
</html>`;

  const fileName = 'Apoio-ao-Entregador-App.html';
  const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
  return fileName;
}

/**
 * Downloads an attached server APK file via in-frame fetch + Blob URL so it NEVER opens
 * a new tab that hits a reverse-proxy 404 ("Não encontrado"). Falls back to the portable
 * offline app if no binary APK is attached on the server.
 */
export async function downloadServerApkOrPortableApp(
  preferredFileName = 'Apoio-ao-Entregador.apk',
  packages?: DeliveryPackage[]
): Promise<{ kind: 'apk' | 'portable'; fileName: string }> {
  try {
    const resp = await fetch('/api/apk/download', {
      method: 'GET',
      headers: { Accept: 'application/vnd.android.package-archive,application/octet-stream,*/*' },
    });

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (
      resp.ok &&
      !contentType.includes('application/json') &&
      !contentType.includes('text/html')
    ) {
      const blob = await resp.blob();
      if (blob.size > 0) {
        const safeName = preferredFileName.toLowerCase().endsWith('.apk')
          ? preferredFileName
          : `${preferredFileName}.apk`;
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = safeName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
        return { kind: 'apk', fileName: safeName };
      }
    }
  } catch {
    // Fallback to portable offline app download below
  }

  const portableFileName = downloadPortableOfflineApp(packages);
  return { kind: 'portable', fileName: portableFileName };
}
