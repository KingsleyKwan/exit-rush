let agentSeq = 0;
let groupSeq = 0;

/** v0.7: reset per Sim (agent ids feed wander phase) so runs are seed-deterministic. */
export function resetAgentIds(): void {
  agentSeq = 0;
  groupSeq = 0;
}

export function nextAgentId(): number {
  return ++agentSeq;
}

export function nextGroupId(): number {
  return ++groupSeq;
}
