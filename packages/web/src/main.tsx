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

// A phone on its side and a small tablet are a little too wide for the phone layout and too narrow for the desktop one:
// they are shown at 820, where everything has its place.
const side = matchMedia("(orientation:landscape)");
const fitPhone = () => {
  const w = (side.matches ? Math.max : Math.min)(screen.width, screen.height), fit = navigator.maxTouchPoints > 0 && w > 820 && w <= 960;
  document.querySelector('meta[name="viewport"]')?.setAttribute("content", `width=${fit ? 820 : "device-width, initial-scale=1"}, viewport-fit=cover`);
};
fitPhone();
side.addEventListener("change", fitPhone);

// A tab left open over a deploy asks for a page file that is gone: load the new site once.
addEventListener("vite:preloadError", (e) => {
  const at = Number(sessionStorage.getItem("garuda.reloaded") ?? 0);
  if (Date.now() - at < 60_000) return;
  sessionStorage.setItem("garuda.reloaded", String(Date.now()));
  e.preventDefault();
  location.reload();
});

// The knight of the first screen: on its way before the page asks for it.
if (location.pathname === "/") new Image().src = "/art/worlds/fusion/hero.webp?v=12";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Root />
    </BrowserRouter>
  </StrictMode>,
);

installSlidingIndicators();
