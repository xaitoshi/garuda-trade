/** One set of line icons, 24x24, drawn with the text colour. They sit beside a label and never replace it. */
const PATH = {
  wallet: "M4 7.5A2.5 2.5 0 0 1 6.5 5H17v3M4 7.5V17a2.5 2.5 0 0 0 2.5 2.5H20V8H6.5A2.5 2.5 0 0 1 4 7.5ZM16.5 13.7h.01",
  gift: "M4 11h16v9H4zM3 7.5h18V11H3zM12 7.5V20M12 7.5S11 3.5 8.5 3.5a2 2 0 0 0 0 4ZM12 7.5s1-4 3.5-4a2 2 0 0 1 0 4Z",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5",
  exit: "M14 4H5v16h9M10 12h10M17 8.5l3.5 3.5-3.5 3.5",
  agent: "M5 9h14v10H5zM12 9V5M9 14h.01M15 14h.01M12 4.5h.01M2.5 13v2.5M21.5 13v2.5",
  knight: "M12 3 5 6v6c0 4.4 3 7.7 7 9 4-1.3 7-4.6 7-9V6ZM8.5 11h7M12 11v6",
  flag: "M5 21V4h12l-2.5 4L17 12H5",
  rules: "M7 3.5h10v17H7zM10 8h4M10 12h4M10 16h2",
  markets: "M4 20V10M10 20V4M16 20v-8M21 20H3",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.7M12 16.8h.01",
  coin: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM14.5 9.3c-.6-.8-1.5-1.2-2.6-1.2-1.5 0-2.6.7-2.6 1.9 0 2.7 5.4 1.2 5.4 3.9 0 1.2-1.2 2-2.8 2-1.2 0-2.2-.4-2.8-1.3M12 6.5v11",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  chart: "M4 4v16h16M8 15l3.5-4 3 2.5L20 8",
  podium: "M3 20v-6h6v6M9 20V8h6v12M15 20v-9h6v9M2 20h20",
  chat: "M4 5h16v11H10l-4.5 4v-4H4Z",
  pin: "M12 21s6.5-6 6.5-11a6.5 6.5 0 0 0-13 0c0 5 6.5 11 6.5 11ZM12 12.3a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6Z",
  trophy: "M8 4h8v6a4 4 0 0 1-8 0ZM8 6H4.5c0 3 1.5 4.5 3.7 4.8M16 6h3.5c0 3-1.5 4.5-3.7 4.8M12 14v3.5M8.5 20h7",
  code: "M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5",
  target: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 12h.01",
  calendar: "M4.5 6h15v14h-15zM4.5 10.5h15M8.5 3.5V7M15.5 3.5V7",
  scales: "M12 4v16M7.5 20h9M5 7h14M5 7l-2.5 6h5ZM19 7l-2.5 6h5Z",
  sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4",
  shield: "M12 3 5 6v6c0 4.4 3 7.7 7 9 4-1.3 7-4.6 7-9V6ZM12 8.5v4M12 15.5h.01",
  split: "M12 3.5v8.5h8.5A8.5 8.5 0 1 1 12 3.5ZM15.5 4.2a8.5 8.5 0 0 1 4.3 4.3h-4.3Z",
  echoes: "M4 12h2.5M9 7.5v9M12.5 4.5v15M16 8.5v7M19.5 11v2",
  book: "M4 6h9M4 10h6M4 14h12M4 18h8M19 5v14",
  clock: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM12 7.5V12l3 2",
} as const;
export type IconName = keyof typeof PATH;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg className="ic-l" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={PATH[name]} /></svg>;
}
