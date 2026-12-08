---
description: Post my PR to #pull-requests-frontend (current branch's PR, or a PR URL)
---

Post a pull request to Slack #pull-requests-frontend (channel ID `C0319PNTVGU`). Arguments: $ARGUMENTS

1. **Find the PR.**
   - If the arguments contain a GitHub PR URL, use it: `gh pr view <url> --json url,state,isDraft`.
   - Otherwise use the current branch's PR: `gh pr view --json url,state,isDraft`. If there is none, say so and stop.
2. **Check it.** Stop without posting if:
   - the repo owner in the URL isn't `PoplCo` (case-insensitive), or
   - the PR is merged or closed.
   If it's a draft, post anyway and mention that it's a draft in your reply to me.
3. **Skip duplicates.** Read the channel's last 30 messages with slack_read_channel. If that exact PR URL was already posted there in the last 24 hours, don't post again; tell me when and by whom it was posted.
4. **Post** with slack_send_message to `C0319PNTVGU`, using exactly this message and nothing else:
   `<!here> <PR URL>`
   Don't add a title, summary or emoji.
5. Reply with one line: the PR URL and the Slack message link.
