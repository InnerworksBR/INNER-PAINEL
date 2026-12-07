import { useEffect, useId, useRef, useState } from 'react';
import { Download, Share2 } from 'lucide-react';
import { eventsApi } from '../../../services/events-api';
import { ArticleAlert, fieldClass, primaryButton, secondaryButton } from '../Artigos/ArticleUi';

function ShareDialog({ event, onClose }) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const [qr, setQr] = useState(null);
  const [copyNotice, setCopyNotice] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl;
    eventsApi.shareQr(event.id, { signal: controller.signal }).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setQr({ url: objectUrl });
    }).catch(() => {
      if (!controller.signal.aborted) setQr({ error: 'Não foi possível carregar o QR Code.' });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [event.id]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(event.publicUrl);
      setCopyNotice('Link copiado.');
    } catch {
      setCopyNotice('Selecione o endereço no campo e copie o link.');
    }
  }

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId}
      className="m-auto w-11/12 max-w-md rounded-xl border border-slate-200 bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-900/40 sm:p-6"
      onCancel={e => { e.preventDefault(); onClose(); }}>
      <h2 id={titleId} className="text-lg font-bold">Compartilhar evento</h2>
      <div className="mt-4 space-y-4">
        <label className="block text-sm font-semibold">
          Link do evento
          <input readOnly value={event.publicUrl} className={fieldClass} onFocus={e => e.target.select()} />
        </label>
        <button type="button" className={secondaryButton} onClick={copyLink}>Copiar link</button>
        {copyNotice && <p role="status" className="text-sm text-slate-700">{copyNotice}</p>}
        {!qr && <p role="status" className="text-sm text-slate-600">Carregando QR Code…</p>}
        {qr?.error && <ArticleAlert>{qr.error}</ArticleAlert>}
        {qr?.url && <img src={qr.url} width={192} height={192} alt="QR Code do link do evento" className="mx-auto max-w-full" />}
      </div>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button type="button" className={secondaryButton} onClick={onClose}>Fechar</button>
        {qr?.url && (
          <a className={primaryButton} href={qr.url} download={event.slug + '-qr.png'}>
            <Download size={16} aria-hidden="true" /> Baixar QR Code
          </a>
        )}
      </div>
    </dialog>
  );
}

export default function EventShare({ event }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button type="button" className={secondaryButton} onClick={() => setIsOpen(true)}>
        <Share2 size={16} aria-hidden="true" /> Compartilhar evento
      </button>
      {isOpen && <ShareDialog event={event} onClose={() => setIsOpen(false)} />}
    </>
  );
}
