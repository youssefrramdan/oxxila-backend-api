// src/validators/partners.validator.js — request rules for the partner program routes.
import { body, param, query } from 'express-validator';
import validate from '../middlewares/validate.middleware.js';
import { APPLICATION_INTERESTS, APPLICATION_FOLLOWERS } from '../models/PartnerApplication.js';
import { GROUP_ACTIVITY, GROUP_CONTENT } from '../models/PartnerGroup.js';
import { CHALLENGE_METRICS, CHALLENGE_PERIODS, CHALLENGE_REWARDS } from '../models/PartnerChallenge.js';
import { isButtonPath } from '../services/partners/messages.js';
import { STATEMENT_TYPES } from '../services/partners/statement.js';
import { realEmail } from './email.rules.js';
import { normalizePhone } from '../utils/phoneNumber.js';

export const mongoId = (name) => param(name).isMongoId().withMessage(`Invalid ${name}`);
export const idParam = [mongoId('id'), validate];

/** Statement filters: Cairo days (YYYY-MM-DD, both included) and a movement type. */
export const statementRules = [
  query(['from', 'to']).optional({ values: 'falsy' }).isISO8601({ strict: true }).isLength({ min: 10, max: 10 }).withMessage('Enter a date like 2026-12-31'),
  query('type').optional({ values: 'falsy' }).isIn(STATEMENT_TYPES),
];

export const payoutValidator = [
  body('type').isIn(['wallet', 'instapay', 'bank']).withMessage('Pick a payout type'),
  body('account').isString().trim().isLength({ min: 4, max: 60 }).withMessage('Enter the number or account'),
  body('account').custom((value, { req }) => {
    if (req.body.type === 'wallet' && !/^01[0125]\d{8}$/.test(String(value).replace(/\s/g, ''))) {
      throw new Error('Enter an Egyptian mobile number (11 digits)');
    }
    return true;
  }),
  body('holderName').optional().isString().trim().isLength({ max: 100 }),
  body('bankName').optional().isString().trim().isLength({ max: 100 }),
  body('provider').optional().isString().trim().isLength({ max: 60 }),
  body('holderName').custom((value, { req }) => {
    if (req.body.type === 'bank' && (!value || !req.body.bankName)) throw new Error('Bank transfers need the bank and the account holder name');
    return true;
  }),
  validate,
];

export const settingsValidator = [
  body('partnerCommissionRate').optional().toFloat().isFloat({ min: 0, max: 100 }),
  body('partnerMinWithdrawal').optional().toFloat().isFloat({ min: 0, max: 1000000 }),
  body('partnerSelfCommission').optional().isBoolean().toBoolean(),
  body('applicationsOpen').optional().isBoolean().toBoolean(),
  body('partnerPayoutDays').optional().toInt().isInt({ min: 1, max: 30 }),
  body('reviewDays').optional().toInt().isInt({ min: 1, max: 30 }),
  body('partnerPointCost').optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 100 }).withMessage('A point costs 0 to 100 EGP'),
  body('caps').optional().isObject(),
  body(['caps.commission', 'caps.discount', 'caps.total', 'caps.margin']).optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 100 }),
  body('risk').optional().isObject(),
  body('risk.hold').optional().isBoolean().toBoolean(),
  body(['risk.sameCustomerOrders', 'risk.partnerOrders']).optional({ values: 'null' }).toInt().isInt({ min: 2, max: 100 }),
  body('risk.burstHours').optional().toInt().isInt({ min: 1, max: 168 }),
  body('risk.minOrders').optional().toInt().isInt({ min: 1, max: 1000 }),
  body(['risk.cancelRate', 'risk.refuseRate', 'risk.returnRate']).optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 100 }),
  body('attribution').optional().isObject(),
  body('attribution.windowDays').optional().toInt().isInt({ min: 0, max: 90 }),
  body('attribution.winner').optional().isIn(['code', 'link']),
  body('reapplyDays').optional().toInt().isInt({ min: 0, max: 365 }),
  validate,
];

