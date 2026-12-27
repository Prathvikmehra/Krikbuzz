/**
 * Top-level React application shell wrapped in ThemeProvider and AuthProvider with hash routing.
 * Renders the sticky header, page main landmark, and honest simulated-match footer.
 */
import { useEffect } from 'react';
import { AuthProvider } from './auth/AuthContext';
import { useMatchFeed } from './feed/useMatchFeed';
import { FxProvider } from './fx/FxContext';
import { useHashRoute } from './router';
import { ThemeProvider } from './theme/ThemeContext';
import { AdminPage } from './ui/AdminPage';
import { Header } from './ui/Header';
import { LoginPage } from './ui/LoginPage';
import { MatchList } from './ui/MatchList';
import { MatchPage } from './ui/MatchPage';
import { SignupPage } from './ui/SignupPage';

function MatchView({ matchId }: { matchId: string }) {
  const feed = useMatchFeed(matchId);
  return (
    <>
      <Header connectionStatus={feed.status} matchId={matchId} />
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
    } else if (route.name === 'admin') {
      document.title = 'Admin console · Krikbuzz Live';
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
              <LoginPage nextHash={route.nextHash} />
            ) : route.name === 'signup' ? (
              <SignupPage />
            ) : route.name === 'admin' ? (
              <AdminPage />
            ) : (
              <MatchList />
            )}
          </main>
        </>
      )}
      <footer className="site-footer">
        Demo match is simulated: a new ball every 2.5 seconds, looping forever.
      </footer>
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <FxProvider>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </FxProvider>
    </ThemeProvider>
  );
}
