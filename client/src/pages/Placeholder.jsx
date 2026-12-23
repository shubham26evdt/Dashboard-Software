import { ArrowLeft, Compass } from 'lucide-react';
import { findMenuEntry } from '../menu.js';
import { navigate } from '../lib.js';

export default function Placeholder({ path }) {
  const entry = findMenuEntry(path);
  const Icon = entry?.item.icon ?? Compass;
  const title = entry ? entry.item.label : 'Page not found';

  return (
    <div className="page">
      <div className="placeholder">
        <span className="placeholder-icon">
          <Icon size={25} />
        </span>
        {entry?.parent && <p className="eyebrow">{entry.parent.label}</p>}
        <h1>{title}</h1>
        {entry ? (
          <>
            <p className="soon">Not built yet</p>
            {entry.item.blurb && <p className="muted">{entry.item.blurb}</p>}
            {entry.item.note && <p className="muted placeholder-note">{entry.item.note}</p>}
            <p className="muted placeholder-note">Live TallyPrime data already runs the Dashboard, Collection Center, Sales, Purchases and Stock Items, and Create Entries and Banking To Tally keep what you enter in the dashboard.</p>
          </>
        ) : (
          <p className="muted">{`There is no page at “#/${path}”.`}</p>
        )}
        <button type="button" className="primary-btn" onClick={() => navigate('dashboard')}>
          <ArrowLeft size={13} /> Back to dashboard
        </button>
      </div>
    </div>
  );
}