/** How the rate is worked out, with the number its mode needs. */
const ratePlan = [
  body('commissionRate').optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 100 }),
  body('rateBonus').optional({ values: 'null' }).toFloat().isFloat({ gt: 0, max: 100 }),
  body('rateMode')
    .optional()
    .isIn(['level', 'bonus', 'fixed'])
    .custom((mode, { req }) => {
      if (mode === 'bonus' && !(req.body.rateBonus > 0)) throw new Error('Write how much to add to the level');
      if (mode === 'fixed' && !(req.body.commissionRate >= 0 && req.body.commissionRate !== null)) throw new Error('Write the fixed rate');
      return true;
    }),
];

export const partnerValidator = [
  mongoId('id'),
  ...ratePlan,
  body('discountValue').optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 100 }),
  body('notes').optional().isString().isLength({ max: 1000 }),
  validate,
];

export const optionalText = (name, max) => body(name).optional().isString().trim().isLength({ max });

/** `emailKey`: the same address in the form store accounts are saved with (see auth.validator.js). */
export const emailRules = [
  ...realEmail(),
  body('emailKey').customSanitizer((_, { req }) => req.body.email).normalizeEmail(),
];
export const mobile = (name) =>
  body(name)
    .customSanitizer((v) => normalizePhone(v))
    .matches(/^01[0125]\d{8}$/)
    .withMessage('Enter an Egyptian mobile number (11 digits)');
export const personName = () => body('name').isString().trim().isLength({ min: 2, max: 60 }).withMessage('Name must be 2-60 characters');

export const applicationValidator = [
  personName(),
  ...emailRules,
  mobile('whatsapp'),
  body('governorate').isString().trim().isLength({ min: 2, max: 60 }).withMessage('Choose the governorate'),
  optionalText('instagram', 200),
  optionalText('facebook', 300),
  body('instagram').custom((v, { req }) => {
    if (!v && !req.body.facebook) throw new Error('Add your Instagram or your Facebook profile');
    return true;
  }),
  body('bestContent').isString().trim().isLength({ min: 4, max: 500 }).withMessage('Add a link to your best content'),
  body('interests').optional().isArray({ max: APPLICATION_INTERESTS.length }),
  body('interests.*').isIn(APPLICATION_INTERESTS),
  optionalText('area', 80),
  optionalText('tiktok', 200),
  body('followers').optional().isIn(['', ...APPLICATION_FOLLOWERS]),
  optionalText('contentType', 200),
  optionalText('ideas', 1000),
  body('locale').optional().isIn(['ar', 'en']),
  body('acceptTerms').custom((v) => v === true).withMessage('Accept the program terms'),
  validate,
];

export const termsValidator = [
  body('tier').optional().isString().trim().isLength({ max: 30 }),
  ...ratePlan,
  body('discountValue').optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 100 }),
  body('code').optional({ values: 'falsy' }).trim().toUpperCase().matches(/^[A-Z0-9]{3,20}$/).withMessage('The code must be 3-20 English letters or numbers'),
  body('view').optional().isIn(['full', 'sales']),
  body('notes').optional().isString().isLength({ max: 1000 }),
];

export const accountValidator = [
  optionalText('instagram', 200),
  optionalText('facebook', 300),
  optionalText('tiktok', 200),
  body('phone').optional().isString().trim().isLength({ min: 8, max: 20 }),
  body('contactEmail').optional().isString().isLength({ max: 200 }),
  body('locale').optional().isIn(['ar', 'en']),
  body('emailPrefs').optional().isObject(),
  body('emailPrefs.campaigns').optional().isBoolean().toBoolean(),
  body('emailPrefs.challenges').optional().isBoolean().toBoolean(),
  body('emailPrefs.tips').optional().isBoolean().toBoolean(),
  validate,
];

