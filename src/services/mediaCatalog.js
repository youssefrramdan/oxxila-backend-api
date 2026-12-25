// src/services/mediaCatalog.js: one list over every library file, whoever sent it: the store's own
// videos (`kind: 'store'`) and what partners made (`kind: 'content'`).
import KnowledgeMedia from '../models/KnowledgeMedia.js';
import MediaFile from '../models/MediaFile.js';
import MediaFolder from '../models/MediaFolder.js';
import PartnerCampaign from '../models/PartnerCampaign.js';
import PartnerContent from '../models/PartnerContent.js';
import PrBatch from '../models/PrBatch.js';
import PrRequest from '../models/PrRequest.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import { watchLink } from './mediaLibrary.js';
import { taskLabels } from './partners/content/serialize.js';

export const KIND_OF = { store: 'store', partners: 'content' };

const like = (text) => ({ $regex: String(text).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' });
const ids = (rows) => rows.map((row) => row._id);

/** Files that match by their own name, folder, partner, campaign or batch. */
const matching = async (keyword) => {
  const text = like(keyword);
  // A batch is known by its number too, and a number takes no pattern.
  const number = /^\d{1,9}$/.test(keyword.trim()) ? Number(keyword.trim()) : null;
  const [folders, partners, campaigns, batches] = await Promise.all([
    MediaFolder.find({ name: text }).select('_id').lean(),
    User.find({ 'partner.isPartner': true, $or: [{ name: text }, { referralCode: text }] }).select('_id').limit(200).lean(),
    PartnerCampaign.find({ $or: [{ titleAr: text }, { titleEn: text }] }).select('_id').lean(),
    PrBatch.find({ $or: [{ titleAr: text }, ...(number ? [{ number }] : [])] }).select('_id').lean(),
  ]);
  return {
    $or: [{ originalName: text }, { folder: { $in: ids(folders) } }, { partner: { $in: ids(partners) } }, { 'task.ref': { $in: [...ids(campaigns), ...ids(batches)] } }],
  };
};

/** Files made for one product: its own folder, and partner work from campaigns and batches about it. */
const madeFor = async (product) => {
  const [folders, campaigns, requests] = await Promise.all([
    MediaFolder.find({ product }).select('_id').lean(),
    PartnerCampaign.find({ $or: [{ 'boost.products': product }, { 'reward.bundle.product': product }] }).select('_id').lean(),
    PrRequest.find({ product }).select('_id').lean(),
  ]);
  const contents = requests.length ? await PartnerContent.find({ 'task.item': { $in: ids(requests) } }).select('_id').lean() : [];
  return { $or: [{ folder: { $in: ids(folders) } }, { 'task.kind': 'campaign', 'task.ref': { $in: ids(campaigns) } }, { content: { $in: ids(contents) } }] };
};

/**
 * The Mongo filter of a list. `sources` are those this person may open: 'store', 'partners'.
 * `pick`: only videos a product can take (no pictures, nothing the team rejected).
 * `used`: on a product, or the cover of a campaign.
 */
export const fileFilter = async ({ sources, folder, keyword, product, used, type, pick }) => {
  const all = [{ kind: { $in: sources.map((source) => KIND_OF[source]) } }];
  if (folder) all.push({ folder });
  if (keyword?.trim()) all.push(await matching(keyword));
  if (product) all.push(await madeFor(product));
  if (used) {
    const [onProducts, covers] = await Promise.all([Product.distinct('videos.file'), coversWith()]);
    all.push({ _id: { [used === 'yes' ? '$in' : '$nin']: [...onProducts, ...covers.map((cover) => cover.file)] } });
  }
  if (type) all.push({ mime: type === 'picture' ? /^image\// : /^video\// });
  if (pick) {
    const rejected = await PartnerContent.find({ status: 'rejected' }).select('_id').lean();
    all.push({ mime: /^video\// }, { content: { $nin: ids(rejected) } });
  }
  return { $and: all };
};

/** Campaigns and batches whose cover is a library picture: all of them, or those using `files`. */
export const coversWith = async (files) => {
  const coverImage = { $regex: `/media/pictures/${files ? `(${files.join('|')})` : '[a-f0-9]{24}'}$` };
  const [campaigns, batches] = await Promise.all([PartnerCampaign, PrBatch].map((model) => model.find({ coverImage }).select('titleAr titleEn coverImage').lean()));
  const view = (kind) => ({ _id, titleAr, titleEn, coverImage: address }) => ({ _id, kind, titleAr, titleEn: titleEn ?? '', file: address.slice(-24) });
  return [...campaigns.map(view('campaign')), ...batches.map(view('batch'))];
};

const productName = ({ _id, name, nameEn, nameAr }) => ({ _id, nameEn: nameEn || name, nameAr: nameAr || '' });

/** Files as the dashboard shows them: where each came from and where it is used. */
export const fileViews = async (files) => {
  const fileIds = ids(files);
  const contentIds = files.map((file) => file.content).filter(Boolean);
  const partnerIds = files.map((file) => file.partner).filter(Boolean);
  const pictures = ids(files.filter((file) => file.kind === 'store' && file.mime?.startsWith('image/')));
  const [products, shares, contents, partners, covers] = await Promise.all([
    Product.find({ 'videos.file': { $in: fileIds } }).select('name nameEn nameAr videos.file').lean(),
    KnowledgeMedia.find({ file: { $in: fileIds }, archivedAt: null }).select('file product titleAr titleEn').populate('product', 'name nameEn nameAr').lean(),
    contentIds.length ? PartnerContent.find({ _id: { $in: contentIds } }).select('task status format').lean() : [],
    partnerIds.length ? User.find({ _id: { $in: partnerIds } }).select('name').lean() : [],
    pictures.length ? coversWith(pictures) : [],
  ]);
  const labels = await taskLabels(contents);
  const by = (rows) => new Map(rows.map((row) => [String(row._id), row]));
  const [contentOf, partnerOf] = [by(contents), by(partners)];
  const shareOf = new Map(shares.map((share) => [String(share.file), share]));
  return files.map((file) => {
    const content = contentOf.get(String(file.content));
    const partner = partnerOf.get(String(file.partner));
    const share = shareOf.get(String(file._id));
    return {
      _id: file._id,
      source: file.kind === 'store' ? 'store' : 'partners',
      folder: file.folder ?? null,
      content: file.content ?? null,
      partner: partner ? { _id: partner._id, name: partner.name } : null,
      task: content && content.task?.kind !== 'none' ? (labels.get(String(content.task.item ?? content.task.ref)) ?? null) : null,
      /** A partner's work nobody of the team decided on yet. */
      waiting: ['in_review', 'changes', 'awaiting_partner'].includes(content?.status),
      name: file.originalName,
      mime: file.mime,
      size: file.size,
      width: file.width,
      height: file.height,
      duration: file.durationSec,
      hevc: Boolean(file.hevc),
      createdAt: file.createdAt,
      url: watchLink(file._id),
      poster: file.poster ? watchLink(file._id, 'poster') : null,
      products: products
        .filter((product) => product.videos.some((video) => String(video.file) === String(file._id)))
        .map(productName),
      covers: covers.filter((cover) => cover.file === String(file._id)).map(({ file: _file, ...cover }) => cover),
      shared: share ? { _id: share._id, product: share.product ? productName(share.product) : null, titleAr: share.titleAr, titleEn: share.titleEn } : null,
    };
  });
};
export const fileView = async (file) => (await fileViews([file]))[0];

/** One page of the library. */
export const listLibrary = async (query, { page, limit }) => {
  const filter = await fileFilter(query);
  const [files, total] = await Promise.all([
    MediaFile.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    MediaFile.countDocuments(filter),
  ]);
  return { files: await fileViews(files), total, page, pages: Math.ceil(total / limit) };
};
