# AGENT.md - AI Coding Agent Guide

This repository contains the optimized China edition of Microsoft Rewards Script with full WebUI control panel integration.

- Repository: https://github.com/youkum/Microsoft-Rewards-Script (Branch: `V4-china`)
- Mode: This project is completely secondary-developed and maintained by AI with human assistance, with humans providing prompts and architectural suggestions (此项目由 AI 在人类的帮助下全面接手二次开发，人工提供了开发建议和提示词优化).

> **AI reviewers / new agents: start with [`AI-HANDOFF.md`](./AI-HANDOFF.md)** — it documents the current
> points data-quality model, independent account login, persistent settings/history, proxy contracts, and verification scope.
> Current 4.3.5 changes, validation results and deployment status are summarized in [`RELEASE_NOTES_20261208.md`](./RELEASE_NOTES_20261208.md). The Windows installer and checksum remain local; publish only source and documentation to GitHub.

## Essential Knowledge for AI Coding Agents

### 1. File Map

- `src/index.ts`: Application orchestrator, main loop, and notification dispatch.
- `src/interface/Points.ts`: Type definitions for rewards points (`AccountAllPointsSummary`, `Counters`, etc.).
- `src/browser/auth/Login.ts`: Microsoft authentication state machine.
- `src/browser/auth/methods/EmailLogin.ts`: Input and submit logic for emails and passwords.
- `src/browser/BrowserFunc.ts`: Task executions and points collection logic (`getAllAccountPoints`, `formatPointsSummary`).
- `src/browser/FlyoutDashboard.ts` and `src/interface/DashboardData.ts`: Regional response mapping and data-quality flags.
- `src/browser/BrowserUtils.ts`: Modal dismissers, random delay helpers, and humanizers.
- `scripts/api/logParser.js`: Regular expressions for parsing terminal logs to feed the WebUI dashboard.
- `scripts/api/processManager.js`: Task/login run modes, process lifetime, and run lock.
- `scripts/api/server.js`: HTTP API server powering the WebUI on port 3010.
- `scripts/api/proxyTester.js`: Cancellable proxy CONNECT/TLS checks and fallback exit-IP services.
- `scripts/api/web/accounts.js`: Full proxy address display and distinct connection/IP-query feedback.
- `scripts/atomicFile.cjs`, `scripts/api/envStore.js` & `scripts/api/runHistory.js`: Config symlink preservation, rolling account-file backups, and persistent lifetime account statistics.
- `scripts/api/windowsScheduler.js`, `windows/tray/` & `windows/installer/`: Windows local scheduler, native tray, self-contained staging, and installer.
- `compose.yaml` & `Dockerfile.cn`: Containerized orchestration with accelerated mirror support.

### 2. Modification Rules

1. **Never alter log markers without updating `scripts/api/logParser.js`**.
2. **Preserve data quality when falling back**. Dashboard lookup uses regional Flyout HTTP, browser `page.request`, legacy Rewards API, then an unverified compatible object. DOM/React balance probes are separate. Unknown quotas are not completed `0/0`; unknown balances cannot establish earnings. Handle unavailable data with a controlled error when a task needs verified inputs.
3. **Reset state per account**. Balances, activity context, and fallback flags must not leak between accounts. DEBUG activity responses and cumulative reading/search summaries must not double-count gains.
4. **Keep login maintenance independent**. `POST /accounts/:index/login` selects one account, validates upstream balance and search quotas before saving each platform, and exits after success or failure. Set `mode: "login"` before logs; exclude maintenance from earnings history, account statistics, and task notifications. Failed cleanup must not overwrite an old session.
5. **Verify code changes with `npm run build` and `npm test`**. Run `npm run test:log-parser` for log changes; use performance/preview checks when those paths change. Documentation-only edits need formatting and source/link checks.
6. **Do not modify `.env` or check in credentials, session cookies, production logs, or diagnostic artifacts**. Update `CHANGELOG.md` and relevant user/API/agent guidance alongside behavior changes.
7. **Preserve Docker config links and lifetime statistics**. Config writes use `scripts/atomicFile.cjs` to replace the real target. `scripts/api/runHistory.js` persists bounded records and independent account totals; import retained legacy points history without double counting, and exclude login maintenance from totals. Back up the old container's active root config before recreating it. Verify repeated restarts with synthetic settings/history and retain mounted `config/` and `sessions/`.
8. **Keep proxy addresses and connection outcomes accurate**. Use `formatProxyAddress()` for full protocol/host/effective-port display, with credentials removed. HTTP CONNECT can access HTTPS targets; `https://` means a TLS proxy endpoint. Own handshake socket errors and cancellation. Return `IP_ECHO_UNAVAILABLE` when Bing is reachable but no echo IP was obtained. Run proxy, HTTP and WebUI regression tests when these paths change.

9. **Keep account identity and Windows stop semantics stable**. Lifetime/history joins use case-insensitive email keys while preserving display casing. Windows normal stop must attempt process-tree termination without `/F`; reserve `/F` for explicit force or timeout.
10. **Refresh account-file recovery data**. Each successful `config/accounts.env` write refreshes `.bak`, and unreadable primary files fall back to the latest backup. Never log, commit, or package the credential contents.
11. **Treat Windows as a first-class target without changing Linux data contracts**. The tray sets `MRS_APP_DIR` and `MRS_DATA_DIR`; Windows schedules return `application: "windows-scheduler"`, while Linux Docker continues to use cron. Run Go tray tests and Windows package smoke checks when those files change.

12. **Keep the Windows 4.3.4 timing migration one-time and scoped**. `scripts/main/windowsTiming.cjs` runs before API startup, changes only task timing/concurrency fields, and marks `config/windows-timing-20261207.json` after successful atomic config persistence. Preserve unrelated configuration, account files, sessions and history, and never reapply the preset over later user edits. New search/read defaults are 15–35 / 30–75 seconds; advanced environment overrides still take precedence.

13. **Preserve the 2026-12-08 upstream patch contracts**. UrlReward alone uses `pageRouterStateTree`; verified balances still establish earnings. Activity wrappers report `executed` so empty stages skip gaps and submitted work retains its interval. A check-in failure continues later tasks, preserves verified earnings, and reaches account history, summaries and retry selection as an error. `activity.p` never substitutes for a verified balance. Keep ServerChan configuration in the schema and warning output free of credentials.

14. **Preserve the 4.3.5 humanize defaults and explicit choices**. New or missing `humanize` / `enabled` defaults on; retain explicit `false` and custom policy values. Defaults are weekday 12:00–14:30 quiet hours in process-local time, search ratio 0.85–1, reading 7–10 articles and `skipWhenCompletedToday=false`. Random scrolling/clicking are independent search settings. Verify with `humanizeDefaults.test.js`; enabling an existing explicitly disabled deployment is a separate configuration change.

15. **Keep the three review corrections and logging contracts**. Check-in estimates ignore `last_updated` and include day seven; duplicate responses cannot overwrite the current balance baseline; forecasts include verified gains from partially failed accounts but exclude unknown balance placeholders. Preserve log/statistics markers. Log files use local `YYYY-MM-DD HH:mm:ss.SSS`, summaries use local seconds, and dated logs retain 90 days. The example enables DEBUG while missing-config fallback stays off. Record actual final checks, EXE `MicrosoftRewardsAssistant-Setup-v4.3.5.exe`, GitHub revision and deployment separately; the prior 214-test run is not verification of the new defaults.

AI handoff uses the current checkout and repository documentation. The standalone offline AI distribution has been withdrawn.