export const levelsBody = [
  body('tiers').optional().isArray({ min: 1, max: 8 }).withMessage('Add between 1 and 8 levels'),
  body('enabled').optional().isBoolean().toBoolean(),
  validate,
];

export const viewTemplate = body('view').isIn(['full', 'sales']).withMessage('Pick a template');
export const audienceRules = [
  body('audience').isObject().withMessage('Choose who gets it'),
  body('audience.type').isIn(['all', 'tiers', 'ids', 'segment', 'group']).withMessage('Choose who gets it'),
  body('audience.segment').if(body('audience.type').equals('segment')).isIn(['selling', 'sleeping']).withMessage('Choose selling or sleeping'),
  body('audience.group').if(body('audience.type').equals('group')).isMongoId().withMessage('Choose a group'),
  body('audience.tiers').optional().isArray({ max: 8 }),
  body('audience.tiers.*').optional().isString().trim().isLength({ max: 30 }),
  body('audience.ids').optional().isArray({ max: 500 }),
  body('audience.ids.*').optional().isMongoId(),
];
const day = (name) => body(name).optional({ values: 'null' }).isInt({ min: 1, max: 365 }).withMessage('Write a number of days from 1 to 365').toInt();
const amount = (name) => body(name).optional({ values: 'null' }).isFloat({ min: 0, max: 10000000 }).withMessage('Write an amount').toFloat();
export const groupRules = [
  body('rules').isObject().withMessage('Choose who is in the group'),
  day('rules.days'),
  day('rules.joinedDays'),
  amount('rules.salesMin'),
  amount('rules.salesMax').custom((max, { req }) => max == null || req.body.rules?.salesMin == null || Number(max) >= Number(req.body.rules.salesMin)).withMessage('The most must not be under the least'),
  body('rules.tiers').optional().isArray({ max: 8 }),
  body('rules.tiers.*').isString().trim().isLength({ min: 1, max: 30 }),
  body('rules.activity').optional().isIn(GROUP_ACTIVITY),
  body('rules.content').optional().isIn(GROUP_CONTENT),
  body('rules.followUp').optional().isBoolean().toBoolean(),
  body('people').optional().isArray({ max: 500 }),
  body('people.*').isMongoId(),
];
const threeDays = (name) =>
  body(name)
    .optional()
    .custom((v) => Array.isArray(v) && v.length === 3 && v.every((n, i) => Number.isInteger(n) && n >= 1 && n <= 90 && (i === 0 || n > v[i - 1])))
    .withMessage('Write three numbers of days, each more than the one before it');
export const automationValidator = [
  ...['welcome.enabled', 'idle.enabled', 'events.firstSale', 'events.newSale', 'events.commissionReady', 'events.challengeClose'].map((name) => body(name).optional().isBoolean({ strict: true })),
  threeDays('welcome.days'),
  threeDays('idle.days'),
  validate,
];
export const messageValidator = [
  ...audienceRules,
  body('title').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Write a title (2-120 characters)'),
  body('body').isString().trim().isLength({ min: 2, max: 2000 }).withMessage('Write the message (up to 2000 characters)'),
  body('link').optional({ values: 'falsy' }).isString().trim().matches(/^\/(?!\/)[^\s]{0,200}$/).withMessage('The link must be a page on the site, like /partners/app/money'),
  body('button').optional({ values: 'null' }).isObject().withMessage('Invalid button'),
  body('button.label').if(body('button').isObject()).isString().trim().isLength({ min: 1, max: 30 }).withMessage('The button text must be 1 to 30 characters'),
  body('button.to').if(body('button').isObject()).isString().trim().custom(isButtonPath).withMessage('The button must open a page inside /partners/app'),
  body('important').optional().isBoolean().toBoolean(),
  body('email').optional().isBoolean().toBoolean(),
  validate,
];

