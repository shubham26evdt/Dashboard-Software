import { useEffect, useState } from 'react';
import { ChevronRight, FileCheck2, Landmark, Sparkles, Truck } from 'lucide-react';

const SLIDES = [
  {
    left: {
      title: 'GST compliance, straight from your Tally books',
      features: [
        { icon: Truck, strong: 'Create E-Way Bills', light: 'in seconds' },
        { icon: FileCheck2, strong: 'Generate GST invoices', light: 'with ease' },
      ],
    },
    right: { title: 'Running low on credits? Top up and keep e-invoicing without a break.', cta: 'Buy Credit Points' },
  },
  {
    left: {
      title: 'Bank statements to Tally, without the typing',
      features: [
        { icon: Landmark, strong: 'Import statements', light: 'in one click' },
        { icon: Sparkles, strong: 'Auto-match entries', light: 'with smart rules' },
      ],
    },
    right: { title: 'Collect faster with WhatsApp payment reminders for every overdue bill.', cta: 'Start a Campaign' },
  },
];

export default function PromoCarousel() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return undefined;
    const t = setInterval(() => setIndex((i) => (i + 1) % SLIDES.length), 7000);
    return () => clearInterval(t);
  }, [paused, index]);

  return (
    <section
      className="promo"
      aria-roledescription="carousel"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="promo-viewport">
        <div className="promo-track" style={{ transform: `translateX(-${index * 100}%)` }}>
          {SLIDES.map((slide, i) => (
            <div className="promo-slide" key={i} aria-hidden={i !== index}>
              <div className="banner banner-left">
                <div className="banner-copy">
                  <h3>{slide.left.title}</h3>
                  <div className="banner-features">
                    {slide.left.features.map(({ icon: Icon, strong, light }) => (
                      <div className="feature" key={strong}>
                        <span className="feature-icon">
                          <Icon size={15} strokeWidth={2.2} />
                        </span>
                        <span>
                          <strong>{strong}</strong>
                          <small>{light}</small>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <Laptop />
              </div>
              <div className="banner banner-right">
                <span className="rings" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <h3>{slide.right.title}</h3>
                <button type="button" className="banner-cta" tabIndex={i === index ? 0 : -1}>
                  {slide.right.cta} <ChevronRight size={13} strokeWidth={2.6} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="promo-dots" role="tablist">
        {SLIDES.map((_, i) => (
          <button
            type="button"
            key={i}
            role="tab"
            aria-selected={i === index}
            aria-label={`Show slide ${i + 1}`}
            className={`dot${i === index ? ' active' : ''}`}
            onClick={() => setIndex(i)}
          />
        ))}
      </div>
    </section>
  );
}

function Laptop() {
  return (
    <div className="laptop" aria-hidden="true">
      <div className="laptop-screen">
        <div className="ls-top">
          <i />
          <i />
          <i />
        </div>
        <div className="ls-body">
          <div className="ls-side" />
          <div className="ls-main">
            <span className="ls-line w70" />
            <span className="ls-line w45" />
            <div className="ls-bars">
              <b style={{ height: '40%' }} />
              <b style={{ height: '65%' }} />
              <b style={{ height: '50%' }} />
              <b style={{ height: '85%' }} />
              <b style={{ height: '70%' }} />
            </div>
          </div>
        </div>
      </div>
      <div className="laptop-base" />
    </div>
  );
}
