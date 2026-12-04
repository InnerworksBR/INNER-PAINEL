import api from './api';

export const EVENTS_ADMIN_PATH = '/admin/eventos';

function eventPath(eventId) {
  return eventId ? '/admin/events/' + encodeURIComponent(eventId) : '/admin/events';
}

export const eventsApi = {
  list: (eventId, { signal } = {}) => api.get(eventPath(eventId), { signal }).then(response => response.data.events),
  get: (eventId, { signal } = {}) => api.get(eventPath(eventId), { signal }).then(response => response.data),
  create: event => api.post(eventPath(), event).then(response => response.data),
  update: (eventId, event) => api.patch(eventPath(eventId), event).then(response => response.data),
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
