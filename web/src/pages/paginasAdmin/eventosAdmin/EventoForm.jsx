import { useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { eventsApi } from '../../../services/events-api';
import { saoPauloWallTime, toSaoPauloTimestamp } from '../../../utils/sao-paulo-time';
import { ArticleAlert, articleCard, fieldClass, primaryButton, secondaryButton } from '../Artigos/ArticleUi';

import { ImageUpload } from '../Artigos/ArticleImages';
import { ARTICLE_LIMITS } from '../Artigos/articleEditorial';
import { eventsError } from './eventsUi';

const blankProgram = { time: '', title: '' };
const maxSlugLength = 100;
const emptyForm = {
  title: '', slug: '', description: '', coverUrl: '', startsAt: '', endsAt: '', registrationDeadline: '',
  venueName: '', venueAddress: '', suitableAudience: '', capacity: '',
  requiresDonation: false, donationAmount: '', donationUnit: 'kg', program: [blankProgram],
};

function asForm(event) {
  if (!event) return emptyForm;
  return {
    ...Object.fromEntries(Object.keys(emptyForm).map(key => [key, event[key] ?? emptyForm[key]])),
    startsAt: event.startsAt ? saoPauloWallTime(event.startsAt) : '',
    endsAt: event.endsAt ? saoPauloWallTime(event.endsAt) : '',
    registrationDeadline: event.registrationDeadline ? saoPauloWallTime(event.registrationDeadline) : '',
    requiresDonation: Boolean(event.donation),
    donationAmount: event.donation?.amount ?? '',
    donationUnit: event.donation?.unit ?? 'kg',
    program: event.program?.length ? event.program : [blankProgram],
  };
}

function toPayload(form, complete) {
  const { requiresDonation, donationAmount, donationUnit, ...values } = form;
  const amount = donationAmount.trim().replace(',', '.');
  if (requiresDonation) {
    const pattern = donationUnit === 'kg' ? /^\d{1,5}(?:\.\d{1,3})?$/ : /^\d{1,5}$/;
    if (!pattern.test(amount) || Number(amount) <= 0) {
      throw new Error(donationUnit === 'kg' ? 'Informe uma quantidade positiva em kg.' : 'Informe uma quantidade inteira e positiva de itens.');
    }
  }
  const startsAt = toSaoPauloTimestamp(values.startsAt);
  const endsAt = toSaoPauloTimestamp(values.endsAt);
  const registrationDeadline = toSaoPauloTimestamp(values.registrationDeadline);
  if ((values.startsAt && !startsAt) || (values.endsAt && !endsAt) || (values.registrationDeadline && !registrationDeadline)
      || (complete && (!startsAt || !endsAt || !registrationDeadline))
      || (startsAt && ((endsAt && startsAt >= endsAt) || (registrationDeadline && registrationDeadline > startsAt)))) {
    throw new Error('Confira a ordem dos horários. O prazo de inscrição deve terminar até o início do evento.');
  }
  const capacity = values.capacity === '' ? null : Number(values.capacity);
  if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1 || capacity > 100000)) {
    throw new Error('Informe um limite de vagas entre 1 e 100.000.');
  }
  if (!values.title.trim() || values.slug.length > maxSlugLength || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(values.slug)) {
    throw new Error('Preencha o título e um identificador válido para o site.');
  }
  if (values.coverUrl) {
    let coverUrl;
    try {
      coverUrl = new URL(values.coverUrl);
    } catch {
      throw new Error('Informe uma URL HTTPS válida para a capa.');
    }
    if (coverUrl.protocol !== 'https:') throw new Error('Informe uma URL HTTPS válida para a capa.');
  }
  const program = values.program.map(item => ({ time: item.time, title: item.title.trim() }))
    .filter(item => item.time || item.title);
  if ((complete && program.length === 0) || program.some(item => !item.time || !item.title)) {
    throw new Error('Preencha o horário e a atividade de cada item da programação.');
  }
  return {
    ...values, capacity, startsAt, endsAt, registrationDeadline,
    donation: requiresDonation ? { amount, unit: donationUnit } : null,
    program,
  };
}

function Field({ label, className = '', children }) {
  return <label className={'block min-w-0 text-sm font-semibold text-slate-800 ' + className}>{label}{children}</label>;
}

function makeSlug(title) {
  return title.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, maxSlugLength).replace(/-$/, '');
}

