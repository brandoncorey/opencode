---
description: Draft my standup from Slack, ClickUp and Avoma activity
---

Draft my standup update. Time window: $ARGUMENTS

If no time window was given, use the previous working day (Friday when today is Monday). Resolve the window to concrete dates with clickup_get_user's current_time before querying anything.

Gather, in parallel where possible:

1. **ClickUp**: tasks assigned to me that were closed, changed status, or updated in the window, plus tasks assigned to me that are in progress or due in the next two working days. Note anything overdue.
2. **Slack**: messages I sent in the window (look up my user ID with slack_read_user_profile, then search with from: and after:/before: filters, including private channels and DMs). Pull out decisions, handoffs, things I shipped or reviewed, and open questions I'm waiting on. Ignore small talk.
3. **Avoma**: meetings I attended in the window, with a one-line takeaway or action item for each that matters.

Then write the standup in this format, short enough to paste into Slack:

**Yesterday**
- ...

**Today**
- ...

**Blockers**
- ... (or "None")

Rules:
- Write in first person, in plain language, one line per item. Merge duplicates across sources.
- Link ClickUp tasks inline with the task name as the link text.
- Base "Today" on in-progress and due-soon tasks plus open threads from Slack; don't invent plans.
- Only list a blocker when something is actually waiting on someone else or stuck.
- If a source fails or isn't connected, say which one and continue with the rest.
- Don't post anything anywhere. Just show me the draft.
