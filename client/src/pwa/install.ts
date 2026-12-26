/**
 * Captures beforeinstallprompt for Chromium/Android PWA install and detects iOS Safari A2HS fallback.
 */
import { useCallback, useEffect, useState } from 'react';
import { isIosSafariBrowser, isStandaloneDisplay } from './state';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const IOS_HINT_DISMISSED_KEY = 'krikbuzz_ios_install_dismissed';

export function usePwaInstall(): {
  canInstall: boolean;
  promptInstall: () => void;
  showIosHint: boolean;
  dismissIosHint: () => void;
} {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [iosHintVisible, setIosHintVisible] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    try {
      if (window.sessionStorage.getItem(IOS_HINT_DISMISSED_KEY) === '1') return false;
    } catch {
      // Ignore storage access restrictions.
    }
    return isIosSafariBrowser(navigator.userAgent, isStandaloneDisplay());
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onBeforeInstall = (e: Event): void => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = (): void => {
      setDeferredPrompt(null);
      setIosHintVisible(false);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const promptInstall = useCallback(() => {
    if (!deferredPrompt) return;
    void (async () => {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setDeferredPrompt(null);
      }
    })();
  }, [deferredPrompt]);

  const dismissIosHint = useCallback(() => {
    setIosHintVisible(false);
    try {
      window.sessionStorage.setItem(IOS_HINT_DISMISSED_KEY, '1');
    } catch {
      // Ignore.
    }
  }, []);

  return {
    canInstall: Boolean(deferredPrompt),
    promptInstall,
    showIosHint: iosHintVisible && !deferredPrompt,
    dismissIosHint
  };
}
