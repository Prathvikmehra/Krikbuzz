/**
 * React authentication context managing user session, localStorage token persistence, and 401 logout.
 * Restores the signed-in user on boot via GET /api/auth/me when a token is present.
 */
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { UserPublic } from '@domain/types';
import { fetchMe, loginApi, setUnauthorizedHandler, signupApi } from '../api';
import { clearStoredToken, readStoredToken, writeStoredToken } from './storage';

interface AuthContextValue {
  user: UserPublic | null;
  token: string | null;
  authLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (email: string, password: string, name: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(() =>
    typeof window !== 'undefined' ? readStoredToken(window.localStorage) : null
  );
  const [user, setUser] = useState<UserPublic | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(() => token !== null);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    if (typeof window !== 'undefined') {
      clearStoredToken(window.localStorage);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    return () => setUnauthorizedHandler(null);
  }, [logout]);

  useEffect(() => {
    if (!token) {
      setAuthLoading(false);
      return;
    }
    let active = true;
    setAuthLoading(true);
    void (async () => {
      try {
        const res = await fetchMe(token);
        if (active) {
          setUser(res.user);
        }
      } catch {
        if (active) {
          logout();
        }
      } finally {
        if (active) {
          setAuthLoading(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [token, logout]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await loginApi(email, password);
    if (typeof window !== 'undefined') {
      writeStoredToken(window.localStorage, res.token);
    }
    setToken(res.token);
    setUser(res.user);
  }, []);

  const signup = useCallback(async (email: string, password: string, name: string) => {
    const res = await signupApi(email, password, name);
    if (typeof window !== 'undefined') {
      writeStoredToken(window.localStorage, res.token);
    }
    setToken(res.token);
    setUser(res.user);
  }, []);

  return (
    <AuthContext.Provider value={{ user, token, authLoading, login, signup, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
