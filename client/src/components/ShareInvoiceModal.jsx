// "Share Invoice": the invoice as a PDF, with WhatsApp, SMS, email and share under it.

import { useCallback, useEffect, useId, useState } from 'react';
import { Loader2, Mail, MessageCircleMore, Share2 } from 'lucide-react';
import { formatMoney2, formatTallyDay, getCompanyProfile, getCustomerProfile, getInvoicePayments, getStatus, sendReminder } from '../lib.js';
import { buildInvoicePdf } from '../entries/invoicePdf.js';
import { ContactsModal, Modal, ModalHeader, pdfName, SendMessageModal } from './SendModals.jsx';
import { WhatsAppIcon } from './ui.jsx';
import '../share.css';

export default function ShareInvoiceModal({ entry, onClose, notify }) {
  const uid = useId();
  const [pdf, setPdf] = useState(null); // { url, blob, name, company, pay }
  const [error, setError] = useState('');
  const [sending, setSending] = useState(null); // 'WhatsApp' | 'SMS' | 'contacts'
  const [back, setBack] = useState(null);

  useEffect(() => {
    let alive = true;
    let url = '';
    (async () => {
      const [{ jsPDF }, business, status, pay] = await Promise.all([
        import('jspdf'),
        getCompanyProfile().catch(() => ({})),
        getStatus().catch(() => ({})),
        getInvoicePayments(entry.number), // what has been paid against it so far: the copy shows the latest balance
      ]);
      // The seller is the business details; until those are filled in, the company name in TallyPrime.
      const company = { ...business, name: business.name || status.company || '' };
      const blob = buildInvoicePdf(jsPDF, entry, company, pay).output('blob');
      if (!alive) return;
      url = URL.createObjectURL(blob);
      setPdf({ url, blob, company: company.name, pay, name: pdfName(entry.party, entry.number || entry.date) });
    })().catch((err) => alive && setError(err.message));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [entry]);

  const closeSender = useCallback(() => setSending(null), []);
  const closeContacts = useCallback(() => setSending(back), [back]);

  function download() {
    const link = document.createElement('a');
    link.href = pdf.url;
    link.download = pdf.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  const message = () =>
    [
      'Hi',
      'Please find the invoice attached.',
      ...(entry.number ? [`Invoice number: ${entry.number}`] : []),
      `Amount: Rs. ${formatMoney2(entry.amount)}`,
      ...(pdf?.pay?.paid > 0 ? [`Received so far: Rs. ${formatMoney2(pdf.pay.paid)}`, `Balance due: Rs. ${formatMoney2(Math.max(0, pdf.pay.balance))}`] : []),
      `Date: ${formatTallyDay(entry.date)}`,
      '',
      'Accounts Department',
      pdf?.company ?? '',
    ].join('\n');

  // A web link cannot carry a file, so the PDF is saved for the user to attach.
  function whatsapp() {
    download();
    notify('Invoice PDF saved to Downloads. Attach it to the message.');
    setSending('WhatsApp');
  }

  async function email() {
    const profile = await getCustomerProfile(entry.party).catch(() => null);
    const to = [...(profile?.contacts ?? [])].sort((a, b) => Number(b.primary) - Number(a.primary)).find((c) => c.email)?.email ?? '';
    download();
    const subject = `Invoice${entry.number ? ` ${entry.number}` : ''}${pdf.company ? ` from ${pdf.company}` : ''}`;
    window.location.href = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message())}`;
    notify(`Invoice PDF saved to Downloads. Attach it to the email${to ? ` to ${to}` : ''}.`);
    if (to) sendReminder({ party: entry.party, billRef: entry.number, amount: entry.amount, channel: 'Email', kind: 'invoice', to: [to], message: message() }).catch(() => {});
  }

  async function share() {
    const file = new File([pdf.blob], pdf.name, { type: 'application/pdf' });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: `Invoice ${entry.number}`, text: message() });
        return;
      } catch (err) {
        if (err.name === 'AbortError') return; // the person closed the share sheet
      }
    }
    download();
    notify('Invoice PDF saved to Downloads.');
  }

  if (sending === 'contacts') return <ContactsModal party={entry.party} onClose={closeContacts} onSaved={notify} />;
  if (sending) {
    return (
      <SendMessageModal
        channel={sending}
        doc={{ kind: 'invoice', party: entry.party, ref: entry.number, amount: entry.amount, attachment: pdf.name, message }}
        onClose={closeSender}
        onSent={notify}
        onOpenContacts={() => {
          setBack(sending);
          setSending('contacts');
        }}
        onOpenAttachment={closeSender}
      />
    );
  }

  return (
    <Modal onClose={onClose} labelledBy={`${uid}-title`} className="share-invoice">
      <ModalHeader id={`${uid}-title`} title="Share Invoice" onClose={onClose} />
      <div className="si-preview">
        {pdf ? (
          <iframe src={`${pdf.url}#navpanes=0&view=FitH`} title={`Invoice ${entry.number} for ${entry.party}`} />
        ) : error ? (
          <p className="si-state" role="alert">
            The PDF could not be made: {error}
          </p>
        ) : (
          <p className="si-state">
            <Loader2 size={18} className="spin" /> Preparing the invoice…
          </p>
        )}
      </div>
      <div className="si-actions">
        <button type="button" onClick={whatsapp} disabled={!pdf} aria-label="Send on WhatsApp" title="WhatsApp">
          <span className="si-wa">
            <WhatsAppIcon size={30} />
          </span>
        </button>
        <button type="button" onClick={() => setSending('SMS')} disabled={!pdf} aria-label="Send by SMS" title="SMS">
          <MessageCircleMore size={28} />
        </button>
        <button type="button" onClick={email} disabled={!pdf} aria-label="Send by email" title="Email">
          <Mail size={28} className="si-mail" />
        </button>
        <button type="button" onClick={share} disabled={!pdf} aria-label="Share the PDF" title="Share">
          <Share2 size={27} />
        </button>
      </div>
    </Modal>
  );
}
