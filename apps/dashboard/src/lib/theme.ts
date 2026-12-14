'use client';

import { useEffect, useState } from 'react';

/** Per-browser colour theme. "system" follows the operating system and is the default. */
export type ThemeChoice = 'light' | 'dark' | 'system';

const KEY = 'az-theme';
const EVENT = 'az-theme-change';

export function readTheme(): ThemeChoice {
  try {
    const t = localStorage.getItem(KEY);
    return t === 'light' || t === 'dark' ? t : 'system';
  } catch {
    return 'system';
  }
}

const systemDark = () => matchMedia('(prefers-color-scheme: dark)').matches;

/** Same rule as the inline script in the root layout, which runs before first paint. */
function apply(choice: ThemeChoice) {
  document.documentElement.classList.toggle('dark', choice === 'dark' || (choice === 'system' && systemDark()));
}

export function setTheme(choice: ThemeChoice) {
  try {
    if (choice === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // Private mode: the choice still applies to this page.
  }
  apply(choice);
  window.dispatchEvent(new Event(EVENT));
}

/** Current choice and whether the page is dark now; stays in sync across every control and the OS setting. */
export function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>('system');
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const sync = () => {
      const c = readTheme();
      apply(c);
      setChoice(c);
      setDark(document.documentElement.classList.contains('dark'));
    };
    sync();
    const media = matchMedia('(prefers-color-scheme: dark)');
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync); // another tab changed it
    media.addEventListener('change', sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', sync);
      media.removeEventListener('change', sync);
    };
  }, []);
  return { choice, dark, setTheme };
}
