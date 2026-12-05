import React, { useEffect, useState } from 'react';
import {
  Download,
  Smartphone,
  CheckCircle2,
  Copy,
  Check,
  X,
  Share,
  MoreVertical,
  Loader2,
  FileDown,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import {
  downloadPortableOfflineApp,
  downloadServerApkOrPortableApp,
} from '../utils/portableAppDownloader';

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [modalOpen, setModalOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [hasApkOnServer, setHasApkOnServer] = useState(false);
  const [apkFileName, setApkFileName] = useState('Apoio-ao-Entregador.apk');
  const [apkExternalUrl, setApkExternalUrl] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [downloadSuccessText, setDownloadSuccessText] = useState('');

  useEffect(() => {
    fetch('/api/apk/info')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { hasFile?: boolean; fileName?: string; externalUrl?: string } | null) => {
        if (d) {
          if (d.hasFile || d.externalUrl) {
            setHasApkOnServer(true);
          }
          if (d.fileName) setApkFileName(d.fileName);
          if (d.externalUrl) setApkExternalUrl(d.externalUrl);
        }
      })
      .catch(() => {});
  }, [modalOpen]);

  const handlePrimaryClick = async () => {
    setDownloadSuccessText('');
    if (isInstallable) {
      const accepted = await install();
      if (accepted) return;
    }
    setModalOpen(true);
  };

  const handleDirectPortableDownload = () => {
    setDownloading(true);
    try {
      const name = downloadPortableOfflineApp();
      setDownloadSuccessText(
        `Aplicativo "${name}" baixado com sucesso! Abra o arquivo nos seus Downloads para usar.`
      );
    } finally {
      setDownloading(false);
    }
  };

  const handleApkOrPortableDownload = async () => {
    setDownloading(true);
    setDownloadSuccessText('');
    try {
      if (apkExternalUrl && !hasApkOnServer) {
        const link = document.createElement('a');
        link.href = apkExternalUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setDownloadSuccessText('Download externo iniciado.');
        return;
      }
      const res = await downloadServerApkOrPortableApp(apkFileName);
      setDownloadSuccessText(
        res.kind === 'apk'
          ? `Instalador Android "${res.fileName}" baixado com sucesso!`
          : `Aplicativo portátil "${res.fileName}" baixado com sucesso! Toque no arquivo baixado para abrir.`
      );
    } finally {
      setDownloading(false);
    }
  };

  const appUrl = typeof window !== 'undefined' ? window.location.href : '';

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(appUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2500);
    } catch {
      // ignore
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handlePrimaryClick}
        className={
          compact
            ? 'min-h-[36px] px-2.5 sm:px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0'
            : 'min-h-[38px] px-3 sm:px-3.5 py-1.5 text-xs font-extrabold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer shadow-xs'
        }
        title="Baixar e instalar o aplicativo Apoio ao Entregador no celular ou computador"
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>Baixar App</span>
      </button>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl my-auto">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-extrabold text-slate-950 dark:text-white">
                    Baixar & Instalar o App
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Apoio ao Entregador — Download Direto & Uso Offline
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Option 1: Direct Native PWA Install when browser supports beforeinstallprompt */}
              {isInstallable && (
                <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 space-y-2.5">
                  <div className="text-xs font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Instalação direta disponível neste aparelho</span>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await install();
                      if (ok) setModalOpen(false);
                    }}
                    className="w-full min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold inline-flex items-center justify-center gap-2 cursor-pointer shadow-sm"
                  >
                    <Download className="w-4 h-4" />
                    <span>Instalar Aplicativo na Tela Inicial</span>
                  </button>
                </div>
              )}

              {/* Option 2: Guaranteed 1-Click Direct File Download (Never fails or hits 404) */}
              <div className="p-4 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 space-y-2.5">
                <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <FileDown className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>Download Direto do Aplicativo (Funciona Offline)</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Baixe o aplicativo portátil completo com suas entregas atuais, botões de GPS (Google Maps) e disparo de WhatsApp para abrir direto no celular ou computador:
                </p>

                <button
                  type="button"
                  onClick={handleDirectPortableDownload}
                  disabled={downloading}
                  className="w-full min-h-[44px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer shadow-sm disabled:opacity-50"
                >
                  {downloading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  <span>Baixar Aplicativo Agora (Apoio-ao-Entregador)</span>
                </button>

                {hasApkOnServer && (
                  <button
                    type="button"
                    onClick={handleApkOrPortableDownload}
                    disabled={downloading}
                    className="w-full min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer shadow-xs disabled:opacity-50"
                  >
                    <Smartphone className="w-4 h-4" />
                    <span>Baixar Instalador Android (.APK — {apkFileName})</span>
                  </button>
                )}
              </div>

              {downloadSuccessText && (
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{downloadSuccessText}</span>
                </div>
              )}

              {/* Step-by-step instructions to add to Home Screen on Android / iOS */}
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  {isIOS
                    ? 'Como adicionar à Tela de Início no iPhone (Safari):'
                    : isAndroid
                    ? 'Como adicionar à Tela Inicial no Android (Chrome):'
                    : 'Atalho na Tela Inicial do Celular:'}
                </div>

                {isIOS ? (
                  <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5 list-decimal list-inside">
                    <li>
                      Toque no botão <strong>"Baixar Aplicativo Agora"</strong> acima ou abra no Safari.
                    </li>
                    <li>
                      Toque em <strong>Compartilhar</strong>{' '}
                      <Share className="w-3.5 h-3.5 inline text-blue-600" /> e escolha{' '}
                      <strong>"Adicionar à Tela de Início"</strong>.
                    </li>
                  </ol>
                ) : (
                  <ol className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5 list-decimal list-inside">
                    <li>
                      Toque em <strong>"Baixar Aplicativo Agora"</strong> acima para salvar o app no seu aparelho imediatamente.
                    </li>
                    <li>
                      Ou no menu <MoreVertical className="w-3.5 h-3.5 inline text-blue-600" /> do navegador Chrome, toque em{' '}
                      <strong>"Instalar aplicativo"</strong> / <strong>"Adicionar à tela inicial"</strong>.
                    </li>
                  </ol>
                )}

                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="w-full min-h-[38px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-600" />
                      <span>Link do App Copiado!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Copiar Link desta Página</span>
                    </>
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="w-full min-h-[40px] rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
