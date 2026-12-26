# Reglatrix

Reglatrix is a local web app for reviewing business procedures and planning automation. It identifies repetitive work and bottlenecks, shows the supporting passage, and helps you calculate the expected benefit before committing to implementation. [Full documentation in Russian](README.md)

![Reglatrix showing a synthetic procedure on the work board](docs/screenshots/00-workflow.jpg)

[Try the interactive demo](https://reglament-portfolio-demo.wigglyferry.chatgpt.site) using a built-in sample or a training TXT/MD file. The demo uses rule-based analysis and includes prebuilt process diagrams and a sample implementation brief. [OpenRouter model comparison](docs/llm-benchmark-2026-12.md) · [Balanced profile by task](docs/llm-balanced-profile-2026-12.md)

## What you can do

- Import documents from your computer, Google Drive, Yandex Disk, or Bitrix24. Supported formats include DOCX, PDF, TXT, MD, ZIP, and RAR. A vision-capable model can read scanned PDF pages and PNG, JPEG, GIF, TIFF, WebP, or uncompressed 24- and 32-bit BMP images embedded in DOCX.
- Review automation suggestions and their source passages. Compare AS-IS and TO-BE in lanes or flowchart view, explore the canvas with zoom and a minimap, edit routes, and export BPMN.
- Answer questions about the workflow, confirm inputs, calculate monthly savings, and compare candidates by benefit, complexity, risk, and payback.
- Draft a Markdown implementation brief for Codex or Claude Code. Review the technology recommendation, alternatives, development complexity, support estimate, and integration contracts.
- Record actual results after implementation and compare them with the saved forecast.
- Compare LLMs on labeled synthetic procedures. Review request failures and cost charts, and set an in-app alert for a rolling 24-hour spending threshold.

![TO-BE flowchart showing a validation step and a dashed return path](docs/screenshots/06-process.jpg)

## Get started

For a standalone Windows x64 window, download the installer from **Assets** and launch Reglatrix from the Start menu. Open **Данные → Настройки OpenRouter (.env)** to enter your own key, then restart from the same menu. [Latest Windows desktop release](https://github.com/kpoff0/reglatrix/releases/latest)

Use Docker Compose, or follow the Windows x64 setup with Git and Node.js 24 LTS. [Windows instructions](README.md#windows-x64)

```sh
git clone https://github.com/kpoff0/reglatrix.git
cd reglatrix
cp .env.example .env
```

Add your own `OPENROUTER_API_KEY` to `.env`, or configure a local Ollama model. [Configuration guide in Russian](docs/setup.md)

```sh
docker compose up -d --build
```

Open the app and select a model under **ИИ и расходы**. In the **В работе** tab, click **Добавить пример** to load a synthetic procedure or upload your own document. The interface is currently in Russian. [Open Reglatrix locally](http://127.0.0.1:8000)

## Tests and scope

GitHub Actions runs Python and Node.js tests, a frontend build, and dependency audits. Playwright covers the procedure-to-brief workflow, API restart persistence, and LLM failures, charts, and spending alerts. The browser tests use dedicated PostgreSQL schemas and local model stubs. [CI runs](https://github.com/kpoff0/reglatrix/actions) · [Local test setup](docs/setup.md#сквозной-тест-playwright)

The app is designed for one trusted local user. Review AI suggestions and estimates before using them to make decisions. With OpenRouter configured, data required for each task is sent to the provider.

The source is available for non-commercial use under the repository license. Commercial use, including internal business use, requires separate written permission. [License](LICENSE) · [Releases](https://github.com/kpoff0/reglatrix/releases)
