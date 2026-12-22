/** Tokens copied from packages/web/src/pilot-theme.css. */
export const colors = {
  bg: "#000000",
  bgDeep: "#000000",
  card: "#111112",
  cardAlt: "#1A1B1E",
  raised: "#1A1B1E",
  dropdown: "#1D1F21",
  emphasized: "#2A2C32",
  hairline: "rgba(255,255,255,0.07)",
  hairlineStrong: "rgba(255,255,255,0.125)",
  field: "rgba(255,255,255,0.09)",
  bone: "#F4F4F5",
  mute: "#979899",
  dim: "#76787F",
  fire: "#F2F2F3",
  ink: "#161618",
  ember: "#F2F2F3",
  phoenix: "#F69F45",
  profit: "#3CE362",
  loss: "#FF4953",
  white: "#FFFFFF",
  knight: "#F1F1F4",
  lock: "#E7C36A",
} as const;

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radius = {
  sm: 7,
  md: 8,
  lg: 10,
  card: 10,
  pill: 999,
} as const;

export const fonts = {
  pixel: "GeistPixel-Circle",
  sans: "Inter",
  sansMed: "Inter-Medium",
  sansSemibold: "Inter-SemiBold",
  mono: "Menlo",
} as const;
