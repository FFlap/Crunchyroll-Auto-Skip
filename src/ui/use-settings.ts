import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { loadSettings, normaliseSettings, saveSettings } from '../domain/settings';
import { DEFAULT_SETTINGS, SETTINGS_KEY } from '../domain/types';
import type { Settings } from '../domain/types';

export interface SettingsStore {
  settings: Settings;
  loaded: boolean;
  update(change: (current: Settings) => Settings): void;
}

export function useSettings(): SettingsStore {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;

    void loadSettings(browser.storage.local).then((stored) => {
      if (!alive) return;
      setSettings(stored);
      setLoaded(true);
    });

    const onChanged = (changes: Record<string, { newValue?: unknown }>, where: string) => {
      if (where !== 'local' || !changes[SETTINGS_KEY]) return;
      setSettings(normaliseSettings(changes[SETTINGS_KEY].newValue));
    };
    browser.storage.onChanged.addListener(onChanged);

    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  const update = useCallback((change: (current: Settings) => Settings) => {
    setSettings((current) => {
      const next = normaliseSettings(change(current));
      void saveSettings(browser.storage.local, next);
      return next;
    });
  }, []);

  return { settings, loaded, update };
}
