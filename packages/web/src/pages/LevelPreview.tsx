import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CeremonyOverlay } from "../components/Ceremony";
import { PREVIEW_CEREMONY, type Ceremony } from "../lib/ceremony";

/** QA route. Renders a ceremony and writes nothing. */
export function LevelPreview() {
  const [params] = useSearchParams();
  const [open, setOpen] = useState(true);
  const ceremony = useMemo<Ceremony>(() => {
    if (params.get("kind") === "funded") {
      return { ...PREVIEW_CEREMONY, id: "preview-funded", kind: "funded", fromTier: "squire", fromLevel: 0, fromSize: 5000, toTier: "squire", toLevel: 1, toSize: 5000 };
    }
    if (params.get("kind") === "unlock") {
      return { ...PREVIEW_CEREMONY, id: "preview-unlock", kind: "unlock", fromTier: "none", fromLevel: 0, fromSize: 0, toTier: "squire", toLevel: 1, toSize: 5000 };
    }
    return PREVIEW_CEREMONY;
  }, [params]);
  return (
    <main data-testid="level-preview">
      <div className="eyebrow">Preview</div>
      <h1 className="pt">Level-up ceremony</h1>
      <p className="mute">This page does not write to an account. Share opens an X intent and does not post.</p>
      <button className="btn btn-fire" type="button" onClick={() => setOpen(true)} data-testid="preview-open">Play</button>
      {open && <CeremonyOverlay preview ceremony={ceremony} onClose={() => setOpen(false)} />}
    </main>
  );
}
