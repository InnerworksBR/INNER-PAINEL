import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '../../../services/api';
import { EventDetail, EventsAdmin } from './EventosAdmin';
import CheckInEvento from './CheckInEvento';
import EventEmailSettings from './EventEmailSettings';

vi.mock('../../../services/api', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
const cameraDecoder = vi.hoisted(() => vi.fn());
vi.mock('jsqr', () => ({ default: cameraDecoder }));

const eventsPath = '/admin/events';
const event = {
  id: 'spring', slug: 'encontro-inner', title: 'Encontro Inner', description: 'Tecnologia para negócios',
  coverUrl: 'https://innerworks.test/capa.jpg', startsAt: '2027-01-17T17:00:00.000Z',
  endsAt: '2027-01-17T20:30:00.000Z', registrationDeadline: '2027-01-15T20:00:00.000Z',
  venueName: 'Auditório', venueAddress: 'Rua das Flores, 100', capacity: 30,
  suitableAudience: 'Gestores de pequenas empresas', program: [{ time: '14:00', title: 'Abertura' }],
  donation: { amount: '2.5', unit: 'kg' }, status: 'draft', publicUrl: null, publishedAt: null,
};
const published = {
  ...event, status: 'published', publicUrl: 'https://innerworks.test/eventos/encontro-inner',
  publishedAt: '2027-01-01T17:00:00Z',
};
const applicant = {
  id: 'p1', fullName: 'Ana Torres', email: 'ana@empresa.test', phone: '11999998888', company: 'Empresa LTDA',
  jobTitle: 'Sócia', source: 'linkedin', marketingOptIn: false, status: 'pending_review',
  createdAt: '2027-01-02T12:01:00Z', verifiedAt: '2027-01-02T12:02:00Z', decidedAt: null,
  checkedInAt: null, donationReceived: false, emailDeliveries: [],
};
const eventPath = eventsPath + '/' + event.id;
const summary = { requests: 1, approved: 0, present: 0, donations: 0, bySource: [
  { source: 'linkedin', requests: 1, approved: 0, present: 0 },
] };

function open(path) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/eventos" element={<EventsAdmin />} />
        <Route path="/admin/eventos/email" element={<EventEmailSettings />} />
        <Route path="/admin/eventos/:eventId" element={<EventDetail />} />
        <Route path="/admin/eventos/:eventId/check-in" element={<CheckInEvento />} />
      </Routes>
    </MemoryRouter>,
  );
}

function setupGet({ record = event, registrations = [applicant], promoCodes = [] } = {}) {
  api.get.mockImplementation(async (path) => {
    if (path === eventsPath) return { data: { events: [record] } };
    if (path === eventPath) return { data: record };
    if (path === eventPath + '/promo-codes') return { data: { promoCodes } };
    if (path === eventPath + '/share-qr') return { data: new Blob(['fixture'], { type: 'image/png' }) };
    if (path === eventPath + '/summary') return { data: summary };
    if (path === eventPath + '/registrations') return { data: { registrations, page: 1, pageSize: 25, total: registrations.length } };
    if (path === eventPath + '/registrations.csv') return { data: new Blob(['Evento,Inscrito']) };
    throw new Error('Consulta inesperada ' + path);
  });
}

