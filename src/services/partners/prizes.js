// Which challenge prizes a partner is due in one round. A prize belongs to its target, not to its place on the
// ladder, so adding or changing a step while a round is running never pays the same prize twice.

/** Where a prize stands on the ladder as it is now; its saved place when that step is gone. */
export const stepOf = (levels, award) => {
  const at = (levels ?? []).findIndex((lv) => lv.target === award.target);
  return at >= 0 ? at : award.level;
};

/**
 * `awards`: every prize of this partner in this round, cancelled ones too.
 * Returns the steps to pay now: `index` on the ladder, the free `slot` to save it in, and `revive` when a cancelled
 * prize of the same target comes back. Never more prizes than steps reached, so raising a goal someone won pays nothing more.
 */
export const duePrizes = (levels, live, awards) => {
  const reached = levels.map((lv, index) => ({ target: lv.target, index })).filter((lv) => live >= lv.target);
  const active = awards.filter((a) => a.status !== 'cancelled');
  const room = reached.length - active.length;
  if (room <= 0) return [];
  const won = new Set(active.map((a) => a.target));
  const taken = new Set(awards.map((a) => a.level));
  const due = reached.filter((lv) => !won.has(lv.target)).slice(-room);
  return due.map(({ index, target }) => {
    const revive = awards.find((a) => a.status === 'cancelled' && a.target === target) ?? null;
    if (revive) return { index, slot: revive.level, revive };
    let slot = index;
    while (taken.has(slot)) slot = slot < levels.length ? levels.length : slot + 1;
    taken.add(slot);
    return { index, slot, revive: null };
  });
};
