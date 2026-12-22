/**
 * Top-level React application shell coordinating hash routing and header connection status.
 * Provides an accessible Skip to content link and <main> landmark.
 */
import { useEffect } from 'react';
import { useMatchFeed } from './feed/useMatchFeed';
import { useHashRoute } from './router';
import { Header } from './ui/Header';
import { MatchList } from './ui/MatchList';
import { MatchPage } from './ui/MatchPage';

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

export function App() {
  const route = useHashRoute();

  useEffect(() => {
    if (route.name === 'home') {
      document.title = 'Krikbuzz Live';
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
            <MatchList />
          </main>
        </>
      )}
    </div>
  );
}
