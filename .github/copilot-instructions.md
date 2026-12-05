# GitHub Copilot Instructions for Microsoft Rewards Script

- Read [AI-HANDOFF.md](../AI-HANDOFF.md) and [the current update guide](../RELEASE_NOTES_20261205.md) for persistence, Windows packaging, proxy testing and complete-address display contracts. Use the current checkout and repository docs for handoff; the offline AI distribution has been withdrawn.
- This is a TypeScript project targeting Node.js >= 24.
- Use ES modules syntax and ensure all types are strictly compatible with TypeScript 5.x/6.x.
- Do not introduce native dependencies that break in Docker or Windows without fallbacks.
- Preserve case-insensitive internal email joins, rolling `accounts.env.bak` recovery, and non-forced Windows process-tree shutdown semantics.
- The packaged Windows tray sets `MRS_APP_DIR` and `MRS_DATA_DIR`; Linux Docker must continue to use cron while Windows returns `application: "windows-scheduler"`.
- When generating point calculation logic, always handle null/undefined safely using `?.` and fallback to 0.
- Ensure log lines emitted by `this.logger.info()` match the regular expressions in `scripts/api/logParser.js`.
