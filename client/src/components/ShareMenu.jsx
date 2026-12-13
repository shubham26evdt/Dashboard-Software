import { Share2 } from 'lucide-react';
import { MenuItem, Popover, WhatsAppIcon } from './ui.jsx';
import '../entries.css';

/**
 * "Share" button: opens WhatsApp with `text` typed in (you pick the chat) or copies it.
 * `notify(message, tone?)` shows the toast.
 */
export default function ShareMenu({ text, label, notify, className = 'en-share' }) {
  return (
    <Popover
      className="en-share-pop"
      trigger={({ toggle }) => (
        <button type="button" className={className} onClick={toggle} aria-haspopup="menu" aria-label={label}>
          <Share2 size={15} /> Share
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuItem
            onClick={() => {
              close();
              window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
            }}
          >
            <WhatsAppIcon size={15} /> Send on WhatsApp
          </MenuItem>
          <MenuItem
            onClick={() => {
              close();
              navigator.clipboard?.writeText(text).then(
                () => notify('Details copied'),
                () => notify('Could not copy the details', 'red'),
              );
            }}
          >
            Copy details
          </MenuItem>
        </>
      )}
    </Popover>
  );
}
