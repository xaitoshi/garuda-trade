import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./styles.css";
import "./app.css";
import "./landing.css";
import "./pilot-theme.css";
import "./pilot-terminal.css";
import "./battle.css";
import "./calledit.css";
import "./early.css";
import "./sandbox.css";
import "./agents.css";
import "./ceremony.css";
import "./social.css";
import "./landing-dots.css";
import "./miniapp.css";
import "./echoes.css";
import "./terminal-hud.css";
import "./polish.css";
import "./fire.css";
import "./trade.css";
import "./funnel.css";
import { App } from "./App";
import { installSlidingIndicators } from "./lib/slide";
import { css, world } from "./worlds/fusion";
import { WorldContext } from "./worlds/world";

// The design of the site. Its stylesheet goes last, over the base ones, and before the first paint.
document.documentElement.dataset.world = "fusion";
document.head.append(Object.assign(document.createElement("style"), { id: "world-css", textContent: css }));

function Root() {
  return (
    <WorldContext.Provider value={world}>
      <App />
    </WorldContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Root />
    </BrowserRouter>
  </StrictMode>,
);

installSlidingIndicators();
