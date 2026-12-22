/**
 * Top-level React application shell wrapped in AuthProvider with hash routing.
 * Renders Home, Match Centre, Login, or Signup inside accessible landmarks.
 */
import { useEffect } from 'react';
import { AuthProvider } from './auth/AuthContext';
import { useMatchFeed } from './feed/useMatchFeed';
import { useHashRoute } from './router';
import { Header } from './ui/Header';
import { LoginPage } from './ui/LoginPage';
import { MatchList } from './ui/MatchList';
import { MatchPage } from './ui/MatchPage';
import { SignupPage } from './ui/SignupPage';

function MatchView({ matchId }: { matchId: string }) {
  const feed = useMatchFeed(matchId);
  return (
    <>
      <Header connectionStatus={feed.status} />
      <main id="main-content" className="main-container">
        <MatchPage matchId={matchId} feed={feed} />
      </main>
    </>
  );
}

function AppRoutes() {
  const route = useHashRoute();

  useEffect(() => {
    if (route.name === 'home') {
      document.title = 'Krikbuzz Live';
    } else if (route.name === 'login') {
      document.title = 'Log in · Krikbuzz Live';
    } else if (route.name === 'signup') {
      document.title = 'Sign up · Krikbuzz Live';
    }
  }, [route.name]);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      {route.name === 'match' ? (
        <MatchView matchId={route.matchId} />
      ) : (
        <>
          <Header />
          <main id="main-content" className="main-container">
            {route.name === 'login' ? (
              <LoginPage />
            ) : route.name === 'signup' ? (
              <SignupPage />
            ) : (
              <MatchList />
            )}
          </main>
        </>
      )}
    </div>
  );
}

export function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}
