# Perabel branch and deployment policy

- Start each Codex task from the current remote `develop` branch, never from master.
- Create an isolated `codex/<task>` branch (Claude: `claude/<task>`). Do not include unrelated local edits.
- Test, commit with `codex: 작업 내용`, push the task branch, and open a PR targeting develop. Do not merge or push directly to master/develop without explicit approval.
- After integrated validation on develop.perabel.net, release using a reviewed develop -> master PR. Production is perabel.net (existing front.perabel.net redirect remains).
- Development and production checkouts, Compose projects, DB, NATS, secrets and published ports are separate. Keep secrets out of git.
- Record results, PRs, and any blockers under Perabel > Codex in Notion.
