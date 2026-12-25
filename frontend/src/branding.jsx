import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, FolderOpen, KeyRound, Moon, RefreshCw, Sun, Upload } from 'lucide-react';
import reglatrixIcon from './reglatrix.ico';

const themeKey = 'reglatrix-theme';
const themeColors = { light: '#f3f1fa', lilac: '#151b2d' };

function applyTheme(value) {
  const theme = value === 'lilac' ? 'lilac' : 'light';
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColors[theme]);
  if (window.__reglatrixDesktop) window.chrome.webview.postMessage('theme:' + theme);
  return theme;
}

export function initializeTheme() {
  let saved;
  try { saved = localStorage.getItem(themeKey); } catch { /* Storage can be disabled. */ }
  const nativeTheme = window.__reglatrixDesktop && new URLSearchParams(location.search).get('desktop-theme');
  applyTheme(nativeTheme || saved);
}

export function BrandWordmark() {
  return <>
    <img src={reglatrixIcon} width="36" height="36" alt="" />
    <span>Regla<span className="brand-accent">trix</span></span>
  </>;
}

const desktopActions = [
  ['settings', 'Настройки OpenRouter (.env)', KeyRound],
  ['folder', 'Открыть папку данных', FolderOpen],
  ['import', 'Перенести данные из прежней копии…', Upload],
  ['restart', 'Перезапустить приложение', RefreshCw],
];

export function DesktopDataMenu() {
  const menu = useRef(null);
  const desktop = Boolean(window.__reglatrixDesktop);
  useEffect(() => {
    if (!desktop) return;
    function dismiss(event) {
      if (menu.current?.open && !menu.current.contains(event.target)) menu.current.open = false;
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [desktop]);
  if (!desktop) return null;
  return <details className="desktop-data" ref={menu} onKeyDown={(event) => {
    if (event.key === 'Escape' && menu.current.open) {
      menu.current.open = false;
      menu.current.querySelector('summary').focus();
    }
  }}>
    <summary><FolderOpen size={16} aria-hidden="true" /> Данные <ChevronDown size={14} aria-hidden="true" /></summary>
    <div className="desktop-data-panel">
      {desktopActions.map(([command, text, Icon]) => <button key={command} type="button" onClick={() => {
        menu.current.open = false;
        menu.current.querySelector('summary').focus();
        window.chrome.webview.postMessage('desktop:' + command);
      }}><Icon size={16} aria-hidden="true" />{text}</button>)}
    </div>
  </details>;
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
