// src/services/partners/content/products.js — the products a content is about, and what the partner sold of them after it.
import Order from '../../../models/Order.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import PrRequest from '../../../models/PrRequest.js';
import { SALE_FIELDS, isSelfSale, soldBy } from '../attribution.js';
import { loadProducts } from '../campaigns/basics.js';
import { commissionBase, roundMoney } from '../program.js';
import { oid } from '../shared.js';

/** Chosen by the team, else the products of its task. */
export const productIdsOf = async (c) => {
  if (c.products) return c.products.map(String);
  if (c.task?.kind === 'batch' && c.task.item) {
    const request = await PrRequest.findById(c.task.item).select('product').lean();
    return request?.product ? [String(request.product)] : [];
  }
  if (c.task?.kind === 'campaign' && c.task.ref) {
    const campaign = await PartnerCampaign.findById(c.task.ref).select('reward.bundle boost.products').lean();
    return [...(campaign?.reward?.bundle ?? []).map((b) => b.product), ...(campaign?.boost?.products ?? [])].map(String);
  }
  return [];
};

/** Sales of these products in some orders (pure): each line carries its share of the order's discount and returns. */
export const salesOf = (orders, ids) => {
  const wanted = new Set(ids.map(String));
  const out = { orders: 0, units: 0, sales: 0 };
  for (const o of orders) {
    const gross = o.items.reduce((n, i) => n + i.price * i.quantity, 0);
    const mine = o.items.filter((i) => wanted.has(String(i.product)));
    if (!mine.length) continue;
    out.orders += 1;
    out.units += mine.reduce((n, i) => n + i.quantity, 0);
    out.sales += gross ? (mine.reduce((n, i) => n + i.price * i.quantity, 0) / gross) * commissionBase(o) : 0;
  }
  return { ...out, sales: roundMoney(out.sales) };
};

/** { products, chosen, since, sold }: `chosen` = picked by the team. `sold` is only what followed the post, not proof it caused it. */
export const contentProducts = async (c, { money = false } = {}) => {
  const ids = [...new Set(await productIdsOf(c))];
  const products = await loadProducts(ids);
  const since = c.postedAt ?? c.createdAt;
  const orders =
    c.partner && ids.length
      ? await Order.find({ pr: null, ...soldBy([c.partner]), 'items.product': { $in: ids.map(oid) }, createdAt: { $gte: since }, orderStatus: { $nin: ['cancelled', 'returned'] } })
          .select(`${SALE_FIELDS} items.product items.price items.quantity subtotal discountAmount returnedAmount`)
          .lean()
      : [];
  const { sales, ...sold } = salesOf(orders.filter((o) => !isSelfSale(o)), ids);
  return {
    chosen: Boolean(c.products),
    since,
    products: ids.filter((id) => products.has(id)).map((id) => { const p = products.get(id); return { _id: id, nameAr: p.nameAr, nameEn: p.nameEn, image: p.images?.[0] ?? null }; }),
    sold: { ...sold, ...(money ? { sales } : {}) },
  };
};
