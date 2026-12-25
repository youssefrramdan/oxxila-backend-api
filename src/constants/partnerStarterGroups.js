// The groups a new partners page starts with (src/scripts/partnerGroups.js).
export const STARTER_GROUPS = [
  { key: 'top-sellers', name: 'أعلى مبيعات', rules: { salesMin: 1500, days: 30 } },
  { key: 'never-sold', name: 'عمرهم ما باعوا', rules: { activity: 'never', content: 'none', days: 30 } },
];
