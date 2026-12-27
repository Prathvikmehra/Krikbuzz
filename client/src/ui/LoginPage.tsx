/**
 * Accessible login screen (#/login) with real labels, aria-describedby errors, and loading spinner.
 * Uses autocomplete="email" and "current-password" for password manager support.
 */
import { FormEvent, useState } from 'react';
import { ApiError } from '../api';
import { useAuth } from '../auth/AuthContext';

export function LoginPage({ nextHash = null }: { nextHash?: string | null }) {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Please enter your email and password.');
      return;
    }

    setSubmitting(true);
    try {
      await login(email.trim(), password);
      window.location.hash = nextHash ?? '#/';
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not log in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="card auth-card" aria-labelledby="login-heading">
      <nav className="nav-bar" aria-label="Breadcrumb">
        <a className="back-link" href="#/">
          ← Back to matches
        </a>
      </nav>
      <h1 id="login-heading" style={{ marginTop: 0 }}>
        Log in
      </h1>
      <p className="muted">Sign in to predict runs per over and climb the match leaderboard.</p>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate>
        {error ? (
          <div id="login-error" className="form-error" role="alert">
            {error}
          </div>
        ) : null}

        <div className="form-field">
          <label htmlFor="login-email">Email</label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-describedby={error ? 'login-error' : undefined}
          />
        </div>

        <div className="form-field">
          <label htmlFor="login-password">Password</label>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby={error ? 'login-error' : undefined}
          />
        </div>

        <button type="submit" className="btn" disabled={submitting}>
          {submitting ? <span className="spinner" aria-hidden="true" /> : null}
          {submitting ? 'Logging in...' : 'Log in'}
        </button>
      </form>

      <p className="muted" style={{ marginTop: '1rem', marginBottom: 0 }}>
        New to Krikbuzz Live? <a href="#/signup">Create an account</a>
      </p>
    </section>
  );
}
