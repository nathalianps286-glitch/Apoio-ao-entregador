import { useCallback, useEffect, useRef, useState } from 'react';
import { GroupedStop, VehicleZoneConfig, VehicleZoneId } from '../types/logistics';

export interface VoiceCommandAction {
  type:
    | 'start_route'
    | 'pause_route'
    | 'deliver_current'
    | 'mark_absent'
    | 'next_stop'
    | 'repeat_current'
    | 'assign_zone'
    | 'open_whatsapp'
    | 'unknown';
  zoneId?: VehicleZoneId;
  transcript: string;
}

interface UseVoiceCopilotProps {
  zones: VehicleZoneConfig[];
  onCommand: (action: VoiceCommandAction) => void;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
  resultIndex: number;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
}

export function useVoiceCopilot({ zones, onCommand }: UseVoiceCopilotProps) {
  const [isListening, setIsListening] = useState(false);
  const [continuousMode, setContinuousMode] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [speakVehicleZone, setSpeakVehicleZone] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [lastTranscript, setLastTranscript] = useState('');
  const [lastFeedback, setLastFeedback] = useState('');
  const [speechSupported, setSpeechSupported] = useState(false);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const continuousRef = useRef(continuousMode);
  const speakVehicleZoneRef = useRef(speakVehicleZone);
  const onCommandRef = useRef(onCommand);
  const zonesRef = useRef(zones);
  const isSpeakingRef = useRef(false);
  const muteUntilRef = useRef(0);
  const ptVoiceRef = useRef<SpeechSynthesisVoice | null>(null);
  const restartTimerRef = useRef<number | null>(null);

  continuousRef.current = continuousMode;
  speakVehicleZoneRef.current = speakVehicleZone;
  onCommandRef.current = onCommand;
  zonesRef.current = zones;

  // Detect Web Speech API support & preload best pt-BR TTS voice
  useEffect(() => {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    setSpeechSupported(Boolean(win.SpeechRecognition || win.webkitSpeechRecognition));

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const pickVoice = () => {
        const voices = window.speechSynthesis.getVoices();
        if (!voices.length) return;
        ptVoiceRef.current =
          voices.find((v) => v.lang.toLowerCase() === 'pt-br') ||
          voices.find((v) => v.lang.toLowerCase().includes('pt-br')) ||
          voices.find((v) => v.lang.toLowerCase().startsWith('pt')) ||
          null;
      };
      pickVoice();
      window.speechSynthesis.onvoiceschanged = pickVoice;
    }
  }, []);

  const speak = useCallback(
    (text: string, priority = true) => {
      setLastFeedback(text);
      if (!voiceEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) {
        return;
      }
      try {
        if (priority) {
          window.speechSynthesis.cancel();
        }
        window.speechSynthesis.resume();

        // Tiny delay after cancel prevents Chrome TTS silent drop bug
        window.setTimeout(() => {
          try {
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.lang = 'pt-BR';
            utterance.rate = 1.06;
            utterance.pitch = 1.0;

            if (ptVoiceRef.current) {
              utterance.voice = ptVoiceRef.current;
            } else {
              const voices = window.speechSynthesis.getVoices();
              const ptVoice =
                voices.find((v) => v.lang.toLowerCase().includes('pt-br')) ||
                voices.find((v) => v.lang.toLowerCase().startsWith('pt'));
              if (ptVoice) utterance.voice = ptVoice;
            }

            utterance.onstart = () => {
              isSpeakingRef.current = true;
              setIsSpeaking(true);
            };
            utterance.onend = () => {
              isSpeakingRef.current = false;
              // 450ms acoustic echo guard so mic does not pick up trailing speaker audio
              muteUntilRef.current = Date.now() + 450;
              setIsSpeaking(false);
            };
            utterance.onerror = () => {
              isSpeakingRef.current = false;
              muteUntilRef.current = Date.now() + 250;
              setIsSpeaking(false);
            };

            window.speechSynthesis.speak(utterance);
          } catch {
            isSpeakingRef.current = false;
            setIsSpeaking(false);
          }
        }, 40);
      } catch {
        isSpeakingRef.current = false;
        setIsSpeaking(false);
      }
    },
    [voiceEnabled]
  );

  const announceStop = useCallback(
    (stop: GroupedStop | null, prefix = '') => {
      if (!stop) {
        speak(`${prefix ? `${prefix} ` : ''}Todas as entregas da rota foram finalizadas. Excelente trabalho!`);
        return;
      }

      const pendingPackages = stop.packages.filter((p) => p.status === 'pending');
      const relevantPackages = pendingPackages.length > 0 ? pendingPackages : stop.packages;
      const count = relevantPackages.length;

      // Only read vehicle compartment when explicitly enabled AND a real zone was selected
      let zoneClause = '';
      if (speakVehicleZoneRef.current) {
        const assignedZoneNames = Array.from(
          new Set(
            relevantPackages
              .filter((p) => p.vehicleZone !== 'unassigned')
              .map((p) => {
                const z = zonesRef.current.find((zc) => zc.id === p.vehicleZone);
                return z ? z.label : '';
              })
              .filter(Boolean)
          )
        );
        if (assignedZoneNames.length > 0) {
          zoneClause = ` Local no carro: ${assignedZoneNames.join(' e ')}.`;
        }
      }

      const buyers = Array.from(
        new Set(relevantPackages.map((p) => p.buyerName.split(' ')[0]))
      ).join(', ');
      const groupedNote = stop.isMultiBuyer
        ? `Parada agrupada com ${count} pacotes para ${buyers}.`
        : count > 1
        ? `São ${count} pacotes para ${buyers}.`
        : `1 pacote para ${buyers}.`;

      const neighborhoodPart = stop.neighborhood ? `, ${stop.neighborhood}` : '';
      const speechText = `${prefix ? `${prefix} ` : ''}Parada ${stop.stopNumber}: ${stop.primaryAddress}${neighborhoodPart}. ${groupedNote}${zoneClause}`;
      speak(speechText);
    },
    [speak]
  );

  const parseTranscript = useCallback((raw: string): VoiceCommandAction => {
    const norm = raw
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();

    // 1. Start / Pause Route
    if (/\b(iniciar rota|comecar rota|abrir rota|partiu|sair para entrega)\b/.test(norm)) {
      return { type: 'start_route', transcript: raw };
    }
    if (/\b(pausar rota|parar rota|encerrar rota)\b/.test(norm)) {
      return { type: 'pause_route', transcript: raw };
    }

    // 2. Check car zone organization commands (longest keyword match first)
    const allZones = zonesRef.current;
    const sortedMatches: Array<{ zoneId: VehicleZoneId; keyword: string }> = [];
    for (const z of allZones) {
      for (const kw of z.voiceKeywords) {
        const normKw = kw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        if (norm.includes(normKw)) {
          sortedMatches.push({ zoneId: z.id, keyword: normKw });
        }
      }
      const normLabel = z.label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (norm.includes(normLabel)) {
        sortedMatches.push({ zoneId: z.id, keyword: normLabel });
      }
    }
    if (sortedMatches.length > 0) {
      sortedMatches.sort((a, b) => b.keyword.length - a.keyword.length);
      return {
        type: 'assign_zone',
        zoneId: sortedMatches[0].zoneId,
        transcript: raw,
      };
    }

    // 3. Delivery completion (Dar baixa)
    if (
      /\b(entregue|entreguei|dar baixa|baixa|concluir|concluida|finalizar|ok entregue|feito)\b/.test(
        norm
      )
    ) {
      return { type: 'deliver_current', transcript: raw };
    }

    // 4. Absent / delivery failure
    if (/\b(ausente|nao atendeu|ninguem|fechado|nao encontrado|insucesso|recusado)\b/.test(norm)) {
      return { type: 'mark_absent', transcript: raw };
    }

    // 5. WhatsApp command
    if (/\b(whatsapp|zap|mensagem|avisar cliente|enviar mensagem)\b/.test(norm)) {
      return { type: 'open_whatsapp', transcript: raw };
    }

    // 7. Next stop
    if (/\b(proximo|proxima|avancar|pular|seguinte)\b/.test(norm)) {
      return { type: 'next_stop', transcript: raw };
    }

    // 8. Repeat current stop
    if (/\b(repetir|falar|ler|endereco|onde|pacote atual)\b/.test(norm)) {
      return { type: 'repeat_current', transcript: raw };
    }

    return { type: 'unknown', transcript: raw };
  }, []);

  const stopListening = useCallback(() => {
    setContinuousMode(false);
    continuousRef.current = false;
    setIsListening(false);
    if (restartTimerRef.current) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore stop errors
    }
  }, []);

  const startListening = useCallback(
    (continuous = false) => {
      const win = window as unknown as {
        SpeechRecognition?: new () => SpeechRecognitionLike;
        webkitSpeechRecognition?: new () => SpeechRecognitionLike;
      };
      const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
      if (!SpeechCtor) {
        setLastFeedback(
          'Reconhecimento de voz não suportado neste navegador. Use os atalhos de voz abaixo.'
        );
        return;
      }

      if (restartTimerRef.current) {
        window.clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }

      try {
        recognitionRef.current?.abort?.();
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }

      const recognition = new SpeechCtor();
      recognition.lang = 'pt-BR';
      recognition.continuous = continuous;
      recognition.interimResults = false;

      recognition.onresult = (event: SpeechRecognitionEventLike) => {
        // Echo prevention: ignore mic input while TTS copilot is speaking
        if (isSpeakingRef.current || Date.now() < muteUntilRef.current) {
          return;
        }
        const idx = event.resultIndex;
        const result = event.results[idx];
        if (!result || !result.isFinal) return;
        const transcript = result[0]?.transcript?.trim() || '';
        if (!transcript) return;
        setLastTranscript(transcript);
        const action = parseTranscript(transcript);
        onCommandRef.current(action);
      };

      recognition.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          setLastFeedback('Permissão de microfone negada. Ative o microfone ou use os atalhos abaixo.');
          setIsListening(false);
          setContinuousMode(false);
          continuousRef.current = false;
        } else if (ev.error === 'audio-capture') {
          setLastFeedback('Nenhum microfone detectado. Use os atalhos de voz abaixo.');
          setIsListening(false);
          setContinuousMode(false);
          continuousRef.current = false;
        }
      };

      recognition.onend = () => {
        if (continuousRef.current) {
          restartTimerRef.current = window.setTimeout(() => {
            if (!continuousRef.current) return;
            try {
              recognition.start();
            } catch {
              setIsListening(false);
            }
          }, 250);
        } else {
          setIsListening(false);
        }
      };

      recognitionRef.current = recognition;
      setContinuousMode(continuous);
      continuousRef.current = continuous;
      setIsListening(true);
      try {
        recognition.start();
      } catch {
        setIsListening(false);
      }
    },
    [parseTranscript]
  );

  useEffect(() => {
    return () => {
      continuousRef.current = false;
      if (restartTimerRef.current) {
        window.clearTimeout(restartTimerRef.current);
      }
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  return {
    isListening,
    continuousMode,
    voiceEnabled,
    setVoiceEnabled,
    speakVehicleZone,
    setSpeakVehicleZone,
    isSpeaking,
    lastTranscript,
    lastFeedback,
    speechSupported,
    startListening,
    stopListening,
    speak,
    announceStop,
    simulateVoiceCommand: (text: string) => {
      setLastTranscript(text);
      onCommandRef.current(parseTranscript(text));
    },
  };
}
