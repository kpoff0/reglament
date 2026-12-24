import React, { useEffect, useState } from 'react';
import { Moon, Sun, Waypoints } from 'lucide-react';

const themeKey = 'reglatrix-theme';
const themeColors = { light: '#f7f3ed', lilac: '#121826' };

function applyTheme(value) {
  const theme = value === 'lilac' ? 'lilac' : 'light';
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColors[theme]);
  return theme;
}

export function initializeTheme() {
  let saved;
  try { saved = localStorage.getItem(themeKey); } catch { /* Storage can be disabled. */ }
  applyTheme(saved);
}

export function BrandWordmark() {
  return <>
    <Waypoints size={24} strokeWidth={2.2} aria-hidden="true" />
    <span>Regla<span className="brand-accent">trix</span></span>
  </>;
}

export function ThemeSwitch() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme);
  const lilac = theme === 'lilac';
  const Icon = lilac ? Sun : Moon;

  useEffect(() => {
    function sync(event) {
      if (event.key === themeKey || event.key === null) setTheme(applyTheme(event.newValue));
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  function toggle() {
    const next = applyTheme(lilac ? 'light' : 'lilac');
    setTheme(next);
    try { localStorage.setItem(themeKey, next); } catch { /* Keep the current theme for this page. */ }
  }

  return <button type="button" className="theme-switch" onClick={toggle} aria-label="Сиреневая тема"
    aria-pressed={lilac} title={lilac ? 'Переключить на светлую тему' : 'Переключить на сиреневую тему'}>
    <Icon size={18} aria-hidden="true" />
  </button>;
}