beforeEach(() => vi.resetAllMocks());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Eventos no painel', () => {
  it('exibe o evento cadastrado e abre a edição pelo link de gestão', async () => {
    setupGet();
    open('/admin/eventos');
    const link = await screen.findByRole('link', { name: 'Encontro Inner' });
    expect(link).toHaveAttribute('href', '/admin/eventos/spring');
    fireEvent.click(link);
    expect(await screen.findByRole('heading', { name: 'Encontro Inner' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('2027-01-17T14:00')).toBeInTheDocument();
  });

  it('abre a configuração de capa pelas ações na lista de eventos publicados', async () => {
    setupGet({ record: published });
    open('/admin/eventos');
    const table = await screen.findByRole('table', { name: 'Eventos cadastrados' });
    expect(within(table).getByRole('columnheader', { name: 'Ações' })).toBeInTheDocument();
    const row = within(table).getByRole('row', { name: /Encontro Inner/ });
    fireEvent.click(within(row).getByRole('link', { name: 'Editar capa de Encontro Inner' }));
    expect(await screen.findByLabelText('Enviar foto de capa')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Configuração', pressed: true })).toBeInTheDocument();
  });

  it('remove somente o evento selecionado pela coluna de ações após confirmar', async () => {
    const another = { ...published, id: 'summer', title: 'Segundo evento' };
    setupGet({ record: published });
    api.get.mockResolvedValueOnce({ data: { events: [published, another] } });
    api.delete.mockResolvedValue({ status: 204 });
    open('/admin/eventos');
    const remove = await screen.findByRole('button', { name: 'Excluir Encontro Inner' });
    fireEvent.click(remove);
    const dialog = screen.getByRole('dialog', { name: 'Excluir evento' });
    expect(dialog).toHaveTextContent('Encontro Inner');
    expect(api.delete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar exclusão' }));
    expect(await screen.findByText('Evento excluído.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Encontro Inner', exact: true })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Segundo evento', exact: true })).toBeInTheDocument();
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(eventPath);
  });

  it('abre a edição de capa a partir da aba de inscrições', async () => {
    setupGet({ record: published });
    open('/admin/eventos/spring');
    await screen.findByRole('columnheader', { name: 'Ações da inscrição' });
    fireEvent.click(screen.getByRole('button', { name: 'Editar capa' }));
    expect(await screen.findByLabelText('Enviar foto de capa')).toBeEnabled();
  });

  it('exclui o evento publicado após confirmar e volta à lista atualizada', async () => {
    setupGet({ record: published });
    api.delete.mockResolvedValue({ status: 204 });
    open('/admin/eventos/spring');
    fireEvent.click(await screen.findByRole('button', { name: 'Excluir evento' }));
    const dialog = screen.getByRole('dialog', { name: 'Excluir evento' });
    expect(dialog).toHaveTextContent('Encontro Inner');
    expect(dialog).toHaveTextContent(/inscrições e registros de entrada/);
    expect(api.delete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Excluir evento' }));
    api.get.mockResolvedValueOnce({ data: { events: [] } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }));
    expect(await screen.findByText('Nenhum evento cadastrado.')).toBeInTheDocument();
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(eventPath);
  });

  it('mantém o evento aberto e informa o erro quando a exclusão falha', async () => {
    setupGet();
    api.delete.mockRejectedValue({ response: { data: { error: 'Serviço temporariamente indisponível.' } } });
    open('/admin/eventos/spring');
    fireEvent.click(await screen.findByRole('button', { name: 'Excluir evento' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }));
    const dialog = screen.getByRole('dialog', { name: 'Excluir evento' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Serviço temporariamente indisponível.');
    expect(screen.getByRole('heading', { name: 'Encontro Inner' })).toBeInTheDocument();
  });

  it('envia um arquivo de capa no cadastro e salva a URL devolvida pelo upload', async () => {
    const coverUrl = 'https://storage.test/event-covers/capa.webp';
    setupGet({ record: { ...event, coverUrl } });
    api.post.mockResolvedValueOnce({ data: { coverUrl } }).mockResolvedValueOnce({ data: { ...event, coverUrl } });
    open('/admin/eventos/novo');
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: event.title } });
    const file = new File(['foto'], 'capa.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Enviar foto de capa'), { target: { files: [file] } });
    expect(await screen.findByRole('img', { name: 'Foto de capa do evento' })).toHaveAttribute('src', coverUrl);
    expect(api.post.mock.calls[0][0]).toBe(eventsPath + '/cover');
    expect(api.post.mock.calls[0][1].get('file')).toEqual(file);
    fireEvent.click(screen.getByRole('button', { name: 'Salvar rascunho' }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith(eventsPath, expect.objectContaining({ coverUrl })));
  });

  it('preserva a capa atual se o envio da nova foto falhar', async () => {
    setupGet();
    api.post.mockRejectedValueOnce({ response: { data: { error: 'Envie uma imagem de até 8 MB.' } } });
    open('/admin/eventos/spring');
    const picker = await screen.findByLabelText('Enviar foto de capa');
    fireEvent.change(picker, { target: { files: [new File(['foto'], 'capa.png', { type: 'image/png' })] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Envie uma imagem de até 8 MB.');
    expect(screen.getByLabelText('URL HTTPS da capa')).toHaveValue(event.coverUrl);
    expect(picker).toBeEnabled();
  });

  it('abre as configurações de e-mail com uma conexão Microsoft própria dos Eventos', async () => {
    setupGet();
    api.get.mockResolvedValueOnce({ data: { events: [event] } }).mockResolvedValueOnce({
      data: { configured: true, connected: false, mode: 'microsoft', mailbox: null, username: null },
    });
    open('/admin/eventos');
    fireEvent.click(await screen.findByRole('link', { name: 'Configurações de e-mail' }));
    expect(await screen.findByRole('button', { name: 'Conectar Microsoft' })).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail da caixa remetente')).toBeRequired();
    expect(screen.getByLabelText(/Conta Microsoft para autenticação/)).not.toBeRequired();
  });

  it('finaliza o retorno da Microsoft no fluxo de Eventos uma só vez e exibe a caixa', async () => {
    const pending = { configured: true, connected: false, mode: 'microsoft', mailbox: null, username: null };
    api.get.mockResolvedValueOnce({ data: pending }).mockResolvedValue({
      data: { ...pending, connected: true, mailbox: 'eventos@empresa.test', username: 'operador@empresa.test' },
    });
    api.post.mockResolvedValue({ data: {} });
    open('/admin/eventos/email?code=login-code&state=login-state');
    expect(await screen.findByText('eventos@empresa.test')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Desconectar Microsoft' })).toBeEnabled();
    expect(api.post).toHaveBeenCalledExactlyOnceWith(eventsPath + '/email/microsoft/finish', { code: 'login-code', state: 'login-state' });
  });

  it('salva a quantidade configurada como decimal e publica o rascunho', async () => {
    setupGet();
    api.patch.mockResolvedValueOnce({ data: { ...event, donation: { amount: '3.5', unit: 'kg' } } });
    api.post.mockResolvedValueOnce({ data: { ...published, donation: { amount: '3.5', unit: 'kg' } } });
    open('/admin/eventos/spring');
    fireEvent.change(await screen.findByLabelText('Quantidade por pessoa'), { target: { value: '3,5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publicar evento' }));
    expect(await screen.findByRole('link', { name: 'Abrir página pública' })).toHaveAttribute('href', published.publicUrl);
    expect(api.patch).toHaveBeenCalledWith(eventPath, expect.objectContaining({
      donation: { amount: '3.5', unit: 'kg' }, startsAt: '2027-01-17T17:00:00.000Z',
    }));
    expect(api.post).toHaveBeenCalledWith(eventPath + '/publish');
  });

  it('cria um segundo código e revoga apenas o código escolhido', async () => {
    const first = { id: 'first', label: 'Parceiros', code_hint: '•••026', revoked_at: null };
    const second = { id: 'second', label: 'Equipe', code_hint: '•••027', revoked_at: null };
    setupGet({ promoCodes: [first] });
    api.post.mockResolvedValueOnce({ data: second });
    api.delete.mockResolvedValueOnce({ status: 204 });
    open('/admin/eventos/spring');

    const code = await screen.findByLabelText('Novo código promocional');
    fireEvent.change(code, { target: { value: 'VIP-2027' } });
    fireEvent.change(screen.getByLabelText('Nome de referência (opcional)'), { target: { value: 'Equipe' } });
    fireEvent.click(screen.getByRole('button', { name: 'Criar código' }));
    expect(await screen.findByRole('button', { name: 'Revogar código Equipe •••027' })).toBeInTheDocument();
    expect(api.post).toHaveBeenLastCalledWith(eventPath + '/promo-codes', { code: 'VIP-2027', label: 'Equipe' });
    fireEvent.click(screen.getByRole('button', { name: 'Revogar código Parceiros •••026' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Revogar código' })).getByRole('button', { name: 'Confirmar revogação' }));
    expect(await screen.findByText('Revogado')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revogar código Equipe •••027' })).toBeInTheDocument();
    expect(api.delete).toHaveBeenCalledWith(eventPath + '/promo-codes/first');
  });

  it('altera o endereço publicado e compartilha o endereço salvo em QR Code', async () => {
    setupGet({ record: published });
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:event-qr'), revokeObjectURL: vi.fn(),
    }));
    const newUrl = 'https://innerworks.test/eventos/endereco-personalizado';
    api.patch.mockResolvedValueOnce({ data: { ...published, slug: 'endereco-personalizado', publicUrl: newUrl } });
    open('/admin/eventos/spring?aba=configuracao');

    const slug = await screen.findByLabelText('Identificador no site');
    expect(slug).not.toHaveAttribute('readonly');
    expect(screen.getByText(/1600 × 900 px/)).toBeInTheDocument();
    fireEvent.change(slug, { target: { value: 'endereco-personalizado' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar evento' }));
    await waitFor(() => expect(screen.getByRole('link', { name: 'Abrir página pública' })).toHaveAttribute('href', newUrl));

    fireEvent.click(screen.getByRole('button', { name: 'Compartilhar evento' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Compartilhar evento' }));
    expect(dialog.getByLabelText('Link do evento')).toHaveValue(newUrl);
    const download = await dialog.findByRole('link', { name: 'Baixar QR Code' });
    expect(download).toHaveAttribute('href', 'blob:event-qr');
    expect(download).toHaveAttribute('download', 'endereco-personalizado-qr.png');
    fireEvent.click(dialog.getByRole('button', { name: 'Fechar' }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:event-qr');
  });

  it('identifica inscrições aprovadas por código na lista administrativa', async () => {
    setupGet({ record: published, registrations: [{ ...applicant, status: 'approved', approvedAutomatically: true }] });
    open('/admin/eventos/spring');
    expect(await screen.findByText('Aprovada via código')).toBeInTheDocument();
  });

  it('salva um rascunho com título e identificador, sem converter ausência de capacidade em zero', async () => {
    const draft = {
      ...event, slug: 'pme-em-foco', title: 'PME em foco', startsAt: null, endsAt: null,
      registrationDeadline: null, capacity: null, donation: null, program: [],
    };
    setupGet({ record: draft });
    api.post.mockResolvedValueOnce({ data: draft });
    open('/admin/eventos/novo');
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: draft.title } });
    expect(screen.getByLabelText('Identificador no site')).toHaveValue(draft.slug);
    fireEvent.click(screen.getByRole('button', { name: 'Salvar rascunho' }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(eventPath, { signal: expect.any(AbortSignal) }));
    expect(await screen.findByRole('heading', { name: draft.title })).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledExactlyOnceWith(eventsPath, expect.objectContaining({
      title: draft.title, slug: draft.slug, startsAt: null, endsAt: null, registrationDeadline: null,
      capacity: null, donation: null, program: [],
    }));
  });

  it('aprova um e-mail verificado e deixa o pedido pendente quando a última vaga foi preenchida', async () => {
    setupGet({ record: published, registrations: [
      applicant,
      { ...applicant, id: 'p2', fullName: 'João Silva', email: 'joao@empresa.test' },
      { ...applicant, id: 'p3', fullName: 'Carla Ribeiro', status: 'pending_email', verifiedAt: null },
    ] });
    api.post.mockResolvedValueOnce({ data: { status: 'approved' } })
      .mockRejectedValueOnce({ response: { status: 409, data: { error: 'Vagas esgotadas.' } } });
    open('/admin/eventos/spring');
    const ana = await screen.findByRole('row', { name: /Ana Torres/ });
    const carla = screen.getByRole('row', { name: /Carla Ribeiro/ });
    expect(within(carla).queryByRole('button', { name: 'Aprovar' })).not.toBeInTheDocument();
    expect(within(carla).getByText('Nenhuma ação disponível')).toBeInTheDocument();
    fireEvent.click(within(ana).getByRole('button', { name: 'Aprovar' }));
    expect(await within(ana).findByText('Aprovada')).toBeInTheDocument();
    const joao = screen.getByRole('row', { name: /João Silva/ });
    fireEvent.click(within(joao).getByRole('button', { name: 'Aprovar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Vagas esgotadas.');
    expect(within(joao).getByText('Em análise')).toBeInTheDocument();
  });

  it('exporta pelo cliente autenticado apenas com os filtros aplicados e sem paginação', async () => {
    setupGet({ record: published });
    class DownloadUrl extends URL {
      static createObjectURL() { return 'blob:download-test'; }
      static revokeObjectURL() {}
    }
    vi.stubGlobal('URL', DownloadUrl);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      expect(this.download).toBe('encontro-inner-inscricoes.csv');
    });
    open('/admin/eventos/spring');
    await screen.findByRole('row', { name: /Ana Torres/ });
    fireEvent.change(screen.getByLabelText('Buscar inscrição'), { target: { value: '  Ana  ' } });
    fireEvent.change(screen.getByLabelText('Situação'), { target: { value: 'pending_review' } });
    fireEvent.change(screen.getByLabelText('Origem'), { target: { value: 'linkedin' } });
    fireEvent.change(screen.getByLabelText('Receber novidades'), { target: { value: 'false' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar filtros' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exportar CSV' }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    const filters = { status: 'pending_review', query: 'Ana', source: 'linkedin', marketingOptIn: 'false' };
    expect(api.get).toHaveBeenCalledWith(eventPath + '/registrations', {
      params: { ...filters, page: 1, pageSize: 25 },
      signal: expect.any(AbortSignal),
    });
    expect(api.get).toHaveBeenCalledWith(eventPath + '/registrations.csv', { params: filters, responseType: 'blob' });
  });

  it('recusa uma solicitação somente depois que o operador confirma a decisão', async () => {
    setupGet({ record: published });
    api.post.mockResolvedValueOnce({ data: { status: 'rejected' } });
    open('/admin/eventos/spring');
    const row = await screen.findByRole('row', { name: /Ana Torres/ });
    fireEvent.click(within(row).getByRole('button', { name: 'Recusar' }));
    const dialog = screen.getByRole('dialog', { name: 'Recusar inscrição' });
    expect(dialog).toHaveTextContent(applicant.fullName);
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar recusa' }));
    expect(await within(row).findByText('Recusada')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledExactlyOnceWith(eventPath + '/registrations/p1/decision', { decision: 'reject' });
  });
});

describe('Recepção de Eventos', () => {
  it('confere a doação antes de enviar a entrada e mostra a confirmação', async () => {
    setupGet({ record: published });
    api.post.mockResolvedValueOnce({
      data: { donation: event.donation, participants: [{ id: applicant.id, fullName: applicant.fullName,
        company: applicant.company, checkedInAt: null, donationReceived: false }] },
    }).mockResolvedValueOnce({
      data: { outcome: 'recorded', checkedInAt: '2027-01-17T16:50:00Z', donationReceived: true },
    });
    open('/admin/eventos/spring/check-in');
    fireEvent.change(await screen.findByLabelText('Nome ou e-mail'), { target: { value: 'Ana Torres' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar participante' }));
    expect(await screen.findByText('Ana Torres')).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'Confirmar entrada' });
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Doação recebida' }));
    fireEvent.click(confirm);
    expect((await screen.findAllByText(/Entrada confirmada/)).length).toBeGreaterThan(0);
    expect(api.post).toHaveBeenLastCalledWith(eventPath + '/check-in', {
      registrationId: applicant.id, donationReceived: true,
    });
  });

  it('identifica a entrada já registrada e deixa a busca disponível', async () => {
    setupGet({ record: published });
    api.post.mockResolvedValueOnce({ data: {
      donation: event.donation, participants: [{ id: applicant.id, fullName: applicant.fullName,
        company: applicant.company, checkedInAt: '2027-01-17T16:50:00Z', donationReceived: true }],
    } });
    open('/admin/eventos/spring/check-in');
    fireEvent.change(await screen.findByLabelText('Nome ou e-mail'), { target: { value: applicant.email } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar participante' }));
    expect(await screen.findByText(/Entrada já registrada/)).toHaveTextContent('13:50');
    expect(screen.queryByRole('button', { name: 'Confirmar entrada' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buscar participante' })).toBeEnabled();
  });

  it('envia cada leitura do QR uma vez e fecha a câmera antes da conferência de entrada', async () => {
    setupGet({ record: published });
    vi.stubGlobal('isSecureContext', true);
    const stopTrack = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] });
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia } });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(2);
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(64);
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(64);
    const rgba = new Uint8ClampedArray(64 * 64 * 4);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(), getImageData: () => ({ data: rgba }),
    });
    cameraDecoder.mockReturnValue({ data: 'ticket-credential' });
    api.post.mockResolvedValueOnce({ data: {
      donation: event.donation, participants: [{
        id: applicant.id, fullName: applicant.fullName, company: applicant.company, checkedInAt: null,
      }],
    } });
    open('/admin/eventos/spring/check-in');
    fireEvent.click(await screen.findByRole('button', { name: 'Ler QR Code' }));
    expect(await screen.findByText('Ana Torres')).toBeInTheDocument();
    expect(cameraDecoder).toHaveBeenCalledExactlyOnceWith(rgba, 64, 64, { inversionAttempts: 'dontInvert' });
    expect(api.post).toHaveBeenCalledExactlyOnceWith(eventPath + '/check-in/lookup', { qrToken: 'ticket-credential' });
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText('Prévia da câmera para ler o QR Code')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirmar entrada' })).toBeDisabled();
  });
});
