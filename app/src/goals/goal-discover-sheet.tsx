import { useState } from "react";
import { Button, Meta, Sheet, SheetFooter, SheetHeader } from "../components";
import { GOAL_SUBROW } from "./goal-detail";

export function GoalDiscoverSheet({
  agents,
  initialAgentId,
  onStart,
  onClose,
}: {
  agents: ReadonlyArray<{ id: string; name: string }>;
  initialAgentId: string | null;
  onStart: (agentId: string) => Promise<void>;
  onClose: () => void;
}) {
  const [starting, setStarting] = useState<string | null>(null);

  const pick = async (agentId: string) => {
    if (starting) return;
    setStarting(agentId);
    try {
      await onStart(agentId);
    } finally {
      setStarting(null);
    }
  };

  return (
    <Sheet label="Discover goals" onClose={onClose} width={420} top="14vh" scroll>
      <SheetHeader
        title="Discover goals"
        note="Choose which agent to map your short, medium, and long term goals with. Any goals you save are shared across all agents."
        onClose={onClose}
      />

      <div className="grid gap-1 px-5 py-4">
        {agents.map((agent) => (
          <button key={agent.id} type="button" className={GOAL_SUBROW} disabled={Boolean(starting)} onClick={() => void pick(agent.id)}>
            <span className="loki-truncate">{agent.name}</span>
            {starting === agent.id ? <Meta>Starting…</Meta> : agent.id === initialAgentId ? <Meta>Default</Meta> : null}
          </button>
        ))}
      </div>

      <SheetFooter>
        <Button size="sm" onClick={onClose} disabled={Boolean(starting)}>
          Cancel
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
