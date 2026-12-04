import QRCode from 'qrcode';
import { createEventToken } from './events-tokens';

export function eventQrPng(key: string, eventId: string, ticketId: string) {
  const token = createEventToken(key, 'check-in', eventId, ticketId);
  return QRCode.toBuffer(token, { width: 360, margin: 4, errorCorrectionLevel: 'M', type: 'png' });
}
