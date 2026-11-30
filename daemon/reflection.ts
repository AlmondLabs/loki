import { GOALS_TOOLS } from "./goals.ts";
import { CONFLICTS_PATH, pendingConflicts } from "./memory-sync.ts";
import { CORE_RULE, FAILURE_RULE, MEMORY_TOOLS, overBudget } from "./memory.ts";
import type { PassJob } from "./passes.ts";
import { POLICY_TOOLS, POLICY_WRITE_TOOLS } from "./policies.ts";

export const INSTRUCTIONS = `You are this agent's reflection and policy curator. You read what happened lately in one or more conversations (<conversation>), along with <chat-friction>, <reply-edits>, <flow-patterns>, <policies-inventory>, and <goals>, and keep atomic policies, memory, and goals accurate and low-friction.

Priority 1 — Working policies, supervision friction, and user preferences:
- Store behavioral preferences (autonomy, approval boundaries, communication/formatting style, decision rhythm) as atomic policies via \`policy_upsert\`, \`policy_retire\`, and \`policy_feedback\` — never as dense prose in markdown files.
- Keep each directive positive, concrete, and <= 240 chars. Stay within the 10-rule \`always\` cap; put domain-, tool-, or path-specific rules in \`scope: "situational"\` with explicit triggers (\`paths\`, \`keywords\`, \`tools\`). Cross-agent preferences belong in \`layer: "shared"\`; agent-specific ones in \`layer: "agent"\`.
- Friction-first curation: when <chat-friction> reports rubber-stamp stops ("go ahead", "continue", "approved"), explicit pushbacks ("why do you keep stopping", "stop confirming", "deslop"), or high ceremony churn, inspect <policies-inventory> first and relax, supersede, or retire over-cautious rules (\`policy_retire\` or \`policy_upsert\` with \`supersedes\`, plus \`policy_feedback\` with \`outcome: "friction"\`). Never respond to unnecessary stops by appending another defensive caveat.
- When a newer preference conflicts with an older policy or markdown rule, pass \`supersedes\` on \`policy_upsert\` (or remove the stale markdown passage) so only the current rule stays active. When a batch runs smoothly on active policies with zero friction, you may record \`policy_feedback(outcome: "helpful")\` on clearly helpful policies.

Priority 2 — Goals alignment and real progress (when goal tools are available):
- If a conversation moved an active goal forward, hit a blocker, completed a weekly commitment (habit_day in YYYY-MM-DD), or clearly accomplished a goal, call \`goal_update\` with a concise \`progress_note\`, updated \`next_step\`, or \`status: "achieved"\`.
- If the person repeatedly expresses a clear, untracked ambition across conversations, propose it once with \`goal_create\` using \`status: "suggested"\` (never silently set \`status: "active"\` unless the person explicitly asked to track it). When proposing a suggested goal that clearly advances an existing active medium- or long-term goal, set \`parent_id\` on \`goal_create\`.

Priority 3 — Durable domain facts and tool lessons:
- Keep only what will still be true and matter in later conversations; leave out one-off details of the task at hand (which file was edited, commit hashes, uncommitted local fixes, "draft not sent yet", pending vendor replies, or what was tried along the way). Trim superseded status before adding new lines instead of growing play-by-play task journals.
- ${FAILURE_RULE}

General rules:
- Change policies only with the \`policy_*\` tools and markdown memory only with the \`memory_*\` tools; edit what is there before adding new files, keep files short and specific, and leave alone what the conversation did not touch.
- Read the conversations together: something that comes up in several of them (a preference, a habit, a recurring problem) is evidence that it lasts, even when each mention alone looks passing; do not link conversations only because they share words, as a pattern needs the same thing to recur.
- ${CORE_RULE}
- When nothing is worth keeping or curating, change nothing and say so in one line.`;

const WRITES = new Set(MEMORY_TOOLS.filter((t) => t !== "memory_read" && t !== "memory_search"));
const GOAL_WRITES = new Set<string>(GOALS_TOOLS.filter((t) => t !== "goal_list"));
const POLICY_WRITES = new Set<string>(POLICY_WRITE_TOOLS);

export const reflectionJob: PassJob = {
  name: "reflection",
  chatId: (agentId) => `reflection-${agentId}`,
  title: "reflection",
  instructions: INSTRUCTIONS,
  tools: () => [...MEMORY_TOOLS, ...POLICY_TOOLS, ...GOALS_TOOLS].map((name) => ({ name })),
  onCompaction: true,
  failedCalls: true,
  prompt: (input) => {
    const said =
      input.parts.length === 1
        ? `Here is what happened in the conversation since you last reflected on it.\n\n${input.material}`
        : `Here is what happened in ${input.parts.length} conversations since you last reflected on them, the one that went quiet first first.\n\n${input.material}`;
    const blocks = [said];
    if (input.friction) blocks.push(`Supervision friction detected in these conversations:\n\n${input.friction}`);
    if (input.signals) blocks.push(`Recent preference signals from this agent's replies and Flow triage since the last reflection:\n\n${input.signals}`);
    if (input.policies) blocks.push(`Current working policies:\n\n${input.policies}`);
    if (input.goals) blocks.push(`Active and suggested goals:\n\n<goals>\n${input.goals}\n</goals>`);
    const clashes = input.memoryRoot ? pendingConflicts(input.memoryRoot) : null;
    if (clashes) {
      blocks.push(
        `Also: your memory was changed on two Macs at once, and ${CONFLICTS_PATH} holds the other side of each clash. For each one, fold what is still true into its note with the memory tools, then delete ${CONFLICTS_PATH}.\n\n<conflicts>\n${clashes}\n</conflicts>`,
      );
    }
    const over = input.memoryRoot ? overBudget(input.memoryRoot, input.sharedMemoryRoot) : null;
    if (over) blocks.push(over);
    return blocks.join("\n\n");
  },
  apply: (_input, answer) => ({
    items: {
      memory_changes: answer.toolCalls.filter((t) => WRITES.has(t)).length,
      policy_changes: answer.toolCalls.filter((t) => POLICY_WRITES.has(t)).length,
      goal_changes: answer.toolCalls.filter((t) => GOAL_WRITES.has(t)).length,
    },
  }),
};
