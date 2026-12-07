import api from './api';

export const EVENTS_ADMIN_PATH = '/admin/eventos';
export const EVENTS_EMAIL_PATH = EVENTS_ADMIN_PATH + '/email';
const EMAIL_API = '/admin/events/email';

function eventPath(eventId) {
  return eventId ? '/admin/events/' + encodeURIComponent(eventId) : '/admin/events';
}

export const eventsApi = {
  emailSettings: (_id, { signal } = {}) => api.get(EMAIL_API, { signal }).then(response => response.data),
  connectEmail: (mailbox, username) => api.post(EMAIL_API + '/microsoft/start', { mailbox, username }).then(response => response.data),
  finishEmail: (code, state) => api.post(EMAIL_API + '/microsoft/finish', { code, state }),
  disconnectEmail: () => api.delete(EMAIL_API + '/microsoft'),
  list: (eventId, { signal } = {}) => api.get(eventPath(eventId), { signal }).then(response => response.data.events),
  get: (eventId, { signal } = {}) => api.get(eventPath(eventId), { signal }).then(response => response.data),
  create: event => api.post(eventPath(), event).then(response => response.data),
  update: (eventId, event) => api.patch(eventPath(eventId), event).then(response => response.data),
  remove: eventId => api.delete(eventPath(eventId)),
  shareQr: (id, { signal } = {}) =>
    api.get(eventPath(id) + '/share-qr', { signal, responseType: 'blob' }).then(response => response.data),
  promoCodes: (id, { signal } = {}) =>
    api.get(eventPath(id) + '/promo-codes', { signal }).then(response => response.data.promoCodes),
  createPromoCode: (id, code) => api.post(eventPath(id) + '/promo-codes', code).then(response => response.data),
  revokePromoCode: (id, codeId) => api.delete(eventPath(id) + '/promo-codes/' + encodeURIComponent(codeId)),
  uploadCover: async file => {
    const form = new FormData();
    form.append('file', file);
    const { data } = await api.post(eventPath() + '/cover', form);
    return data.coverUrl;
  },
  publish: eventId => api.post(eventPath(eventId) + '/publish').then(response => response.data),
  registrations: (eventId, { signal, params }) => api.get(eventPath(eventId) + '/registrations', { signal, params }).then(response => response.data),
  exportRegistrations: (eventId, params) => api.get(eventPath(eventId) + '/registrations.csv', { params, responseType: 'blob' }).then(response => response.data),
  summary: (eventId, { signal } = {}) => api.get(eventPath(eventId) + '/summary', { signal }).then(response => response.data),
  decide: (eventId, registrationId, decision) => api.post(
    eventPath(eventId) + '/registrations/' + encodeURIComponent(registrationId) + '/decision', { decision },
  ).then(response => response.data),
  resend: (eventId, registrationId, requestId) => api.post(
    eventPath(eventId) + '/registrations/' + encodeURIComponent(registrationId) + '/resend-ticket', { requestId },
  ).then(response => response.data),
  lookup: (eventId, credentials) => api.post(eventPath(eventId) + '/check-in/lookup', credentials).then(response => response.data),
  checkIn: (eventId, registrationId, donationReceived) => api.post(
    eventPath(eventId) + '/check-in', { registrationId, donationReceived },
  ).then(response => response.data),
};
