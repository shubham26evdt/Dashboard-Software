const BUSINESS = [
  ['name', 'Business name'],
  ['gstin', 'GSTIN'],
  ['address', 'Address', true],
  ['phone', 'Phone'],
  ['email', 'Email'],
  ['website', 'Website'],
  ['bank', 'Bank details', true],
  ['declaration', 'Declaration above the items (for example a TDS note)', true],
  ['notes', 'Notes under the total', true],
  ['terms', 'Terms', true],
];

/** A logo small enough to be kept with the business details: at most 360 px wide. */
function shrinkLogo(file, done) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => {
    const scale = Math.min(1, 360 / image.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const draw = canvas.getContext('2d');
    draw.drawImage(image, 0, 0, canvas.width, canvas.height);
    let data = canvas.toDataURL('image/png');
    if (data.length > 80_000) {
      // A photograph is far smaller as a JPEG; it needs a white sheet behind it.
      draw.globalCompositeOperation = 'destination-over';
      draw.fillStyle = '#fff';
      draw.fillRect(0, 0, canvas.width, canvas.height);
      data = canvas.toDataURL('image/jpeg', 0.85);
    }
    URL.revokeObjectURL(url);
    done(data);
  };
  image.onerror = () => URL.revokeObjectURL(url);
  image.src = url;
}

/** What the printed invoice says about the seller. Saved once and used on every invoice. */
export function BusinessDetails({ value, onChange }) {
  return (
    <details className="inv-business">
      <summary>Your business details (shown on the printed invoice){value.name ? `: ${value.name}` : ''}</summary>
      <div className="en-form">
        <div className="en-field full">
          <span>Logo</span>
          <input
            type="file"
            accept="image/png,image/jpeg"
            aria-label="Logo"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) shrinkLogo(file, (logo) => onChange({ ...value, logo }));
            }}
          />
          {value.logo && (
            <span>
              <img src={value.logo} alt="Your logo" style={{ maxHeight: 44, maxWidth: 180, verticalAlign: 'middle' }} />{' '}
              <button type="button" onClick={() => onChange({ ...value, logo: '' })}>
                Remove
              </button>
            </span>
          )}
        </div>
        {BUSINESS.map(([key, label, long]) => (
          <label key={key} className={`en-field${long ? ' full' : ''}`}>
            <span>{label}</span>
            {long ? (
              <textarea rows={2} maxLength={500} value={value[key] ?? ''} onChange={(e) => onChange({ ...value, [key]: e.target.value })} />
            ) : (
              <input maxLength={120} value={value[key] ?? ''} onChange={(e) => onChange({ ...value, [key]: e.target.value })} />
            )}
          </label>
        ))}
      </div>
    </details>
  );
}
