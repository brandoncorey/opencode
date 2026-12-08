# opencode

My [OpenCode](https://opencode.ai) config. Clone to `~/.config/opencode`.

- `opencode.json`: MCP servers, plugins and web search.
- `cli.json`: TUI settings. Leader is `ctrl+space`; `cmd+h/j/k/l` move focus between panes.
- `commands/`: custom slash commands (`/standup`, `/steward`, `/pr-backend`, `/pr-frontend`). The `/pr-*` commands post `@here <PR url>` to the team PR channels for the current branch's PR or a given URL.
- `plugins/pr-preview/`: a collapsible GitHub PR panel. `/pr [number|branch|url]` or `<leader>p` to toggle. Shows title, link, branch and base, merge status, CI checks, reviews with line comments, conversation comments and changed files. Press `yy` in the panel to copy the PR link. Needs the `gh` CLI.

The Slack MCP server reads `SLACK_MCP_CLIENT_ID` and `SLACK_MCP_CLIENT_SECRET` from the environment.
