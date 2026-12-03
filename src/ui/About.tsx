import { Bug, Star, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { version } from '../../package.json';
import { t } from './i18n';
import { LINKS } from './links';
import { Logo } from './Logo';

export function AboutDialog({ onClose }: { onClose(): void }) {
  const starRef = useRef<HTMLAnchorElement>(null);
  // React's autoFocus only works on form controls, so move focus into the dialog by hand.
  useEffect(() => { starRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const ext = { target: '_blank', rel: 'noopener noreferrer' } as const;
  return (
    <div className="about-overlay" data-testid="about-dialog" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="about-card" role="dialog" aria-modal="true" aria-labelledby="about-title">
        <button className="done-close" data-testid="about-close" aria-label={t('close')} title={t('close')} onClick={onClose}><X size={16} /></button>
        <Logo size={64} />
        <h2 id="about-title" className="about-name">{t('appName')}</h2>
        <p className="about-tag">{t('tagline')}</p>
        <p className="muted small" data-testid="about-version">Version {version} · Apache License 2.0</p>
        <p className="about-text">{t('aboutText')}</p>
        <div className="done-actions">
          <a className="btn primary with-icon" data-testid="about-star" href={LINKS.repo} ref={starRef} {...ext}><Star size={15} />{t('starOnGithub')}</a>
          <a className="btn with-icon" data-testid="about-issue" href={LINKS.issues} {...ext}><Bug size={15} />{t('reportIssue')}</a>
        </div>
        <div className="about-links">
          <a href={LINKS.discussions} {...ext}>{t('discussions')}</a>
          <a href={LINKS.releases} {...ext}>{t('releaseNotes')}</a>
          <a href={LINKS.security} {...ext}>{t('securityPolicy')}</a>
          <a href={LINKS.license} {...ext}>{t('license')}</a>
        </div>
      </div>
    </div>
  );
}