export const optIso = (name) => body(name).optional({ values: 'null' }).custom((v) => v === '' || !Number.isNaN(Date.parse(v))).withMessage(`${name} must be a date`);
export const bilingualList = (name) => [
  body(name).optional().isArray({ max: 8 }).withMessage('Add up to 8 lines'),
  body(`${name}.*.ar`).optional().isString().trim().isLength({ max: 200 }),
  body(`${name}.*.en`).optional().isString().trim().isLength({ max: 200 }),
];

/** An amount that may be left empty (null = no limit). */
const money = (field) => [body(field).optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 10_000_000 }).withMessage('Write a number, or leave it empty')];

export const campaignValidator = (optional) => {
  const maybe = (chain) => (optional ? chain.optional() : chain);
  return [
    maybe(body('kind')).isIn(['content', 'sales', 'boost']),
    maybe(body('titleAr')).isString().trim().isLength({ min: 2, max: 80 }).withMessage('Write the Arabic title'),
    maybe(body('titleEn')).isString().trim().isLength({ min: 2, max: 80 }).withMessage('Write the English title'),
    body('descAr').optional({ values: 'null' }).isString().trim().isLength({ max: 600 }),
    body('descEn').optional({ values: 'null' }).isString().trim().isLength({ max: 600 }),
    body('goalAr').optional({ values: 'null' }).isString().trim().isLength({ max: 200 }),
    body('goalEn').optional({ values: 'null' }).isString().trim().isLength({ max: 200 }),
    ...bilingualList('dos'),
    ...bilingualList('donts'),
    body('coverImage').optional({ values: 'null' }).isString().trim().isLength({ max: 500 }),
    body('exampleUrl').optional({ values: 'null' }).isString().trim().isLength({ max: 500 }),
    body('content').optional({ values: 'null' }).isObject(),
    body('content.types').optional().isArray({ min: 1, max: 3 }),
    body('content.types.*').optional().isIn(['reel', 'post', 'story']),
    body('content.count').optional().toInt().isInt({ min: 1, max: 10 }),
    body('content.deliverDays').optional().toInt().isInt({ min: 1, max: 90 }),
    body('sales').optional({ values: 'null' }).isObject(),
    body('sales.metric').optional().isIn(['orders', 'sales']),
    body('sales.target').optional().toFloat().isFloat({ min: 1 }),
    body('sales.days').optional().toInt().isInt({ min: 1, max: 365 }),
    body('boost').optional({ values: 'null' }).isObject(),
    body('boost.products').optional().isArray({ min: 1, max: 10 }),
    body('boost.products.*').optional().isMongoId(),
    body('boost.extraRate').optional().toFloat().isFloat({ min: 1, max: 30 }),
    body('boost.budget').optional({ values: 'null' }).toFloat().isFloat({ min: 0 }),
    body('budget').optional().isObject(),
    ...money('budget.cash'),
    ...money('budget.units'),
    body('places').optional({ values: 'null' }).toInt().isInt({ min: 1, max: 500 }),
    body('reward').optional().isObject(),
    body('reward.cash').optional().toFloat().isFloat({ min: 0, max: 1000000 }),
    body('reward.bundle').optional().isArray({ max: 6 }),
    body('reward.bundle.*.product').optional().isMongoId(),
    body('reward.bundle.*.qty').optional().toInt().isInt({ min: 1, max: 20 }),
    body('audience').optional().isIn(['all', 'minTier', 'some']),
    body('minTier').optional({ values: 'null' }).isString().trim().isLength({ max: 30 }),
    body('partners').optional().isArray({ max: 500 }),
    body('partners.*').optional().isMongoId(),
    ...['openAt', 'applyUntil', 'resultAt', 'shipAt', 'startsAt', 'endsAt'].map(optIso),
    validate,
  ];
};

export const budgetValidator = [mongoId('id'), ...['cash', 'units', 'points'].flatMap(money), validate];

export const inviteValidator = [
  body('partners').isArray({ min: 1, max: 50 }).withMessage('Choose 1 to 50 partners'),
  body('partners.*').isMongoId(),
  body('message').optional({ values: 'null' }).isString().trim().isLength({ max: 300 }),
  body('reservedUntil').isISO8601().withMessage('Choose until when the place is held'),
  body('products').optional().isArray({ max: 12 }),
  body('products.*').optional().isMongoId(),
  validate,
];

