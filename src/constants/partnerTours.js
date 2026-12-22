/** The guided tours of the partner dashboard: the main one, then a short one per page. Same ids as the frontend's tour/steps.ts. */
export const PARTNER_TOURS = ['main', 'campaigns', 'challenges', 'deliveries', 'products', 'knowledge', 'money', 'points', 'levels', 'account'];

/** The update for tours the partner went through or skipped; `reset` shows the main one again (the short ones stay seen). */
export function toursUpdate({ tours = [], reset = false }) {
  if (reset) return { $pull: { 'partner.toursSeen': 'main' } };
  return { $addToSet: { 'partner.toursSeen': { $each: tours.filter((id) => PARTNER_TOURS.includes(id)) } } };
}
