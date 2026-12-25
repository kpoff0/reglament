# Настольный Reglatrix для Windows

Установщик x64 добавляет Reglatrix в меню «Пуск» и создаёт ярлык на рабочем столе. Приложение открывается в своём окне. PostgreSQL и Python запускаются вместе с ним. Если в Windows отсутствует Microsoft WebView2, установщик загружает его с серверов Microsoft.

## Ключ OpenRouter

В окне Reglatrix откройте «Данные → Настройки OpenRouter (.env)». Впишите свой ключ в `OPENROUTER_API_KEY`, сохраните файл и выберите «Данные → Перезапустить приложение». Затем назначьте модели на вкладке «ИИ и расходы».

## Перенос из локальной копии

1. Оставьте прежний Reglatrix запущенным. Его база должна принимать соединения на этом компьютере.
2. В настольной версии выберите «Данные → Перенести данные из прежней копии» и укажите папку с `start-windows.cmd`.
3. После переноса откроется рабочее пространство с копией документов, расчётов, ТЗ и их истории. Ключ OpenRouter задаётся отдельно. Перенос доступен в пустую настольную копию.

Папка данных по умолчанию — `%LOCALAPPDATA%\Reglatrix`. Её можно открыть через меню «Данные». При удалении программы эта папка сохраняется.

## Сборка

На Windows x64 используются Node.js с pnpm, компилятор .NET Framework и NSIS 3 с поддержкой Unicode. Сборка подготавливает отдельный каталог упаковки, скачивает фиксированные версии Python, PostgreSQL и SDK WebView2 и использует зависимости из `backend/requirements.txt`.

```powershell
.\desktop\build.ps1 -Nsis 'C:\Tools\NSIS\makensis.exe' `
    -OutputDirectory 'D:\reglatrix-build' -CacheDirectory 'D:\reglatrix-build\.cache'
```

[Microsoft WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) · [NSIS Modern UI](https://nsis.sourceforge.io/Docs/Modern%20UI%202/Readme.html)
