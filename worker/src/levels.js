import { adminGraphql } from './shopify.js';

const LEVELS = `query($ids: [ID!]!, $loc: ID!) { nodes(ids: $ids) { ... on InventoryItem { id
  inventoryLevel(locationId: $loc) { quantities(names: ["available", "on_hand"]) { name quantity } } } } }`;

export const quantity = (level, name) => level?.quantities.find((x) => x.name === name)?.quantity ?? null;

/** @returns {Promise<Map<string, {available:number, onHand:number}|null>>} null = not stocked at the location */
export async function readLevels(env, ids, locationId, fetchImpl) {
  const unique = [...new Set(ids)];
  const out = new Map(unique.map((id) => [id, null]));
  for (let i = 0; i < unique.length; i += 100) {
    const data = await adminGraphql(env, LEVELS, { ids: unique.slice(i, i + 100), loc: locationId }, fetchImpl);
    for (const n of data.nodes) {
      if (n?.inventoryLevel) out.set(n.id, { available: quantity(n.inventoryLevel, 'available'), onHand: quantity(n.inventoryLevel, 'on_hand') });
    }
  }
  return out;
}