export const batchValidator = (optional) => {
  const maybe = (chain) => (optional ? chain.optional() : chain);
  const ideas = (name) => [body(name).optional().isArray({ max: 6 }), body(`${name}.*`).optional().isString().trim().isLength({ max: 120 })];
  return [
    maybe(body('titleAr')).isString().trim().isLength({ min: 2, max: 80 }).withMessage('Write the Arabic title'),
    maybe(body('titleEn')).isString().trim().isLength({ min: 2, max: 80 }).withMessage('Write the English title'),
    body('descAr').optional({ values: 'null' }).isString().trim().isLength({ max: 600 }),
    body('descEn').optional({ values: 'null' }).isString().trim().isLength({ max: 600 }),
    ...ideas('ideasAr'),
    ...ideas('ideasEn'),
    body('coverImage').optional({ values: 'null' }).isString().trim().isLength({ max: 500 }),
    body('products').optional().isArray({ min: 1, max: 12 }).withMessage('Add 1 to 12 products'),
    body('products.*.product').optional().isMongoId(),
    body('products.*.units').optional().toInt().isInt({ min: 0, max: 1000 }),
    body('content').optional().isObject(),
    body('content.min').optional().isIn(['reel', 'post', 'stories3']),
    body('content.deliverDays').optional().toInt().isInt({ min: 1, max: 90 }),
    ...['closesAt', 'resultAt', 'shipAt'].map(optIso),
    validate,
  ];
};

export const hubChallengeValidator = (optional) => {
  const maybe = (chain) => (optional ? chain.optional() : chain);
  return [
    maybe(body('nameAr')).isString().trim().isLength({ min: 2, max: 80 }).withMessage('Write the Arabic name'),
    maybe(body('nameEn')).isString().trim().isLength({ min: 2, max: 80 }).withMessage('Write the English name'),
    body('descAr').optional({ values: 'null' }).isString().trim().isLength({ max: 300 }),
    body('descEn').optional({ values: 'null' }).isString().trim().isLength({ max: 300 }),
    body('rules').optional().isArray({ max: 8 }).withMessage('Add up to 8 rules'),
    body('rules.*.ar').optional().isString().trim().isLength({ max: 200 }),
    body('rules.*.en').optional().isString().trim().isLength({ max: 200 }),
    maybe(body('period')).isIn(CHALLENGE_PERIODS),
    body('metric').optional().isIn(CHALLENGE_METRICS),
    maybe(body('levels')).isArray({ min: 1, max: 8 }).withMessage('Add 1 to 8 levels'),
    body('levels.*.target').optional().toFloat().isFloat({ min: 1 }),
    body('levels.*.rewardType').optional().isIn(CHALLENGE_REWARDS),
    body('levels.*.value').optional().toFloat().isFloat({ min: 0, max: 1000000 }),
    body('levels').optional().custom((levels) => {
      if (levels.some((lv) => lv.rewardType === 'boost' && Number(lv.value) > 50)) throw new Error('A boost cannot exceed 50%');
      return true;
    }),
    body('audience').optional().isIn(['all', 'some']),
    body('partners').optional().isArray({ max: 500 }),
    body('partners.*').optional().isMongoId(),
    body('startsAt').optional({ values: 'null' }).isISO8601(),
    body('endsAt').optional({ values: 'null' }).isISO8601(),
    body('budget').optional().isObject(),
    ...money('budget.cash'),
    ...money('budget.points'),
    body('isActive').optional().isBoolean().toBoolean(),
    body('sortOrder').optional().toInt().isInt(),
    validate,
  ];
};
/** A delivery task: /:kind/:item. */
export const taskParams = [param('kind').isIn(['campaign', 'batch']), mongoId('item')];
