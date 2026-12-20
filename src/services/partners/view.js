// src/services/partners/view.js
//
// What a partner's dashboard shows. Three layers, the strictest wins:
//   1. the programme state of each tab (closed / pilot / all) — "closed" beats everything;
//   2. the partner's template: `full` (content and sales) or `sales` (sales only);
//   3. a per-partner choice for one tab, which beats the template.
// Home, money and account are always visible. Hiding "levels" only hides the screen: the rate
// still follows the level.
import { HUB_FEATURES } from '../../models/LoyaltySettings.js';

export const VIEW_TABS = HUB_FEATURES;

const isPilot = (settings, userId) => (settings.partnersHub?.pilotPartners ?? []).some((id) => String(id) === String(userId));

/** { campaigns: bool, challenges: bool, pr: bool, deliveries: bool, levels: bool } for one partner. */
export const effectiveTabs = (user, settings) => {
  const hub = settings.partnersHub ?? {};
  const view = user?.partner?.view === 'sales' ? 'sales' : 'full';
  const template = hub.templates?.[view] ?? {};
  const own = user?.partner?.tabs ?? {};
  const out = {};
  for (const tab of VIEW_TABS) {
    const state = hub.features?.[tab] ?? 'closed';
    const open = state === 'all' || (state === 'pilot' && isPilot(settings, user?._id));
    const wanted = typeof own[tab] === 'boolean' ? own[tab] : Boolean(template[tab]);
    out[tab] = open && wanted;
  }
  return out;
};

/** The partner's own per-tab choices, only the booleans. */
export const ownTabChoices = (user) =>
  Object.fromEntries(Object.entries(user?.partner?.tabs ?? {}).filter(([key, value]) => VIEW_TABS.includes(key) && typeof value === 'boolean'));
