import React, { useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, Check, ChevronRight, CircleHelp, Cloud, Copy, Database, FolderOpen, Link2, LoaderCircle } from 'lucide-react';

export const sourceNames = {
  manual: 'Загрузка файла',
  demo: 'Демонстрация',
  folder: 'Папка на компьютере',
  google: 'Google Drive',
  yandex: 'Яндекс Диск',
  bitrix: 'Битрикс24',
};

const googleScope = 'https://www.googleapis.com/auth/drive.readonly';
const yandexRedirect = 'https://oauth.yandex.ru/verification_code';

function ExternalLink({ href, children }) {
  return <a className="source-guide-link" href={href} target="_blank" rel="noopener noreferrer">
    {children}<ArrowUpRight size={14} aria-hidden="true" />
  </a>;
}

function CopyValue({ value, label }) {
  const [status, setStatus] = useState('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('Скопировано');
    } catch {
      setStatus('Выделите и скопируйте значение вручную.');
    }
  }

  return <>
    <div className="source-copy-value">
      <code>{value}</code>
      <button type="button" className="icon-btn" aria-label={label} onClick={copy}>
        {status === 'Скопировано' ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
      </button>
    </div>
    <div className="source-copy-status" role="status">{status}</div>
  </>;
}

function YandexTokenLink() {
  const [clientId, setClientId] = useState('');
  const id = clientId.trim();
  return <div className="source-token-link">
    <label>Client ID<input value={clientId} onChange={(event) => setClientId(event.target.value)} placeholder="ID приложения Яндекса" maxLength={128} autoComplete="off" /></label>
    {/^[a-zA-Z0-9_-]+$/.test(id) && <ExternalLink href={`https://oauth.yandex.ru/authorize?response_type=token&client_id=${encodeURIComponent(id)}`}>Запросить токен в Яндексе</ExternalLink>}
  </div>;
}

const providers = {
  folder: {
    icon: FolderOpen,
    subtitle: 'Без токена',
    helpLabel: 'Где лежат файлы',
    guideTitle: 'Как импортировать из папки',
    locationLabel: 'Подпапка каталога импорта',
    placeholder: 'Например, Цех № 2',
    description: 'Оставьте поле пустым, чтобы прочитать весь каталог импорта.',
    action: 'Импортировать из папки',
    steps: [
      <>Положите регламенты в <code>imports/</code> или задайте каталог импорта в настройках запуска.</>,
      <>Укажите нужную подпапку и нажмите «Импортировать из папки».</>,
    ],
    note: 'Можно указать сетевую папку или папку, которую синхронизирует облачный клиент.',
  },
  google: {
    icon: Cloud,
    subtitle: 'OAuth · чтение файлов',
    helpLabel: 'Как получить токен',
    guideTitle: 'Как подключить Google Drive',
    locationLabel: 'Ссылка на папку или её ID',
    placeholder: 'https://drive.google.com/drive/folders/…',
    secretLabel: 'Токен OAuth',
    description: 'Приложение прочитает регламенты из выбранной папки и её подпапок.',
    action: 'Импортировать из Google Drive',
    steps: [
      <><ExternalLink href="https://developers.google.com/oauthplayground/">Откройте Google OAuth Playground</ExternalLink> и вставьте это право доступа в поле для собственных scopes. Нажмите <b>Authorize APIs</b> и разрешите доступ.
        <CopyValue value={googleScope} label="Скопировать право доступа Google Drive" /></>,
      <>На втором шаге нажмите <b>Exchange authorization code for tokens</b>. Скопируйте <b>Access token</b> в поле «Токен OAuth».</>,
      <>Скопируйте ссылку на папку из адресной строки Google Drive или вставьте её ID.</>,
    ],
    note: 'Токен временный. Право разрешает чтение доступных вам файлов, а «Регламент» импортирует только выбранную папку с подпапками.',
  },
  yandex: {
    icon: Database,
    subtitle: 'OAuth · чтение файлов',
    helpLabel: 'Как получить токен',
    guideTitle: 'Как подключить Яндекс Диск',
    locationLabel: 'Путь к папке на Диске',
    placeholder: 'disk:/Регламенты',
    secretLabel: 'Токен OAuth',
    description: 'Укажите путь к папке в своём Диске, например disk:/Регламенты.',
    action: 'Импортировать из Яндекс Диска',
    steps: [
      <>В <ExternalLink href="https://oauth.yandex.ru/">Яндекс OAuth</ExternalLink> создайте веб-приложение. Выберите право «Чтение всего Диска» (<code>cloud_api:disk.read</code>) и укажите этот Redirect URI.
        <CopyValue value={yandexRedirect} label="Скопировать Redirect URI Яндекса" /></>,
      <>Возьмите Client ID из настроек приложения, чтобы открыть страницу выдачи токена.
        <YandexTokenLink /></>,
      <>Разрешите доступ, скопируйте <code>access_token</code> в поле «Токен OAuth» и укажите путь к папке.</>,
    ],
    link: ['Инструкция Яндекса по получению токена', 'https://yandex.ru/dev/id/doc/ru/tokens/debug-token'],
  },
  bitrix: {
    icon: Link2,
    subtitle: 'Входящий вебхук · Диск',
    helpLabel: 'Как создать вебхук',
    guideTitle: 'Как подключить Битрикс24',
    locationLabel: 'ID папки на Диске',
    placeholder: 'Например, 1234',
    secretLabel: 'URL входящего вебхука',
    description: 'Вебхуку нужен доступ к разделу «Диск», а его пользователю — право чтения папки.',
    action: 'Импортировать из Битрикс24',
    steps: [
      <>В своём портале откройте «Разработчикам» и создайте «Входящий вебхук».</>,
      <>При настройке прав выберите «Диск». Скопируйте базовый URL вебхука без имени метода, в формате <code>https://portal.bitrix24.ru/rest/123/КОД/</code>.</>,
      <>Укажите числовой ID выбранной папки. ID можно найти в результате вызова <code>disk.storage.getChildren</code> для корня или <code>disk.folder.getChildren</code> для подпапки.</>,
    ],
    link: ['Инструкция Битрикс24 по созданию вебхука', 'https://helpdesk.bitrix24.ru/open/20886106/'],
  },
};

