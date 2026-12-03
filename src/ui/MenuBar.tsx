import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

// Desktop-style menu bar: click a title to open it, hover across titles while one is open,
// Escape or a click outside closes it.
export type MenuItem =
  | { kind: 'action'; label: string; icon: LucideIcon; onSelect(): void; testid?: string; hint?: string; disabled?: boolean }
  | { kind: 'file'; label: string; icon: LucideIcon; accept: string; onFile(f: File): void; testid?: string; hint?: string }
  | { kind: 'link'; label: string; icon: LucideIcon; href: string; testid?: string; hint?: string } // opens in a new tab
  | { kind: 'separator' };

export interface Menu {
  id: string;
  label: string;
  icon: LucideIcon;
  items: MenuItem[];
}

export function MenuBar({ menus }: { menus: Menu[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <div className="menubar" role="menubar" ref={ref}>
      {menus.map((m) => {
        const Icon = m.icon;
        return (
          <div key={m.id} className="menubar-entry">
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={open === m.id}
              data-testid={`menu-${m.id}`}
              className={`menubar-title${open === m.id ? ' open' : ''}`}
              onClick={() => setOpen(open === m.id ? null : m.id)}
              onMouseEnter={() => { if (open && open !== m.id) setOpen(m.id); }}
            >
              <Icon size={14} aria-hidden="true" />
              {m.label}
            </button>
            {open === m.id && (
              <div className="menu-pop" role="menu" aria-label={m.label}>
                {m.items.map((it, i) => {
                  if (it.kind === 'separator') return <div key={i} className="menu-sep" role="separator" />;
                  const I = it.icon;
                  const body = (
                    <>
                      <I size={14} aria-hidden="true" className="menu-ico" />
                      <span className="menu-label">{it.label}</span>
                      {it.hint && <span className="menu-hint">{it.hint}</span>}
                    </>
                  );
                  if (it.kind === 'link') {
                    return (
                      <a key={i} className="menu-item" role="menuitem" data-testid={it.testid} href={it.href} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(null)}>
                        {body}
                      </a>
                    );
                  }
                  if (it.kind === 'file') {
                    return (
                      <label key={i} className="menu-item" role="menuitem" data-testid={it.testid}>
                        {body}
                        <input type="file" accept={it.accept} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; setOpen(null); if (f) it.onFile(f); }} />
                      </label>
                    );
                  }
                  return (
                    <button key={i} type="button" className="menu-item" role="menuitem" data-testid={it.testid} disabled={it.disabled} onClick={() => { setOpen(null); it.onSelect(); }}>
                      {body}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
