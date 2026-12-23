// src/services/productVideos.js: the videos a product page shows. The files are in the media
// library on the server; the public address only answers while a product on sale shows the video.
import MediaFile from '../models/MediaFile.js';
import Product from '../models/Product.js';

export const MAX_VIDEOS = 12;

const publicUrl = (id) => `/storefront/videos/${id}`;

/** A product's videos with what the page needs to play them. Videos whose file is gone are left out. */
export const videoViews = async (videos, { all = false } = {}) => {
  const list = (videos ?? []).filter((video) => all || video.isVisible);
  if (!list.length) return [];
  const files = await MediaFile.find({ _id: { $in: list.map((video) => video.file) } }).select('width height durationSec poster originalName hevc').lean();
  const byId = new Map(files.map((file) => [String(file._id), file]));
  return list
    .filter((video) => byId.has(String(video.file)))
    .map((video) => {
      const file = byId.get(String(video.file));
      return {
        _id: video._id,
        file: file._id,
        kind: video.kind ?? 'ugc',
        titleAr: video.titleAr ?? '',
        titleEn: video.titleEn ?? '',
        url: publicUrl(file._id),
        poster: file.poster ? `${publicUrl(file._id)}/poster` : null,
        width: file.width,
        height: file.height,
        duration: file.durationSec,
        ...(all ? { name: file.originalName, hevc: file.hevc, isVisible: video.isVisible !== false } : {}),
      };
    });
};

const SEEN_MS = 30_000;
const seen = new Map(); // file id → { at, file }

/** The file, if a product on sale shows it now. A player asks many times for one video, so a yes is kept briefly. */
export const publicVideo = async (id) => {
  const kept = seen.get(id);
  if (kept && Date.now() - kept.at < SEEN_MS) return kept.file;
  const shown = await Product.exists({ isActive: true, videos: { $elemMatch: { file: id, isVisible: true } } });
  const file = shown ? await MediaFile.findById(id).lean() : null;
  // Only a yes is kept: a video just put on a product must play at once.
  if (!file) return null;
  if (seen.size > 500) seen.clear();
  seen.set(id, { at: Date.now(), file });
  return file;
};

/** Files that may go on a product: videos of the store library or of the partner library. */
export const videoFilter = (ids) => ({ _id: { $in: ids }, kind: { $in: ['store', 'content'] }, mime: /^video\// });
