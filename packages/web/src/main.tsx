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

function Root() {
  return (
    <>
      <App />
    </>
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
