export const LOCATIONS = [
  { id: 'gid://shopify/Location/1000000001', name: 'Factory' },
  { id: 'gid://shopify/Location/1000000002', name: 'Shop' },
];

const KEY = 'ea-stock-location';

export function loadLocation() {
  try {
    const saved = localStorage.getItem(KEY);
    if (LOCATIONS.some((l) => l.id === saved)) return saved;
  } catch { /* storage blocked */ }
  return LOCATIONS[0].id;
}

export function saveLocation(id) {
  try { localStorage.setItem(KEY, id); } catch { /* storage blocked */ }
}