export default function EventoForm({ event, busy, error, notice, donationLocked = false, onSubmit }) {
  const [form, setForm] = useState(() => asForm(event));
  const [slugEdited, setSlugEdited] = useState(Boolean(event));
  const [invalid, setInvalid] = useState('');
  const [promoCode, setPromoCode] = useState('');
  const [removePromoCode, setRemovePromoCode] = useState(false);
  const [previewCover, setPreviewCover] = useState(event?.coverUrl);
  const [coverError, setCoverError] = useState('');
  const [uploading, setUploading] = useState(false);
  const statusId = useId();
  const published = event?.status === 'published';
  const setField = (key, value) => setForm(previous => ({ ...previous, [key]: value }));
  const field = key => ({
    required: true, className: fieldClass, value: form[key], onChange: input => setField(key, input.target.value),
  });
  const replaceProgramItem = (index, key, value) => setField('program',
    form.program.map((item, current) => current === index ? { ...item, [key]: value } : item),
  );

  async function uploadCover(file) {
    if (busy || uploading) return;
    if (file.size > ARTICLE_LIMITS.imageBytes) {
      setCoverError('Envie uma imagem de até 8 MB.');
      return;
    }

    setCoverError('');
    setUploading(true);
    try {
      const coverUrl = await eventsApi.uploadCover(file);
      setField('coverUrl', coverUrl);
      setPreviewCover(coverUrl);
      setInvalid('');
    } catch (cause) {
      setCoverError(eventsError(cause, 'Não foi possível enviar a foto de capa.'));
    } finally {
      setUploading(false);
    }
  }

  async function submit(submission) {
    submission.preventDefault();
    if (busy || uploading) return;
    const publish = submission.nativeEvent.submitter?.value === 'publish';
    const complete = publish || published;
    if (complete && !submission.currentTarget.reportValidity()) return;
    let payload;
    try {
      payload = toPayload(form, complete);
      const code = promoCode.trim();
      if (removePromoCode) payload.promoCode = null;
      else if (code) {
        if (!/^[a-zA-Z0-9_-]{4,48}$/.test(code)) {
          throw new Error('Use de 4 a 48 letras, números, hífens ou sublinhados no código promocional.');
        }
        payload.promoCode = code;
      }
    } catch (exception) {
      setInvalid(exception.message);
      return;
    }
    setInvalid('');
    if (await onSubmit(payload, publish)) {
      setPromoCode('');
      setRemovePromoCode(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-describedby={statusId} className={articleCard + ' space-y-5 p-4 sm:p-6'}>
      <fieldset disabled={busy || uploading} className="space-y-5">
        <legend className="text-xl font-semibold text-slate-900">Dados do evento</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Título">
            <input {...field('title')} maxLength={160} onChange={input => {
              const title = input.target.value;
              setForm(previous => ({ ...previous, title, slug: slugEdited ? previous.slug : makeSlug(title) }));
            }} />
          </Field>
          <Field label="Identificador no site">
            <input {...field('slug')} pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={maxSlugLength} readOnly={published} onChange={input => {
              setSlugEdited(true);
              setField('slug', input.target.value);
            }} />
          </Field>
          <Field label="Descrição" className="sm:col-span-2"><textarea {...field('description')} rows={3} maxLength={8000} /></Field>
          <div className="space-y-2 sm:col-span-2">
            <p className="text-sm font-semibold text-slate-800">Foto de capa</p>
            {previewCover && form.coverUrl === previewCover && (
              <img src={previewCover} alt="Foto de capa do evento" referrerPolicy="no-referrer"
                className="aspect-video w-full max-w-sm rounded-lg border border-slate-200 object-cover" />
            )}
            <ImageUpload label="Enviar foto de capa" disabled={busy || uploading} onSelect={uploadCover} describedBy={statusId + '-cover'} />
            <p id={statusId + '-cover'} className="text-sm text-slate-600">JPEG, PNG ou WebP, até 8 MB.</p>
            {uploading && <p role="status" className="text-sm text-slate-600">Enviando foto…</p>}
            {coverError && <ArticleAlert>{coverError}</ArticleAlert>}
            <Field label="URL HTTPS da capa"><input {...field('coverUrl')} type="url" maxLength={2048} onChange={input => {
              setCoverError('');
              setField('coverUrl', input.target.value);
            }} /></Field>
          </div>
          <Field label="Público do evento"><input {...field('suitableAudience')} maxLength={800} /></Field>
          <Field label="Local"><input {...field('venueName')} maxLength={180} /></Field>
          <Field label="Endereço"><input {...field('venueAddress')} maxLength={400} /></Field>
        </div>

        <div className="space-y-2">
          <Field label="Código promocional">
            <input className={fieldClass} value={promoCode} maxLength={48} autoComplete="off" spellCheck={false}
              disabled={removePromoCode} aria-describedby={statusId + '-promo'}
              placeholder={event?.promoCodeConfigured ? 'Digite um novo código para substituir o atual' : undefined}
              onChange={input => setPromoCode(input.target.value)} />
          </Field>
          <p id={statusId + '-promo'} className="text-sm text-slate-600">
            Aprova a inscrição após a confirmação do e-mail, se houver vaga. Use de 4 a 48 letras, números, hífens ou sublinhados.
          </p>
          {event?.promoCodeConfigured && (
            <label className="flex items-center gap-2 text-sm font-semibold text-slate-800">
              <input type="checkbox" className="size-4 accent-blue-700" checked={removePromoCode}
                onChange={input => setRemovePromoCode(input.target.checked)} />
              Remover código ativo
            </label>
          )}
        </div>

        <fieldset className="grid gap-4 sm:grid-cols-2" aria-describedby={statusId + '-timezone'}>
          <legend className="mb-1 text-base font-semibold text-slate-900">Datas e vagas</legend>
          <p id={statusId + '-timezone'} className="text-sm text-slate-600 sm:col-span-2">Horário de São Paulo. Lembrete às 10h da véspera.</p>
          <Field label="Início"><input {...field('startsAt')} type="datetime-local" /></Field>
          <Field label="Término"><input {...field('endsAt')} type="datetime-local" /></Field>
          <Field label="Prazo de inscrição"><input {...field('registrationDeadline')} type="datetime-local" /></Field>
          <Field label="Limite de vagas"><input {...field('capacity')} type="number" min="1" max="100000" step="1" /></Field>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="mb-2 text-base font-semibold text-slate-900">Programação</legend>
          {form.program.map((item, index) => (
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 border-b border-slate-100 pb-3 sm:grid-cols-[7.5rem_minmax(0,1fr)_auto]" key={index}>
              <Field label={'Horário ' + (index + 1)}>
                <input className={fieldClass} required type="time" value={item.time} onChange={input => replaceProgramItem(index, 'time', input.target.value)} />
              </Field>
              <Field label={'Atividade ' + (index + 1)} className="col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto">
                <input className={fieldClass} required value={item.title} maxLength={200} onChange={input => replaceProgramItem(index, 'title', input.target.value)} />
              </Field>
              <button type="button" className={secondaryButton + ' self-end'} aria-label={'Remover atividade ' + (index + 1)}
                disabled={form.program.length === 1} onClick={() => setField('program', form.program.filter((_, current) => current !== index))}>
                <Trash2 size={16} aria-hidden="true" />
              </button>
            </div>
          ))}
          <button type="button" className={secondaryButton} disabled={form.program.length >= 60}
            onClick={() => setField('program', [...form.program, blankProgram])}>
            <Plus size={16} aria-hidden="true" /> Adicionar atividade
          </button>
        </fieldset>

        <fieldset className="space-y-3" disabled={donationLocked}>
          <legend className="mb-2 text-base font-semibold text-slate-900">Doação na entrada</legend>
          <label className="flex items-center gap-2 text-sm font-semibold text-slate-800">
            <input type="checkbox" className="size-4 accent-blue-700" checked={form.requiresDonation}
              onChange={input => setField('requiresDonation', input.target.checked)} />
            Exigir doação por pessoa
          </label>
          {form.requiresDonation && (
            <>
              <p className="text-sm text-slate-600">Alimentos não perecíveis, exceto sal e açúcar, entregues na entrada.</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Quantidade por pessoa"><input {...field('donationAmount')} inputMode={form.donationUnit === 'kg' ? 'decimal' : 'numeric'} maxLength={9} /></Field>
                <Field label="Unidade">
                  <select {...field('donationUnit')}><option value="kg">kg</option><option value="item">Itens</option></select>
                </Field>
              </div>
            </>
          )}
          {donationLocked && <p className="text-sm text-slate-600">A condição de doação foi fixada com a primeira aprovação.</p>}
        </fieldset>
      </fieldset>

      <div id={statusId}>
        {(invalid || error) && <ArticleAlert>{invalid || error}</ArticleAlert>}
        {notice && <p role="status" className="text-sm font-medium text-emerald-800">{notice}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={published ? primaryButton : secondaryButton} type="submit" name="action" value="save" disabled={busy || uploading}>
          {published ? 'Salvar evento' : 'Salvar rascunho'}
        </button>
        {!published && <button className={primaryButton} type="submit" name="action" value="publish" disabled={busy || uploading}>Publicar evento</button>}
      </div>
      {busy && <p className="text-sm text-slate-600" role="status">Salvando evento…</p>}
    </form>
  );
}
