const PATHS = {
  home: 'M3 11.5 12 4l9 7.5M5.5 10v10h13V10M10 20v-5h4v5',
  spark: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 17v4M17 19h4',
  pool: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 5a3 3 0 0 1 0 6M18 14.5a6 6 0 0 1 3.5 5.5',
  scooter: 'M5 19a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM19 19a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM7.5 16.500H15l2-8h-3M17 8.500l2 5.500M4 11h6v3',
  wallet: 'M4 7h15a1.500 1.500 0 0 1 1.500 1.500v10A1.500 1.500 0 0 1 19 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12v3M16 13.500h1',
  table: 'M4 9h16M12 9v11M8 20h8M7 4v2M12 3v3M17 4v2',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5',
  cap: 'M2 9l10-5 10 5-10 5zM6 11.500V17c3 2.500 9 2.500 12 0v-5.500M22 9v6',
  store: 'M4 10v10h16V10M3 10l2-6h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0zM10 20v-5h4v5',
  tools: 'M14 6a4 4 0 0 0 5 5l-9 9a2.100 2.100 0 0 1-3-3l9-9a4 4 0 0 1-2-2zM14 6a4 4 0 0 1 5-2l-3 3 1 2 2 1 3-3',
  pin: 'M12 21s7-6 7-11.500a7 7 0 0 0-14 0C5 15 12 21 12 21zM12 12a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  star: 'M12 3.500l2.600 5.300 5.900.900-4.300 4.100 1 5.800-5.200-2.700-5.200 2.700 1-5.800-4.300-4.100 5.900-.900z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  bowl: 'M3 12h18a9 9 0 0 1-18 0zM8 4c-1.500 2 1.500 3 0 5M13 3c-1.500 2 1.500 4 0 6M7 21h10',
  menu: 'M5 12h.010M12 12h.010M19 12h.010',
  plus: 'M12 5v14M5 12h14',
  back: 'M15 5l-7 7 7 7',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = 'h-5 w-5', filled = false }: { name: IconName; className?: string; filled?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={name === 'menu' ? 3.5 : 2} strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  );
}