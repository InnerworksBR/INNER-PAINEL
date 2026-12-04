import { useEffect, useEffectEvent, useRef } from 'react';

const maxFrameSide = 960;
const scanIntervalMs = 160;

export default function EventQrScanner({ onScan, onUnavailable }) {
  const videoRef = useRef(null);
  const reportCode = useEffectEvent(onScan);
  const reportError = useEffectEvent(onUnavailable);

  useEffect(() => {
    let active = true;
    let stream;
    let timer;
    const preview = videoRef.current;
    function stop() {
      clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      stream = undefined;
      preview.srcObject = null;
    }

    function unavailable() {
      stop();
      if (active) reportError();
    }

    async function start() {
      const { default: readQr } = await import('jsqr');
      if (!active) return;
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Leitura de quadros indisponível.');
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } }, audio: false,
      });
      if (!active) {
        stop();
        return;
      }
      preview.srcObject = stream;
      await preview.play();

      function scan() {
        if (!active) return;
        const { videoWidth, videoHeight, readyState } = preview;
        if (readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && videoWidth && videoHeight) {
          const scale = Math.min(1, maxFrameSide / Math.max(videoWidth, videoHeight));
          const width = Math.max(1, Math.round(videoWidth * scale));
          const height = Math.max(1, Math.round(videoHeight * scale));
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;
          try {
            context.drawImage(preview, 0, 0, width, height);
            const pixels = context.getImageData(0, 0, width, height);
            const result = readQr(pixels.data, width, height, { inversionAttempts: 'dontInvert' });
            if (result?.data) {
              stop();
              reportCode(result.data);
              return;
            }
          } catch {
            unavailable();
            return;
          }
        }
        timer = setTimeout(scan, scanIntervalMs);
      }

      scan();
    }

    start().catch(unavailable);

    return () => {
      active = false;
      stop();
    };
  }, []);

  return (
    <video ref={videoRef} autoPlay playsInline muted aria-label="Prévia da câmera para ler o QR Code"
      className="aspect-video w-full rounded-lg bg-slate-950 object-contain" />
  );
}
