# Reglatrix

Reglatrix is a local web app for reviewing business procedures and planning automation. It identifies repetitive work and bottlenecks, shows the supporting passage, and helps you calculate the expected benefit before committing to implementation. [Full documentation in Russian](README.md)

![Reglatrix showing a synthetic procedure on the work board](docs/screenshots/00-workflow.jpg)

## What you can do

- Import documents from your computer, Google Drive, Yandex Disk, or Bitrix24. Supported formats include DOCX, PDF, TXT, MD, ZIP, and RAR. A vision-capable model can read embedded screenshots and scanned pages.
- Review automation suggestions and their source passages, edit AS-IS and TO-BE diagrams, and export diagrams as BPMN.
- Answer questions about the workflow, confirm inputs, calculate monthly savings, and compare candidates by benefit, complexity, risk, and payback.
- Draft a Markdown implementation brief for Codex or Claude Code. Review the data contracts, acceptance criteria, and open questions before handing the brief to your agent.
- Record actual results after implementation and compare them with the saved forecast.
- Compare LLMs on labeled synthetic procedures and review usage and costs by task.

## Get started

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

GitHub Actions runs 109 Python tests, three Node.js tests, a frontend build, and dependency audits. The Playwright workflow uploads a procedure in Chromium, calculates savings, creates a brief, and checks that the result survives an API restart. It uses a dedicated PostgreSQL database and a local model stub. [CI runs](https://github.com/kpoff0/reglatrix/actions) · [Local test setup](docs/setup.md#сквозной-тест-playwright)

The app is designed for one trusted local user. Review AI suggestions and estimates before using them to make decisions. With OpenRouter configured, data required for each task is sent to the provider.

The source is available for non-commercial use under the repository license. Commercial use, including internal business use, requires separate written permission. [License](LICENSE) · [Releases](https://github.com/kpoff0/reglatrix/releases)
