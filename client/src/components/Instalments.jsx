import { formatAmount } from '../lib.js';

/**
 * "paid 2,50,000 in 3 payments" under the balance of an invoice that is being paid in parts (nothing for an invoice
 * nobody has paid yet). `invoice` is a row of GET /api/invoices.
 */
export default function Instalments({ invoice }) {
  if (!(invoice.paid > 0)) return null;
  const count = invoice.payments.length;
  const waiting = invoice.waiting > 0 ? `, ${formatAmount(invoice.waiting)} waiting for TallyPrime` : '';
  return (
    <small className="inst-note" title={`${formatAmount(invoice.paid)} of ${formatAmount(invoice.amount)} has been received`}>
      {invoice.balance > 0 ? 'paid ' : 'received '}
      {formatAmount(invoice.paid)}
      {count > 0 ? ` in ${count} payment${count === 1 ? '' : 's'}` : ''}
      {waiting}
    </small>
  );
}
