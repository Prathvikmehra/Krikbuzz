/**
 * Polling and mutation hook for the #/admin console with visibility pause and stale-data preservation.
 * Only executes /api/admin requests when the verified user is an admin, never for fans or guests.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AdminAuditEntryItem,
  AdminModerationEntry,
  AdminOverviewResponse,
  AdminUserSummaryItem,
  ApiError,
  fetchAdminAudit,
  fetchAdminModerationLog,
  fetchAdminOverview,
  fetchAdminUsers,
  fetchPublicStatus,
  PublicStatusResponse
} from '../api';
import { DiscoveredInstance, updateInstanceSamples } from './adminLogic';

const FAST_POLL_MS = 5000;
const SLOW_POLL_MS = 15_000;

export interface AdminConsoleState {
  overview: AdminOverviewResponse | null;
  status: PublicStatusResponse | null;
  instances: DiscoveredInstance[];
  moderationLog: AdminModerationEntry[] | null;
  users: AdminUserSummaryItem[] | null;
  audit: AdminAuditEntryItem[] | null;
  loading: boolean;
  refreshing: boolean;
  stale: boolean;
  errorMessage: string | null;
  forbidden: boolean;
  lastUpdatedClientMs: number | null;
  overviewSampledClientMs: number;
  nowMs: number;
  refreshAll: () => Promise<void>;
  refreshFastAndAudit: () => Promise<void>;
}

export function useAdminConsole(
  enabled: boolean,
  token: string | null,
  onUnauthorized: () => void
): AdminConsoleState {
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [status, setStatus] = useState<PublicStatusResponse | null>(null);
  const [instances, setInstances] = useState<DiscoveredInstance[]>([]);
  const [moderationLog, setModerationLog] = useState<AdminModerationEntry[] | null>(null);
  const [users, setUsers] = useState<AdminUserSummaryItem[] | null>(null);
  const [audit, setAudit] = useState<AdminAuditEntryItem[] | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [stale, setStale] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState<boolean>(false);
  const [lastUpdatedClientMs, setLastUpdatedClientMs] = useState<number | null>(null);
  const [overviewSampledClientMs, setOverviewSampledClientMs] = useState<number>(() => Date.now());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const fastBusyRef = useRef(false);
  const slowBusyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleError = useCallback(
    (err: unknown) => {
      if (!mountedRef.current) return;
      if (err instanceof ApiError) {
        if (err.status === 401) {
          onUnauthorized();
          return;
        }
        if (err.status === 403) {
          setForbidden(true);
          setLoading(false);
          return;
        }
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Could not reach admin endpoints.');
      }
      setStale(true);
      setLoading(false);
    },
    [onUnauthorized]
  );

  const loadFast = useCallback(async () => {
    if (!enabled || !token || fastBusyRef.current) return;
    fastBusyRef.current = true;
    try {
      const [ov, st] = await Promise.all([fetchAdminOverview(token), fetchPublicStatus()]);
      if (!mountedRef.current) return;
      const now = Date.now();
      setOverview(ov);
      setStatus(st);
      setOverviewSampledClientMs(now);
      setLastUpdatedClientMs(now);
      setInstances((prev) =>
        updateInstanceSamples(
          prev,
          {
            instanceId: st.instanceId,
            leader: st.leader,
            redis: st.redis,
            wsConnections: st.wsConnections,
            ringLastSeq: st.rooms.demo?.ringLastSeq ?? null,
            uptimeSeconds: st.uptimeSeconds
          },
          now
        )
      );
      setStale(false);
      setErrorMessage(null);
      setForbidden(false);
      setLoading(false);
    } catch (err) {
      handleError(err);
    } finally {
      fastBusyRef.current = false;
    }
  }, [enabled, token, handleError]);

  const loadSlow = useCallback(async () => {
    if (!enabled || !token || slowBusyRef.current) return;
    slowBusyRef.current = true;
    try {
      const [modRes, usersRes, auditRes] = await Promise.all([
        fetchAdminModerationLog(token, 50),
        fetchAdminUsers(token, 50),
        fetchAdminAudit(token, 20)
      ]);
      if (!mountedRef.current) return;
      setModerationLog(modRes.entries);
      setUsers(usersRes.users);
      setAudit(auditRes.entries);
      setLastUpdatedClientMs(Date.now());
      setStale(false);
      setErrorMessage(null);
    } catch (err) {
      handleError(err);
    } finally {
      slowBusyRef.current = false;
    }
  }, [enabled, token, handleError]);

  const refreshAll = useCallback(async () => {
    if (!enabled || !token) return;
    setRefreshing(true);
    await Promise.all([loadFast(), loadSlow()]);
    if (mountedRef.current) {
      setRefreshing(false);
    }
  }, [enabled, token, loadFast, loadSlow]);

  const refreshFastAndAudit = useCallback(async () => {
    if (!enabled || !token) return;
    try {
      const [, auditRes] = await Promise.all([loadFast(), fetchAdminAudit(token, 20)]);
      if (mountedRef.current) {
        setAudit(auditRes.entries);
      }
    } catch (err) {
      handleError(err);
    }
  }, [enabled, token, loadFast, handleError]);

  useEffect(() => {
    if (!enabled || !token) {
      setLoading(false);
      return;
    }

    let fastTimer: number | null = null;
    let slowTimer: number | null = null;
    let clockTimer: number | null = null;

    const startLoops = () => {
      if (fastTimer === null) {
        fastTimer = window.setInterval(() => {
          if (document.visibilityState === 'visible') {
            void loadFast();
          }
        }, FAST_POLL_MS);
      }
      if (slowTimer === null) {
        slowTimer = window.setInterval(() => {
          if (document.visibilityState === 'visible') {
            void loadSlow();
          }
        }, SLOW_POLL_MS);
      }
      if (clockTimer === null) {
        clockTimer = window.setInterval(() => {
          if (document.visibilityState === 'visible') {
            setNowMs(Date.now());
          }
        }, 1000);
      }
    };

    const stopLoops = () => {
      if (fastTimer !== null) {
        window.clearInterval(fastTimer);
        fastTimer = null;
      }
      if (slowTimer !== null) {
        window.clearInterval(slowTimer);
        slowTimer = null;
      }
      if (clockTimer !== null) {
        window.clearInterval(clockTimer);
        clockTimer = null;
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
        void loadFast();
        void loadSlow();
        startLoops();
      } else {
        stopLoops();
      }
    };

    setLoading(true);
    void loadFast();
    void loadSlow();
    if (document.visibilityState === 'visible') {
      startLoops();
    }
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      stopLoops();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, token, loadFast, loadSlow]);

  return {
    overview,
    status,
    instances,
    moderationLog,
    users,
    audit,
    loading,
    refreshing,
    stale,
    errorMessage,
    forbidden,
    lastUpdatedClientMs,
    overviewSampledClientMs,
    nowMs,
    refreshAll,
    refreshFastAndAudit
  };
}
