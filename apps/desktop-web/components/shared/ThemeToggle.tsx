'use client';

import { useEffect, useState } from 'react';
import { MonitorIcon, MoonIcon, SunIcon } from './icons';

type ThemeMode = 'system' | 'light' | 'dark';

export const themeStorageKey = 'pdf2obsidian.theme';

const order: ThemeMode[] = ['system', 'light', 'dark'];
const labels: Record<ThemeMode, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '暗色'
};

// 主题：跟随系统 → 浅色 → 暗色 循环切换，写入 <html data-theme> 并记在 localStorage
export function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>('system');

  useEffect(() => {
    const stored = window.localStorage.getItem(themeStorageKey);
    if (stored === 'light' || stored === 'dark') setMode(stored);
  }, []);

  function cycle() {
    const next = order[(order.indexOf(mode) + 1) % order.length] ?? 'system';
    setMode(next);
    if (next === 'system') {
      window.localStorage.removeItem(themeStorageKey);
      delete document.documentElement.dataset.theme;
    } else {
      window.localStorage.setItem(themeStorageKey, next);
      document.documentElement.dataset.theme = next;
    }
  }

  const title = `主题：${labels[mode]}（点击切换）`;
  return (
    <button aria-label={title} className="icon-button" title={title} type="button" onClick={cycle}>
      {mode === 'system' ? <MonitorIcon /> : mode === 'light' ? <SunIcon /> : <MoonIcon />}
    </button>
  );
}
