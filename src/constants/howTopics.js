/** The parts of the programme that have a «how it works» guide, in the order partners see them. */
export const HOW_TOPICS = ['start', 'commission', 'campaigns', 'products', 'challenges', 'deliveries', 'money', 'levels'];

/** The guides a partner sees: the ones about the sections open for them. */
export const topicsFor = (topics, tabs, counts) => {
  const work = tabs.campaigns || tabs.pr;
  const open = {
    campaigns: work,
    products: work || (counts?.products ?? 0) > 0,
    challenges: tabs.challenges,
    deliveries: tabs.deliveries || (counts?.deliveries ?? 0) > 0,
    levels: tabs.levels,
  };
  return topics.filter((topic) => !(topic in open) || Boolean(open[topic]));
};
