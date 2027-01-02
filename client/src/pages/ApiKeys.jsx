// API keys (IT admin and administrator; the server refuses everyone else with 403): the keys other company systems
// (the HR portal) use for the read-only API /api/v1 and for single sign-on, and the portal's address, which is what
// allows the attendance screens inside the portal's page. See docs/HR-PORTAL-INTEGRATION.md.
// A key is shown once, when it is made; the server keeps only a fingerprint (hash) of it.
import { useState } from 'react';
import { api, useLoad, usePrefs, useAction, Page, Modal, ErrorNote, Field, Icon } from '../lib.jsx';
import { SortTable, Chip, copyText } from '../ittable.jsx';

const ago = ts => { if (!ts) return ''; const m = Math.round((Date.now() - new Date(ts)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

function NewKey({ scopes, onClose, onDone }) {
  const act = useAction();
  const [f, setF] = useState({ name: 'HR portal', scopes: [], ips: '' });
  const [made, setMade] = useState(null);
  const [copied, setCopied] = useState('');
  const flip = s => setF(x => ({ ...x, scopes: x.scopes.includes(s) ? x.scopes.filter(y => y !== s) : [...x.scopes, s] }));
  const all = () => setF(x => ({ ...x, scopes: x.scopes.length === Object.keys(scopes).length ? [] : Object.keys(scopes) }));
  const save = e => {
    e.preventDefault();
    act.run(async () => { setMade(await api('/api-keys', { method: 'POST', body: { name: f.name, scopes: f.scopes, allowed_ips: f.ips } })); onDone(); });
  };
  if (made) return (
    <Modal title={`Key made: ${made.name}`} onClose={onClose}>
      <div className="form">
        <p><strong>Copy the key now: it is shown only this once.</strong> The attendance system keeps only a fingerprint of it, so nobody can show it again. If it is lost, make a new key and revoke this one.</p>
        <p className="temp it-mono" style={{ wordBreak: 'break-all', fontSize: '1rem' }}>{made.key}</p>
        <div className="it-copy"><button className="quiet" onClick={async () => setCopied(await copyText(made.key) ? 'Copied.' : 'Could not copy: select it and copy by hand.')}><Icon name="file" />Copy</button>
          <span role="status" className="hint">{copied}</span></div>
        <p className="hint">Give it to the portal team through a safe channel (not by e-mail in plain text). It belongs on their server only, in a setting such as ATTENDANCE_API_KEY, never in a web page or an app.</p>
        <button className="primary" onClick={onClose}>I have stored the key safely</button>
      </div>
    </Modal>
  );
  return (
    <Modal title="New API key" onClose={onClose}>
      <form className="form" onSubmit={save}>
        <Field label="Name (who uses it)"><input value={f.name} maxLength={80} onChange={e => setF({ ...f, name: e.target.value })} required /></Field>
        <fieldset className="it-scopes">
          <legend>What the key may do <button type="button" className="link" onClick={all}>{f.scopes.length === Object.keys(scopes).length ? 'None' : 'All'}</button></legend>
          {Object.entries(scopes).map(([s, label]) => (
            <label key={s} className="check"><input type="checkbox" checked={f.scopes.includes(s)} onChange={() => flip(s)} />
              <span><strong>{label}</strong><small className="it-mono">{s}</small></span></label>
          ))}
        </fieldset>
        <Field label="Only from these server addresses (optional)">
          <textarea rows={2} value={f.ips} onChange={e => setF({ ...f, ips: e.target.value })} placeholder="196.188.10.4  or a range: 196.188.10.0/24" />
          <small>Leave empty to accept the key from anywhere. Separate addresses with spaces or new lines. Ask the portal team for their server's outgoing address.</small>
        </Field>
        <ErrorNote>{act.error}</ErrorNote>
        <div className="inline"><button className="primary" disabled={act.busy || !f.scopes.length}>Make the key</button><button type="button" className="quiet" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

function Revoke({ k, onClose, onDone }) {
  const act = useAction();
  const go = () => act.run(async () => { await api(`/api-keys/${k.id}/revoke`, { method: 'POST', body: {} }); onDone(); onClose(); });
  return (
    <Modal title={`Revoke ${k.name}`} onClose={onClose}>
      <div className="form">
        <p>The key <span className="it-mono">{k.prefix}…</span> stops working at once: every call with it is refused (401), and the sessions people opened through it end. This cannot be undone; make a new key if it is needed again. Written to Change history.</p>
        <ErrorNote>{act.error}</ErrorNote>
        <div className="inline"><button className="danger" onClick={go} disabled={act.busy}>Revoke the key</button><button className="quiet" onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}

function Calls({ k, days, onClose }) {
  const { fmtStamp } = usePrefs();
  const [page, setPage] = useState(1);
  const [d, , error] = useLoad(`/api-keys/${k.id}/calls?page=${page}`, [page]);
  const pages = d ? Math.max(1, Math.ceil(d.total / d.per_page)) : 1;
  const cols = [
    { key: 'at', label: 'When', value: c => new Date(c.at), render: c => fmtStamp(c.at) },
    { key: 'path', label: 'Call', render: c => <span className="it-mono">{c.method} {c.path}</span> },
    { key: 'status', label: 'Answer', render: c => <><Chip tone={c.status < 400 ? 'ok' : c.status === 429 ? 'warn' : 'bad'}>{c.status}</Chip>{c.error && <small className="it-mono">{c.error}</small>}</> },
    { key: 'ip', label: 'From', render: c => <span className="it-mono">{c.ip || '—'}</span> },
    { key: 'ms', label: 'Time', render: c => (c.ms == null ? '—' : `${c.ms} ms`) },
  ];
  return (
    <Modal title={`Calls: ${k.name}`} onClose={onClose}>
      <p className="hint">Every call with this key in the last {days} days, newest first{d ? ` (${d.total})` : ''}.</p>
      <ErrorNote>{error}</ErrorNote>
      {!d && !error && <div className="skeleton" />}
      {d && <SortTable columns={cols} rows={d.calls} initial={{ key: 'at', dir: -1 }} caption="Calls with this key" empty="No calls yet." />}
      {pages > 1 && <div className="inline" style={{ marginTop: '.75rem' }}>
        <button className="quiet" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</button>
        <span className="hint">Page {page} of {pages}</span>
        <button className="quiet" disabled={page >= pages} onClick={() => setPage(page + 1)}>Older</button></div>}
    </Modal>
  );
}

function Portal({ portal, onDone }) {
  const act = useAction();
  const [text, setText] = useState(portal.origins.join('\n'));
  const [saved, setSaved] = useState('');
  const save = e => { e.preventDefault(); setSaved(''); act.run(async () => { await api('/api-keys/portal', { method: 'PUT', body: { origins: text } }); setSaved('Saved.'); onDone(); }); };
  const all = [...new Set([...portal.origins, ...portal.server_origins])];
  return (
    <section className="it-section" aria-labelledby="portal-h">
      <header><div><h2 id="portal-h">HR portal address</h2>
        <p>The attendance screens may be shown inside these websites only (single sign-on, /embed). Empty = inside no website.</p></div></header>
      <form className="form it-portal" onSubmit={save}>
        <Field label="Website addresses, one per line">
          <textarea rows={2} value={text} onChange={e => setText(e.target.value)} placeholder="https://hr.tradeethiopia.com" />
          <small>Only the start of the address: https, the name, and a port if it has one. No path. Changes apply within 30 seconds.</small>
        </Field>
        {portal.server_origins.length > 0 && <p className="hint">Also allowed by the server setting HR_PORTAL_ORIGINS: <span className="it-mono">{portal.server_origins.join(', ')}</span></p>}
        <p>{all.length ? <Chip tone="ok">Allowed inside {all.length} website{all.length > 1 ? 's' : ''}</Chip> : <Chip tone="off">Not allowed inside any website</Chip>}</p>
        <ErrorNote>{act.error}</ErrorNote>
        <div className="inline"><button className="primary" disabled={act.busy}>Save the address</button><span role="status" className="hint">{saved}</span></div>
      </form>
    </section>
  );
}

export function ApiKeys() {
  const { fmtStamp } = usePrefs();
  const [d, reload, error] = useLoad('/api-keys');
  const [making, setMaking] = useState(false);
  const [revoking, setRevoking] = useState(null);
  const [calls, setCalls] = useState(null);
  const cols = [
    { key: 'name', label: 'Key', render: k => <><strong>{k.name}</strong><small className="it-mono">{k.prefix}…</small></> },
    { key: 'state', label: 'Status', value: k => !!k.revoked_at, render: k => (k.revoked_at
      ? <><Chip tone="off">Revoked</Chip><small>{fmtStamp(k.revoked_at)}{k.revoked_by ? ` by ${k.revoked_by}` : ''}</small></> : <Chip tone="ok">Active</Chip>) },
    { key: 'scopes', label: 'May', sort: false, render: k => <span className="it-scope-list">{k.scopes.map(s => <span key={s} className="it-mono">{s}</span>)}</span> },
    { key: 'allowed_ips', label: 'From', sort: false, render: k => (k.allowed_ips.length ? <span className="it-mono">{k.allowed_ips.join(', ')}</span> : 'Any address') },
    { key: 'last_used_at', label: 'Last used', value: k => (k.last_used_at ? new Date(k.last_used_at) : null),
      render: k => (k.last_used_at ? <>{fmtStamp(k.last_used_at)}<small>{ago(k.last_used_at)}{k.last_used_ip ? ` · ${k.last_used_ip}` : ''}</small></> : 'Never') },
    { key: 'calls_24h', label: 'Calls (24 h)', render: k => <>{k.calls_24h}{k.refused_24h > 0 && <small>{k.refused_24h} refused</small>}</> },
    { key: 'created_at', label: 'Made', value: k => new Date(k.created_at), render: k => <>{fmtStamp(k.created_at)}{k.created_by && <small>by {k.created_by}</small>}</> },
    { key: 'go', label: '', sort: false, render: k => <span className="inline"><button className="quiet" onClick={() => setCalls(k)}>Calls</button>
      {!k.revoked_at && <button className="quiet" onClick={() => setRevoking(k)}>Revoke</button>}</span> },
  ];
  return (
    <Page title="API keys" wide hint="Keys for other company systems (the HR portal): read-only data and single sign-on."
      actions={<><a className="button quiet" href="/api/docs" target="_blank" rel="noopener"><Icon name="file" />API documentation</a>
        <button className="primary" onClick={() => setMaking(true)} disabled={!d}><Icon name="plus" />New key</button></>}>
      <ErrorNote>{error}</ErrorNote>
      {!d && !error && <div className="skeleton" />}
      {d && <>
        <section className="it-section" aria-labelledby="keys-h">
          <header><div><h2 id="keys-h">Keys</h2>
            <p>At most {d.rate_per_min} calls a minute per key. Every call is logged for {d.calls_keep_days} days. A key is shown once, when it is made.</p></div></header>
          <SortTable columns={cols} rows={d.keys} initial={{ key: 'state', dir: 1 }} caption="API keys" empty="No key yet. Make one when the HR portal is ready to connect." />
        </section>
        <Portal portal={d.portal} onDone={reload} />
      </>}
      {making && <NewKey scopes={d.scopes} onClose={() => setMaking(false)} onDone={reload} />}
      {revoking && <Revoke k={revoking} onClose={() => setRevoking(null)} onDone={reload} />}
      {calls && <Calls k={calls} days={d.calls_keep_days} onClose={() => setCalls(null)} />}
    </Page>
  );
}
