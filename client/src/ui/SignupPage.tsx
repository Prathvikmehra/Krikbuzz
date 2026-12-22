/**
 * Accessible signup screen (#/signup) with client validation, inline errors, and spinner state.
 * Enforces minimum 8-character password and creates a fan account with immediate login.
 */
import { FormEvent, useState } from 'react';
import { ApiError } from '../api';
import { useAuth } from '../auth/AuthContext';

export function SignupPage() {
  const { signup } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('Please enter your name.');
      return;
    }
    if (!email.trim()) {
      setError('Please enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    setSubmitting(true);
    try {
      await signup(email.trim(), password, name.trim());
      window.location.hash = '#/';
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign up. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="card auth-card" aria-labelledby="signup-heading">
      <nav className="nav-bar" aria-label="Breadcrumb">
        <a className="back-link" href="#/">
          ← Back to matches
        </a>
      </nav>
      <h1 id="signup-heading" style={{ marginTop: 0 }}>
        Create account
      </h1>
      <p className="muted">Join as a fan to predict runs and earn points on the leaderboard.</p>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate>
        {error ? (
          <div id="signup-error" className="form-error" role="alert">
            {error}
          </div>
        ) : null}

        <div className="form-field">
          <label htmlFor="signup-name">Name</label>
          <input
            id="signup-name"
            type="text"
            autoComplete="name"
            maxLength={50}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-describedby={error ? 'signup-error' : undefined}
          />
        </div>

        <div className="form-field">
          <label htmlFor="signup-email">Email</label>
          <input
            id="signup-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-describedby={error ? 'signup-error' : undefined}
          />
        </div>

        <div className="form-field">
          <label htmlFor="signup-password">Password</label>
          <input
            id="signup-password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={72}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby={error ? 'signup-error signup-pw-hint' : 'signup-pw-hint'}
          />
          <div id="signup-pw-hint" className="muted" style={{ fontSize: '0.82rem' }}>
            At least 8 characters.
          </div>
        </div>

        <button type="submit" className="btn" disabled={submitting}>
          {submitting ? <span className="spinner" aria-hidden="true" /> : null}
          {submitting ? 'Creating account...' : 'Sign up'}
        </button>
      </form>

      <p className="muted" style={{ marginTop: '1rem', marginBottom: 0 }}>
        Already have an account? <a href="#/login">Log in</a>
      </p>
    </section>
  );
}
