import type { ImageSourcePropType } from "react-native";
import type { ArtKey, ArtState } from "./battle";

const KNIGHTS: Record<string, ImageSourcePropType> = {
  "1-active": require("../../assets/art/knights/1-active.png"),
  "1-wounded": require("../../assets/art/knights/1-wounded.png"),
  "1-victory": require("../../assets/art/knights/1-victory.png"),
  "1-dormant": require("../../assets/art/knights/1-dormant.png"),
  "2-active": require("../../assets/art/knights/2-active.png"),
  "2-wounded": require("../../assets/art/knights/2-wounded.png"),
  "2-victory": require("../../assets/art/knights/2-victory.png"),
  "2-dormant": require("../../assets/art/knights/2-dormant.png"),
  "3-active": require("../../assets/art/knights/3-active.png"),
  "3-wounded": require("../../assets/art/knights/3-wounded.png"),
  "3-victory": require("../../assets/art/knights/3-victory.png"),
  "3-dormant": require("../../assets/art/knights/3-dormant.png"),
  "4-active": require("../../assets/art/knights/4-active.png"),
  "4-wounded": require("../../assets/art/knights/4-wounded.png"),
  "4-victory": require("../../assets/art/knights/4-victory.png"),
  "4-dormant": require("../../assets/art/knights/4-dormant.png"),
  "pixel-active": require("../../assets/art/knights/pixel-active.png"),
  "pixel-wounded": require("../../assets/art/knights/pixel-wounded.png"),
  "pixel-victory": require("../../assets/art/knights/pixel-victory.png"),
  "pixel-dormant": require("../../assets/art/knights/pixel-dormant.png"),
};

export const PHOENIX_ART = require("../../assets/art/phoenix/dotted.png") as ImageSourcePropType;
export const LOGO_MARK = require("../../assets/brand/garuda-mark.png") as ImageSourcePropType;
export const LOGO_WHITE = require("../../assets/brand/logo-white.png") as ImageSourcePropType;

export function knightArt(level: ArtKey, state: ArtState): ImageSourcePropType {
  return KNIGHTS[`${level}-${state}`] ?? KNIGHTS["1-active"]!;
}