export function Sources({ onImport, busy }) {
  const [selected, setSelected] = useState('folder');
  const [guideOpen, setGuideOpen] = useState(false);
  const [location, setLocation] = useState('');
  const [token, setToken] = useState('');
  const provider = providers[selected];
  const Icon = provider.icon;
  const canImport = !busy && (!provider.secretLabel || (location.trim() && token.trim()));

  function selectProvider(id, toggleGuide = false) {
    if (id !== selected) {
      setSelected(id);
      setLocation('');
      setToken('');
      setGuideOpen(true);
    } else {
      setGuideOpen(toggleGuide ? !guideOpen : true);
    }
  }

  function importSource(event) {
    event.preventDefault();
    if (!canImport) return;
    onImport({ provider: selected, location: location.trim(), token: token.trim() }, () => setToken(''));
  }

  return <>
    <div className="page-title"><div><h1>Источники</h1><p>Импортируйте регламенты напрямую из рабочих хранилищ или с компьютера.</p></div></div>
    <div className="source-grid" role="group" aria-label="Доступные источники">
      {Object.entries(providers).map(([id, { icon: ProviderIcon, subtitle, helpLabel }]) => {
        const active = id === selected;
        return <article key={id} className={'source-choice' + (active ? ' selected' : '')}>
          <button type="button" className="source-select" onClick={() => selectProvider(id)} disabled={busy} aria-pressed={active}>
            <span className="tile-icon"><ProviderIcon size={20} aria-hidden="true" /></span>
            <span><strong>{sourceNames[id]}</strong><small>{subtitle}</small></span>
            <ChevronRight className="source-arrow" size={16} aria-hidden="true" />
          </button>
          <button type="button" className="source-help-toggle" onClick={() => selectProvider(id, true)} disabled={busy}
            aria-label={`${helpLabel} — ${sourceNames[id]}`} aria-expanded={active && guideOpen} aria-controls={active && guideOpen ? 'source-guide' : undefined}>
            <CircleHelp size={15} aria-hidden="true" />{helpLabel}
          </button>
        </article>;
      })}
    </div>
    <div className={'source-panels' + (guideOpen ? ' with-guide' : '')}>
      <form className="surface source-form" aria-labelledby="source-form-heading" onSubmit={importSource}>
        <div className="section-title">
          <span className="tile-icon"><Icon size={19} aria-hidden="true" /></span>
          <div><h2 id="source-form-heading">{sourceNames[selected]}</h2><p>{provider.description}</p></div>
        </div>
        <label>{provider.locationLabel}<input value={location} onChange={(event) => setLocation(event.target.value)} placeholder={provider.placeholder} required={Boolean(provider.secretLabel)} maxLength={1024} disabled={busy} /></label>
        {provider.secretLabel && <label>{provider.secretLabel}<input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} placeholder={provider.secretLabel} required maxLength={2048} disabled={busy} /></label>}
        <button className="button primary" disabled={!canImport}>
          {busy ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : <ArrowDownToLine size={17} aria-hidden="true" />}{provider.action}
        </button>
      </form>
      {guideOpen && <aside key={selected} className="surface source-guide" id="source-guide" aria-labelledby="source-guide-heading">
        <div className="section-title">
          <span className="tile-icon"><CircleHelp size={19} aria-hidden="true" /></span>
          <div><h2 id="source-guide-heading">{provider.guideTitle}</h2></div>
        </div>
        <ol className="source-steps" role="list">{provider.steps.map((step, index) => <li key={index}>
          <span className="source-step-number" aria-hidden="true">{index + 1}</span><div>{step}</div>
        </li>)}</ol>
        {(provider.link || provider.note) && <div className="source-guide-footer">
          {provider.link && <ExternalLink href={provider.link[1]}>{provider.link[0]}</ExternalLink>}
          {provider.note && <p>{provider.note}</p>}
        </div>}
      </aside>}
    </div>
  </>;
}
