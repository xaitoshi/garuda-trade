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
import "./ceremony.css";
import "./landing-dots.css";
import "./miniapp.css";
import "./echoes.css";
import "./terminal-hud.css";
import { App } from "./App";
import { installSlidingIndicators } from "./lib/slide";
import { Analytics } from "@vercel/analytics/react";
import { useLocation } from "react-router-dom";

function Root() {
  const { pathname } = useLocation();
  const mini = pathname === "/m" || pathname.startsWith("/m/");
  return (
    <>
      <App />
      {!mini && <Analytics />}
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
