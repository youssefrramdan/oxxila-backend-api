// src/controllers/metaWebhook.controller.js
//
// Meta calls these two routes (story mentions). The GET answers the handshake with
// META_WEBHOOK_VERIFY_TOKEN; the POST checks the X-Hub-Signature-256 against FACEBOOK_APP_SECRET.
import LoyaltySettings from '../models/LoyaltySettings.js';
import logger from '../config/logger.js';
import { handleWebhook, verifyHandshake, verifySignature } from '../services/partners/content/metaStories.js';

export const metaHandshake = (req, res) => {
  const challenge = verifyHandshake(req.query, process.env.META_WEBHOOK_VERIFY_TOKEN);
  if (challenge === null) return res.sendStatus(403);
  return res.status(200).type('text/plain').send(challenge);
};

export const metaWebhook = async (req, res) => {
  const raw = req.body;
  if (!verifySignature(raw, req.headers['x-hub-signature-256'], process.env.FACEBOOK_APP_SECRET)) return res.sendStatus(401);
  // Answer first: Meta retries when we are slow.
  res.sendStatus(200);
  try {
    const payload = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw));
    const settings = await LoyaltySettings.getSingleton();
    await handleWebhook(payload, { settings });
  } catch (error) {
    logger.error(`Meta webhook failed: ${error.message}`);
  }
};
