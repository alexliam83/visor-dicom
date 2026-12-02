// Trazos SVG (24×24) de los iconos de la barra, los mismos del diseño.
export const ICONS = {
  wl: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 3v18',
  pan: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
  zoom: 'M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM20 20l-4-4M8 11h6M11 8v6',
  scroll: 'M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4',
  mag: 'M10 4a6 6 0 1 0 0 12a6 6 0 0 0 0-12zM20 20l-5.5-5.5',
  len: 'M5 19L19 5M5 19v-4M5 19h4M19 5h-4M19 5v4',
  ang: 'M4 20h16M4 20L16 6M10 20a6 6 0 0 0-2-4.5',
  cobb: 'M3 7l8 3M21 7l-8 3M3 17l8-3M21 17l-8-3',
  ell: 'M12 5c5 0 9 3 9 7s-4 7-9 7-9-3-9-7 4-7 9-7z',
  rect: 'M4 6h16v12H4z',
  free: 'M4 15c2-6 6-9 9-7s1 6 4 6 3-3 3-3',
  probe: 'M12 3v6M12 15v6M3 12h6M15 12h6',
  arrow: 'M5 19L19 5M19 5h-7M19 5v7',
  bidir: 'M4 12h16M12 5v14M4 12l3-3M4 12l3 3M20 12l-3-3M20 12l-3 3',
  inv: 'M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18',
  rot: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  flip: 'M12 3v18M8 7l-5 5 5 5zM16 7l5 5-5 5z',
  flipv: 'M3 12h18M7 8l5-5 5 5zM7 16l5 5 5-5z',
  reset: 'M4 4v6h6M5 15a8 8 0 1 0 1-8.5L4 10',
  erase: 'M4 20h16M7 16l-3-3 9-9 6 6-6 6zM9 9l6 6',
  mpr: 'M12 3v18M3 12h18M7 7h10v10H7z',
  '3d': 'M12 2l9 5v10l-9 5-9-5V7zM12 12l9-5M12 12v10M12 12L3 7',
  sync: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  tags: 'M4 4h7l9 9-7 7-9-9zM8 8h.01',
  system: 'M3 5h18v11H3zM8 20h8M12 16v4',
  light: 'M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  dark: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
  play: 'M7 5l12 7-12 7z',
  pause: 'M7 5h3v14H7zM14 5h3v14h-3z',
};

export function icon(name, size = 18) {
  const fill = name === 'play' || name === 'pause';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"></path></svg>`;
}
