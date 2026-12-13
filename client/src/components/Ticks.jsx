import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, Check, CheckCheck, Clock } from 'lucide-react';
import { formatDateTime, getWhatsAppLatest, useLiveData, useWhatsAppEvents } from '../lib.js';
import '../ticks.css';

/**
 * WhatsApp delivery state of a logged message:
 *   ✓        delivered to the customer's phone
 *   ✓✓ blue  read by the customer
 *   clock    sent, not delivered yet
 *   !        failed
 * Renders nothing for messages WhatsApp does not report on (opened in WhatsApp Web, other channels).
 */
export function hasDelivery(entry) {
  return entry?.channel === 'WhatsApp' && Boolean(entry.deliveryStatus);
}

const STATES = {
  read: { Icon: CheckCheck, label: 'Read', hint: (e) => `Read ${formatDateTime(e.readAt)}` },
  delivered: { Icon: Check, label: 'Delivered', hint: (e) => `Delivered ${formatDateTime(e.deliveredAt)}. Not read yet` },
  sent: { Icon: Clock, label: 'Sent', hint: (e) => `Sent ${formatDateTime(e.sentAt)}. Waiting for it to reach the phone` },
  failed: { Icon: CircleAlert, label: 'Failed', hint: (e) => e.deliveryError || 'WhatsApp could not deliver this message' },
};

export function TickIcon({ status }) {
  const { Icon } = STATES[status];
  return <Icon size={status === 'read' ? 17 : 15} strokeWidth={2.4} aria-hidden="true" />;
}

/** `compact`: the ticks only (the word is still read out by screen readers and shown on hover). */
export default function DeliveryTicks({ entry, compact = false }) {
  const state = hasDelivery(entry) ? STATES[entry.deliveryStatus] : null;
  if (!state) return null;
  const text = state.hint(entry);
  return (
    <span className={`dtick ${entry.deliveryStatus}${compact ? ' compact' : ''}`} title={`${state.label}: ${text}`} role={compact ? 'status' : undefined}>
      <TickIcon status={entry.deliveryStatus} />
      <span className={compact ? 'dtick-sr' : undefined}>{state.label}</span>
    </span>
  );
}

/**
 * Ticks of the newest WhatsApp message sent from each row, kept current as WhatsApp reports.
 * Returns `(kind, party, ref) => entry | null`; `ref` is the same bill ref the send pop-up logs.
 */
export function useWhatsAppTicks() {
  const { data, reload } = useLiveData(getWhatsAppLatest);
  useWhatsAppEvents(reload);
  return useMemo(() => {
    const map = new Map((data?.messages ?? []).map((m) => [`${m.kind}|${m.party}|${m.billRef}`, m]));
    return (kind, party, ref = '') => map.get(`${kind}|${party}|${ref}`) ?? null;
  }, [data]);
}

const KIND_NOUN = { reminder: 'payment reminder', invoice: 'invoice', receipt: 'receipt', ledger: 'ledger statement' };

/**
 * Pop-up notification when WhatsApp reports that a message was delivered, read or failed.
 * Lives in the app shell so it shows on every page.
 */
export function DeliveryNotifier() {
  const [note, setNote] = useState(null);
  const timer = useRef(null);

  useWhatsAppEvents(({ id, party, kind, status, error }) => {
    if (!['delivered', 'read', 'failed'].includes(status)) return;
    const noun = KIND_NOUN[kind] ?? 'message';
    const text =
      status === 'read'
        ? `${party} read your ${noun}`
        : status === 'delivered'
          ? `Your ${noun} reached ${party}`
          : `Your ${noun} to ${party} could not be delivered${error ? `: ${error}` : ''}`;
    clearTimeout(timer.current);
    setNote({ key: `${id}-${status}`, status, text });
    timer.current = setTimeout(() => setNote(null), 5000);
  });
  useEffect(() => () => clearTimeout(timer.current), []);

  if (!note) return null;
  return (
    <div className={`toast wa-notice ${note.status}`} role="status" key={note.key}>
      <TickIcon status={note.status} /> {note.text}
    </div>
  );
}
