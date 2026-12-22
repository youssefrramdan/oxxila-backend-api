/** The guided tours of the partner dashboard: the main one, then a short one per page. Same ids as the frontend's tour/steps.ts. */
export const PARTNER_TOURS = ['main', 'campaigns', 'challenges', 'deliveries', 'products', 'knowledge', 'money', 'levels', 'account'];

/** The update for tours the partner went through or skipped; `reset` shows them all again. */
export function toursUpdate({ tours = [], reset = false }) {
  if (reset) return { $set: { 'partner.toursSeen': [] } };
  return { $addToSet: { 'partner.toursSeen': { $each: tours.filter((id) => PARTNER_TOURS.includes(id)) } } };
}
