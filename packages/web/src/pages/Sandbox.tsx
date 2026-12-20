import { useState } from "react";
import { SandboxAgents } from "./SandboxAgents";
import { SandboxBacktest } from "./SandboxBacktest";

export function Sandbox() {
  const [tab, setTab] = useState<"agents" | "backtest">("agents");
  if (tab === "backtest") {
    return (
      <div className="sand-host" data-testid="sandbox">
        <div className="agents-toggle-float">
          <div className="agents-toggle" role="tablist" aria-label="Sandbox views">
            <button type="button" role="tab" aria-selected={false} onClick={() => setTab("agents")} data-testid="tab-agents">My agents</button>
            <button type="button" role="tab" aria-selected={true} className="on" data-testid="tab-backtest">Backtest</button>
          </div>
        </div>
        <SandboxBacktest />
      </div>
    );
  }
  return <SandboxAgents tab={tab} onTab={setTab} />;
}
