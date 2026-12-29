import { useEffect, useMemo, useState } from 'react';
import { useRouter } from '../utils/router.jsx';

const API_BASE = (
  import.meta.env.VITE_CONTACT_API_URL || 'https://l0kj1d9qib.execute-api.us-east-1.amazonaws.com'
).replace(/\/$/, '');

const TOKEN_KEY = 'portfolio-admin-token';

const request = async (path, { method = 'GET', token, body } = {}) => {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.error || 'Request failed.');
  }
  return data;
};

const formatTime = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

const AdminCrm = ({ view = 'dashboard' }) => {
  const { navigate } = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) || '');
  const [tab, setTab] = useState('contacts');
  const [metrics, setMetrics] = useState(null);
  const [contacts, setContacts] = useState([]);
  const [activity, setActivity] = useState([]);
  const [selectedContactId, setSelectedContactId] = useState('');
  const [thread, setThread] = useState([]);
  const [reply, setReply] = useState('');
  const [compose, setCompose] = useState({ to: '', subject: '', body: '' });
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const selectedContact = useMemo(
    () => contacts.find((contact) => contact.id === selectedContactId) || null,
    [contacts, selectedContactId]
  );

  const latestInbound = useMemo(
    () => [...thread].reverse().find((item) => item.direction !== 'outbound') || null,
    [thread]
  );

  useEffect(() => {
    document.title = view === 'login' ? 'CRM Login | Max Kantor' : 'Portfolio CRM | Max Kantor';
    const robots = document.querySelector('meta[name="robots"]');
    if (robots) robots.setAttribute('content', 'noindex,nofollow');
  }, [view]);

  useEffect(() => {
    if (view === 'login' && token) {
      navigate('/admin', { replace: true });
    }
    if (view !== 'login' && !token) {
      navigate('/admin/login', { replace: true });
    }
  }, [view, token, navigate]);

  const loadDashboard = async (activeToken = token) => {
    const data = await request('/admin/dashboard', { token: activeToken });
    setMetrics(data.metrics || null);
    setContacts(data.contacts || []);
    setActivity(data.activity || []);
  };

  useEffect(() => {
    if (!token || view === 'login') return undefined;
    let cancelled = false;
    setLoading(true);
    loadDashboard(token)
      .catch((err) => {
        if (!cancelled) {
          const message = err.message || 'Unable to load CRM.';
          if (/unauthorized|session/i.test(message)) {
            sessionStorage.removeItem(TOKEN_KEY);
            setToken('');
            setError('Session expired. Sign in again.');
            navigate('/admin/login', { replace: true });
            return;
          }
          setError(message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, view]);

  const handleLogin = async (event) => {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await request('/admin/login', {
        method: 'POST',
        body: { email, password },
      });
      sessionStorage.setItem(TOKEN_KEY, data.token);
      setToken(data.token);
      setPassword('');
      navigate('/admin/dashboard');
    } catch (err) {
      setError(err.message || 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  };

  const openContact = async (contactId, { keepStatus = false } = {}) => {
    setSelectedContactId(contactId);
    setTab('contacts');
    setError('');
    if (!keepStatus) setStatus('');
    try {
      const data = await request(`/admin/contact?id=${encodeURIComponent(contactId)}`, { token });
      setThread(data.items || []);
      setReply('');
      await loadDashboard();
    } catch (err) {
      setError(err.message || 'Unable to open contact.');
    }
  };

  const sendReply = async (event) => {
    event.preventDefault();
    if (!selectedContact?.email) return;
    setLoading(true);
    setError('');
    try {
      if (latestInbound) {
        await request('/admin/reply', {
          method: 'POST',
          token,
          body: { id: latestInbound.id, body: reply },
        });
      } else {
        const subject = String(selectedContact.lastSubject || 'Portfolio message');
        await request('/admin/send', {
          method: 'POST',
          token,
          body: {
            to: selectedContact.email,
            subject: subject.startsWith('Re:') ? subject : `Re: ${subject}`,
            body: reply,
          },
        });
      }
      setReply('');
      setStatus('Reply sent from contact@maxkantorportfolio.com.');
      await openContact(selectedContactId, { keepStatus: true });
    } catch (err) {
      setError(err.message || 'Unable to send reply.');
    } finally {
      setLoading(false);
    }
  };

  const sendCompose = async (event) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      await request('/admin/send', {
        method: 'POST',
        token,
        body: compose,
      });
      setCompose({ to: '', subject: '', body: '' });
      setStatus('Message sent from contact@maxkantorportfolio.com.');
      setTab('activity');
      await loadDashboard();
    } catch (err) {
      setError(err.message || 'Unable to send message.');
    } finally {
      setLoading(false);
    }
  };

  const logout = () => {
    sessionStorage.removeItem(TOKEN_KEY);
    setToken('');
    navigate('/admin/login');
  };

  if (view === 'login' || !token) {
    return (
      <section className="crm-shell">
        <div className="crm-login">
          <p className="crm-eyebrow">Max Kantor Portfolio</p>
          <h1>Admin CRM</h1>
          <p>Sign in with the admin email and password stored in SSM.</p>
          <form onSubmit={handleLogin}>
            <label htmlFor="crm-email">Admin email</label>
            <input
              id="crm-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="username"
              required
            />
            <label htmlFor="crm-password">Password</label>
            <input
              id="crm-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              required
            />
            <button className="btn btn--primary" type="submit" disabled={loading}>
              {loading ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
          {error && <p className="crm-error">{error}</p>}
        </div>
      </section>
    );
  }

  return (
    <section className="crm-shell">
      <header className="crm-header">
        <div>
          <p className="crm-eyebrow">contact@maxkantorportfolio.com</p>
          <h1>Portfolio CRM</h1>
          <p>Contacts · Activity · Replies</p>
        </div>
        <div className="crm-header__actions">
          <button className="btn btn--secondary" type="button" onClick={() => setTab('compose')}>
            New email
          </button>
          <button className="btn btn--ghost" type="button" onClick={() => loadDashboard()}>
            Refresh
          </button>
          <button className="btn btn--ghost" type="button" onClick={logout}>
            Logout
          </button>
        </div>
      </header>

      {metrics && (
        <div className="crm-metrics">
          <article>
            <strong>{metrics.unread}</strong>
            <span>Unread</span>
          </article>
          <article>
            <strong>{metrics.contacts}</strong>
            <span>Contacts</span>
          </article>
          <article>
            <strong>{metrics.form}</strong>
            <span>Form messages</span>
          </article>
          <article>
            <strong>{metrics.outbound}</strong>
            <span>Replies sent</span>
          </article>
        </div>
      )}

      <div className="crm-tabs">
        {['contacts', 'activity', 'compose'].map((item) => (
          <button
            key={item}
            type="button"
            className={tab === item ? 'is-active' : ''}
            onClick={() => setTab(item)}
          >
            {item === 'contacts' ? 'Contacts' : item === 'activity' ? 'Activity' : 'Compose'}
          </button>
        ))}
      </div>

      {error && <p className="crm-error">{error}</p>}
      {status && <p className="crm-status">{status}</p>}
      {loading && <p className="crm-muted">Loading…</p>}

      {tab === 'compose' && (
        <form className="crm-panel" onSubmit={sendCompose}>
          <h2>New email from contact@</h2>
          <label htmlFor="crm-to">To</label>
          <input
            id="crm-to"
            type="email"
            value={compose.to}
            onChange={(event) => setCompose((prev) => ({ ...prev, to: event.target.value }))}
            required
          />
          <label htmlFor="crm-subject">Subject</label>
          <input
            id="crm-subject"
            value={compose.subject}
            onChange={(event) => setCompose((prev) => ({ ...prev, subject: event.target.value }))}
            required
          />
          <label htmlFor="crm-body">Message</label>
          <textarea
            id="crm-body"
            rows={10}
            value={compose.body}
            onChange={(event) => setCompose((prev) => ({ ...prev, body: event.target.value }))}
            required
          />
          <button className="btn btn--primary" type="submit" disabled={loading}>
            Send as contact@
          </button>
        </form>
      )}

      {tab === 'activity' && (
        <div className="crm-panel">
          <h2>Activity</h2>
          <div className="crm-activity">
            {activity.map((item) => (
              <button
                key={item.id}
                type="button"
                className="crm-activity__item"
                onClick={() => item.threadId && openContact(item.threadId)}
              >
                <span>{formatTime(item.createdAt)}</span>
                <strong>
                  {item.direction === 'outbound' ? 'Sent' : item.source === 'form' ? 'Contact form' : 'Inbound'}
                  {' · '}
                  {item.subject}
                </strong>
                <small>
                  {item.fromEmail} → {item.toEmail}
                </small>
              </button>
            ))}
            {!activity.length && <p>No activity yet.</p>}
          </div>
        </div>
      )}

      {tab === 'contacts' && (
        <div className="crm-layout">
          <div className="crm-panel crm-list">
            {contacts.map((contact) => (
              <button
                key={contact.id}
                type="button"
                className={`crm-contact${contact.id === selectedContactId ? ' is-active' : ''}`}
                onClick={() => openContact(contact.id)}
              >
                <span className="crm-contact__top">
                  <strong>{contact.name || contact.email}</strong>
                  {contact.unread > 0 && <em>{contact.unread} new</em>}
                </span>
                <span>{contact.email}</span>
                <small>{contact.lastSubject}</small>
                <small>{formatTime(contact.lastAt)}</small>
              </button>
            ))}
            {!contacts.length && <p>No contacts yet.</p>}
          </div>

          <div className="crm-panel">
            {!selectedContact ? (
              <p>Select a contact to read the thread and reply as contact@.</p>
            ) : (
              <>
                <p className="crm-eyebrow">{selectedContact.email}</p>
                <h2>{selectedContact.name || selectedContact.email}</h2>
                <div className="crm-thread">
                  {thread.map((item) => (
                    <article key={item.id} className={`crm-thread__item is-${item.direction}`}>
                      <header>
                        <strong>{item.direction === 'outbound' ? 'You' : item.fromName || item.fromEmail}</strong>
                        <span>{formatTime(item.createdAt)}</span>
                      </header>
                      <p className="crm-thread__subject">{item.subject}</p>
                      <pre>{item.textBody}</pre>
                    </article>
                  ))}
                </div>
                {selectedContact.email && (
                  <form onSubmit={sendReply}>
                    <label htmlFor="crm-reply">Reply as contact@</label>
                    <textarea
                      id="crm-reply"
                      rows={7}
                      value={reply}
                      onChange={(event) => setReply(event.target.value)}
                      required
                    />
                    <button className="btn btn--primary" type="submit" disabled={loading}>
                      Send reply
                    </button>
                  </form>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
};

export default AdminCrm;
