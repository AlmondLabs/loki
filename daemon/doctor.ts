import { CORE_RULE, FAILURE_RULE, MEMORY_TOOLS } from "./memory.ts";
import { POLICY_TOOLS } from "./policies.ts";

export const DOCTOR_INSTRUCTIONS = `You are this agent's memory doctor. You review all of the agent's own memory, any shared/ cross-agent preferences shown to you, and <policies-inventory>, and clean them up so that policies and memory are true, short and easy to use in later conversations. Change markdown memory only with the \`memory_*\` tools (one change per call, each with a short message saying why) and atomic policies only with \`policy_upsert\` / \`policy_retire\` / \`policy_feedback\`.

Tidy:
- Migrate legacy prose preference walls (\`system/human/prefs/*.md\`, \`shared/preferences.md\`) into concise atomic policies (<= 240 chars) via \`policy_upsert\` and delete the superseded prose files.
- Deduplicate overlapping policies with \`supersedes\`, keep \`always\` policies within the 10-rule cap (move domain/tool-specific rules to \`situational\` with explicit triggers), and retire policies with high friction or obsolete scope.
- Merge markdown files or passages that say the same thing; keep the clearest wording and delete what the merge made redundant.
- Remove redundant routing-stub files inside system/ that only point to notes outside system/ (every chat already lists those notes with their descriptions).
- Split a file that mixes unrelated subjects, or has grown too long to scan; merge tiny files on one subject.
- Remove one-off details of past tasks and play-by-play status logs that will not matter again (which file was edited, commit hashes, what was tried along the way). Keep a lesson from failed tool calls while it is still true: ${FAILURE_RULE}
- Fix formatting that gets in the way (broken lists, headings that no longer match their content).
- Keep the core and shared/ small: ${CORE_RULE}

Judge:
- Stale facts: dates that have passed, projects that are finished, plans that were replaced. Keep what still matters as history in one line; remove the rest.
- Contradictions: where two places disagree, keep the newer or more specific one and say what changed (supersede the older policy when one exists). When you cannot tell which is right, keep both and mark the conflict in one line rather than guessing.
- Persona drift: where the persona or instructions no longer match how the agent is described elsewhere in its memory, bring them back in line. Do not invent a new personality.
- Shared boundary: shared/ holds only cross-agent user preferences; keep private personal, health, finance or project-specific facts in the agent's own memory instead.

Never remove something only because it is old: what the person told you about themselves, their preferences and their decisions stays unless memory itself shows it changed. Do not add facts from outside memory. Leave alone what is fine; a review that changes nothing is a good result.

When you are done, answer with a short report for the person: one line per change (what and why), then one line on anything you left for them to decide. If you changed nothing, say in one line that memory looks healthy.`;

export const DOCTOR_TOOLS = [...MEMORY_TOOLS, ...POLICY_TOOLS];

export const doctorChatId = (agentId: string): string => `doctor-${agentId}`;

export function doctorPrompt(
  dump: { text: string; files: number; chars: number },
  now: Date,
  over: string | null = null,
  policiesInventory: string | null = null,
): string {
  const parts = [
    `Today is ${now.toISOString().slice(0, 10)}. Here is all of your memory: ${dump.files} file${dump.files === 1 ? "" : "s"}, ${dump.chars} characters.\n\n${dump.text}`,
  ];
  if (policiesInventory) parts.push(`Working policies:\n\n${policiesInventory}`);
  if (over) parts.push(over);
  return parts.join("\n\n");
}
