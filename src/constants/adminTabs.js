// src/constants/adminTabs.js
/** Fixed admin permission tabs (sidebar / settings modules). */

export const ADMIN_TAB_KEYS = Object.freeze([
  'dashboard',
  'reports',
  'products',
  'productCosts',
  'categories',
  'brands',
  'subcategories',
  'orders',
  'customers',
  'reviews',
  'shipping',
  'returns',
  'promotions',
  'loyalty',
  'partners',
  'partnerContent',
  'partnerPayouts',
  'partnerTransfers',
  'knowledge',
  'faqs',
  'settings',
  'roles',
  'websiteContent',
]);

export const ADMIN_TAB_META = Object.freeze([
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'reports', label: 'Reports' },
  { key: 'products', label: 'Products' },
  { key: 'productCosts', label: 'Product Costs' },
  { key: 'categories', label: 'Categories' },
  { key: 'brands', label: 'Brands' },
  { key: 'subcategories', label: 'Subcategories' },
  { key: 'orders', label: 'Orders' },
  { key: 'customers', label: 'Customers' },
  { key: 'reviews', label: 'Reviews' },
  { key: 'shipping', label: 'Shipping' },
  { key: 'returns', label: 'Returns' },
  { key: 'promotions', label: 'Promotions' },
  { key: 'loyalty', label: 'Loyalty & Points' },
  { key: 'partners', label: 'Partners' },
  { key: 'partnerContent', label: 'Partner Content & Campaigns' },
  { key: 'partnerPayouts', label: 'Partner Payouts: Approve' },
  { key: 'partnerTransfers', label: 'Partner Payouts: Transfer' },
  { key: 'knowledge', label: 'Knowledge Center' },
  { key: 'faqs', label: 'FAQs' },
  { key: 'settings', label: 'Settings' },
  { key: 'roles', label: 'Admin Roles' },
  { key: 'websiteContent', label: 'Website Content' },
]);

/**
 * Tabs split out of another one. A role saved before the split has no value for them, so it keeps
 * what it had on the parent tab until someone edits the role.
 */
export const TAB_PARENT = Object.freeze({ partners: 'loyalty', partnerContent: 'loyalty', partnerPayouts: 'loyalty', partnerTransfers: 'partnerPayouts', knowledge: 'partners' });

export const CRUD_ACTIONS = Object.freeze(['create', 'read', 'update', 'delete']);

export const emptyCrud = () => ({
  create: false,
  read: false,
  update: false,
  delete: false,
});

export const fullCrud = () => ({
  create: true,
  read: true,
  update: true,
  delete: true,
});

/** Full permissions object for every tab (used by super-admin seed). */
export const buildFullPermissions = () =>
  Object.fromEntries(ADMIN_TAB_KEYS.map((key) => [key, fullCrud()]));

/**
 * Normalize an incoming permissions payload:
 * - only known tabs
 * - every tab has boolean CRUD flags
 * - missing tabs default to all false
 */
export const normalizePermissions = (input = {}) => {
  const src =
    input instanceof Map ? Object.fromEntries(input.entries()) : input && typeof input === 'object' ? input : {};

  const out = {};
  for (const key of ADMIN_TAB_KEYS) {
    const parent = TAB_PARENT[key];
    const own = src[key] ?? src[parent] ?? src[TAB_PARENT[parent]];
    const row = own && typeof own === 'object' ? own : {};
    out[key] = {
      create: Boolean(row.create),
      read: Boolean(row.read),
      update: Boolean(row.update),
      delete: Boolean(row.delete),
    };
  }
  return out;
};

export const SUPER_ADMIN_SLUG = 'super-admin';
export const SUPER_ADMIN_NAME = 'Super Admin';
