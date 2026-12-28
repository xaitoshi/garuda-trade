import { Link, useLocation } from "react-router-dom";
import { pageOf } from "../lib/nav";

/** The tabs of the current section, in the same spot on every page. Sections with one page have none. */
export function SectionNav() {
  const here = pageOf(useLocation().pathname);
  if (!here || here.section.pages.length < 2) return null;
  return (
    <nav className="sn" aria-label={here.section.label} data-testid="section-nav">
      <div>
        {here.section.pages.map(([path, label]) => (
          <Link key={path} to={path} className={path === here.path ? "on" : ""} aria-current={path === here.path ? "page" : undefined}>{label}</Link>
        ))}
      </div>
    </nav>
  );
}
