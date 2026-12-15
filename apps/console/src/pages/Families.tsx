import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import type { OwnerSearchResult } from '@everthere/shared';
import { api } from '../api';
import { QueryState } from '../ui/QueryState';
import { daycareStatus } from '../ui/words';

const MIN_CHARS = 2;
const DEBOUNCE_MS = 300;

export function Families() {
  const [params, setParams] = useSearchParams();
  const urlQ = params.get('q') ?? '';
  const [text, setText] = useState(urlQ);
  // The last value this page wrote to the address; anything else there came from back/forward or a link.
  const written = useRef(urlQ);

  useEffect(() => {
    if (urlQ !== written.current) {
      written.current = urlQ;
      setText(urlQ);
    }
  }, [urlQ]);

  // Keep the address in step with what was typed, once typing pauses.
  useEffect(() => {
    const t = setTimeout(() => {
      const q = text.trim();
      if (q !== urlQ) {
        written.current = q;
        setParams(q ? { q } : {}, { replace: true });
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text, urlQ, setParams]);

  const q = urlQ.trim();
  const enabled = q.length >= MIN_CHARS;
  const query = useQuery({
    queryKey: ['search', q],
    enabled,
    queryFn: () => api<OwnerSearchResult>(`/owner-api/owner/search?q=${encodeURIComponent(q)}`),
  });
  const r = query.data;

  return (
    <>
      <h1>Families</h1>
      <label htmlFor="family-search" className="visually-hidden">Search families and people</label>
      <input
        id="family-search"
        type="search"
        className="search"
        placeholder="Email, nanny username, child name, family id or daycare"
        value={text}
        onChange={(e) => setText(e.target.value)}
        autoComplete="off"
      />
      {!enabled ? <p className="empty">Type at least {MIN_CHARS} characters to search.</p> : <QueryState query={query} />}
      {enabled && r ? (
        r.families.length + r.people.length + r.daycares.length === 0 ? (
          <p className="empty">Nothing matched "{q}".</p>
        ) : (
          <>
            <h2>Families</h2>
            {r.families.length === 0 ? <p className="empty">No families.</p> : (
              <ul className="result-list">
                {r.families.map((f) => (
                  <li key={f.id}>
                    <Link to={`/families/${f.id}`}>{f.parentEmails.length > 0 ? f.parentEmails.join(', ') : 'No parent email'}</Link>
                    <div className="muted">
                      {f.childNames.length > 0 ? `Children: ${f.childNames.join(', ')}` : 'No children yet'}
                      <span className="short-id"> · {f.id.slice(0, 8)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <h2>People</h2>
            {r.people.length === 0 ? <p className="empty">No people.</p> : (
              <ul className="result-list">
                {r.people.map((p) => (
                  <li key={p.id}>
                    {p.name || p.email || 'Unnamed'}
                    <div className="muted">{[p.kind, p.email].filter(Boolean).join(' · ')}</div>
                  </li>
                ))}
              </ul>
            )}
            <h2>Daycares</h2>
            {r.daycares.length === 0 ? <p className="empty">No daycares.</p> : (
              <ul className="result-list">
                {r.daycares.map((d) => (
                  <li key={d.id}>
                    <Link to={`/daycares/${d.id}`}>{d.name}</Link>
                    <div className="muted">{daycareStatus(d.status)}</div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )
      ) : null}
    </>
  );
}
